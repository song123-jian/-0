#!/usr/bin/env python3
"""Audit four independent capability layers against explicit, local evidence."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sys

LAYERS = ('installed', 'discovered', 'available', 'business')


def sha(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def timestamp(value):
    result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if result.tzinfo is None:
        raise ValueError('Evidence time must include a timezone')
    return result.astimezone(timezone.utc)


def locate(value, base):
    file = Path(value)
    return file if file.is_absolute() else base / file


def evidence(ref, base):
    file = locate(ref['path'], base)
    if not file.is_file() or sha(file) != ref['sha256']:
        raise ValueError('Missing or changed evidence: ' + str(file))
    return file


def audit(data, base, as_of, max_age):
    if data.get('schemaVersion') != 1:
        raise ValueError('Expected schemaVersion 1')
    context = data['context']
    if not context.get('sessionId') or not context.get('cwd') or not Path(context['cwd']).is_absolute():
        raise ValueError('A requested session ID and absolute cwd are required')
    results = []
    seen = set()
    for capability in data['capabilities']:
        key = (capability['source'], capability['id'])
        if any(not isinstance(value, str) or not value for value in key):
            raise ValueError('Nonempty source and capability ID are required')
        if key in seen:
            raise ValueError('Duplicate capability source/id')
        seen.add(key)
        if capability['kind'] not in ('skill', 'tool', 'connector'):
            raise ValueError('Unknown capability kind')
        subject = capability.get('subjectSha256')
        if subject is not None and (not isinstance(subject, str) or len(subject) != 64 or any(c not in '0123456789abcdef' for c in subject)):
            raise ValueError('subjectSha256 must be lowercase SHA-256')
        states = {layer: {'state': 'unverified', 'reason': 'No evidence supplied'} for layer in LAYERS}
        installed = capability.get('installed')
        if installed:
            file = locate(installed['path'], base)
            if not file.is_file():
                states['installed'] = {'state': 'not-found', 'reason': 'Expected local entry is absent'}
            else:
                actual_sha = sha(file)
                expected_sha = installed.get('sha256', subject)
                subject = actual_sha
                states['installed'] = {'state': 'confirmed' if expected_sha is None or actual_sha == expected_sha else 'changed', 'path': str(file.absolute()), 'sha256': actual_sha}
        elif capability['kind'] != 'skill':
            states['installed'] = {'state': 'not-applicable', 'reason': 'Remote/tool capability has no declared local entry'}
        subject_scope = 'entry-only' if installed else ('provided-digest' if subject else 'unversioned')
        members = capability.get('subjectFiles')
        if members is not None:
            if not isinstance(members, list) or not members:
                raise ValueError('subjectFiles must be a nonempty declared file set')
            fingerprints = []
            member_ids = set()
            members_changed = False
            for member in members:
                member_id = member['id']
                if not isinstance(member_id, str) or not member_id or member_id in member_ids:
                    raise ValueError('subjectFiles need unique nonempty IDs')
                member_ids.add(member_id)
                member_file = locate(member['path'], base)
                current_digest = sha(member_file) if member_file.is_file() else ''
                members_changed = members_changed or current_digest != member['sha256']
                fingerprints.append({'id': member_id, 'sha256': current_digest})
            subject = hashlib.sha256(json.dumps(sorted(fingerprints, key=lambda item: item['id']), sort_keys=True, separators=(',', ':')).encode('utf-8')).hexdigest()
            subject_scope = 'declared-files'
            if members_changed and installed and states['installed']['state'] == 'confirmed':
                states['installed'] = {'state': 'changed', 'reason': 'A declared subject file is missing or differs from the expected digest'}
        for layer in ('discovered', 'available', 'business'):
            ref = capability.get(layer)
            if not ref:
                continue
            try:
                file = evidence(ref, base)
                snapshot = json.loads(file.read_text(encoding='utf-8'))
                if snapshot.get('schemaVersion') != 1 or not snapshot.get('origin'):
                    raise ValueError('Observation needs schemaVersion and collection origin')
                observed = timestamp(snapshot['observedAt'])
                age = (as_of - observed).total_seconds()
                if age < -60 or age > max_age * 3600:
                    states[layer] = {'state': 'stale', 'reason': 'Observation is future-dated or older than the requested freshness window'}
                    continue
                observed_context = snapshot['context']
                if not Path(observed_context['cwd']).is_absolute():
                    raise ValueError('Observation cwd must be absolute')
                if Path(observed_context['cwd']).resolve() != Path(context['cwd']).resolve():
                    states[layer] = {'state': 'scope-mismatch', 'reason': 'Observation belongs to another cwd'}
                    continue
                if layer in ('available', 'business') and observed_context.get('sessionId') != context['sessionId']:
                    states[layer] = {'state': 'scope-mismatch', 'reason': 'Observation belongs to another session'}
                    continue
                rows = snapshot.get(layer)
                if not isinstance(rows, list):
                    raise ValueError('Observation did not collect this layer')
                matches = [row for row in rows if (row.get('source'), row.get('id')) == key]
                if len(matches) > 1:
                    raise ValueError('Ambiguous duplicate observations')
                if not matches:
                    states[layer] = {'state': 'not-found', 'reason': 'Collected layer did not contain this source/id'}
                    continue
                row = matches[0]
                if layer == 'discovered' and installed and row.get('path') and Path(row['path']).resolve() != locate(installed['path'], base).resolve():
                    states[layer] = {'state': 'scope-mismatch', 'reason': 'Discovered path differs from the declared entry'}
                    continue
                if row.get('enabled') is False:
                    states[layer] = {'state': 'disabled', 'reason': 'Origin reports this capability disabled'}
                    continue
                if subject and row.get('subjectSha256') != subject:
                    states[layer] = {'state': 'stale', 'reason': 'Observation subject differs from current content/version digest'}
                    continue
                if layer == 'business':
                    if not subject:
                        states[layer] = {'state': 'unverified', 'reason': 'No current subject digest was supplied for version matching'}
                        continue
                    if row.get('result') != 'passed':
                        states[layer] = {'state': 'failed' if row.get('result') == 'failed' else 'unverified', 'reason': 'Business evidence does not report a passing terminal result'}
                        continue
                    if not row.get('evidence') or not row.get('workflow'):
                        raise ValueError('Business result needs a workflow and hashed result artifacts')
                    for artifact in row['evidence']:
                        evidence(artifact, file.parent)
                states[layer] = {'state': 'confirmed', 'evidenceSha256': ref['sha256'], 'origin': snapshot['origin'], 'observedAt': snapshot['observedAt']}
            except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
                states[layer] = {'state': 'invalid-evidence', 'reason': str(error)}
        required = capability.get('required', [])
        if not isinstance(required, list) or any(layer not in LAYERS for layer in required):
            raise ValueError('required must name only the four known layers')
        missing = [layer for layer in required if states[layer]['state'] != 'confirmed']
        results.append({'id': key[1], 'source': key[0], 'kind': capability['kind'], 'subjectSha256': subject, 'subjectScope': subject_scope, 'layers': states, 'required': required, 'requirementsMet': not missing, 'unmetRequired': missing})
    if not results:
        raise ValueError('At least one capability is required')
    return {'schemaVersion': 1, 'status': 'passed' if all(item['requirementsMet'] for item in results) else 'failed', 'scope': 'declared-evidence-audit', 'context': context, 'asOf': as_of.isoformat(), 'capabilityCount': len(results), 'capabilities': results, 'claims': 'Layer confirmation means matching supplied observations; it does not itself discover or execute a capability.'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inventory', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--as-of', help='ISO-8601 time including timezone; default is current UTC')
    parser.add_argument('--max-age-hours', type=float, default=24)
    args = parser.parse_args()
    try:
        if not 0 < args.max_age_hours <= 8760:
            raise ValueError('max-age-hours must be in (0, 8760]')
        file = Path(args.inventory).absolute()
        as_of = timestamp(args.as_of) if args.as_of else datetime.now(timezone.utc)
        result = audit(json.loads(file.read_text(encoding='utf-8')), file.parent, as_of, args.max_age_hours)
        result['inventorySha256'] = sha(file)
        output = Path(args.out)
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open('x', encoding='utf-8', newline='\n') as stream:
            json.dump(result, stream, ensure_ascii=False, indent=2)
            stream.write('\n')
        code = 0 if result['status'] == 'passed' else 1
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        result, code = {'status': 'error', 'error': str(error)}, 2
    print(json.dumps(result, ensure_ascii=False))
    return code


if __name__ == '__main__':
    sys.exit(main())
