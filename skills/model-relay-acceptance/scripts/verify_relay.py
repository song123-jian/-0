#!/usr/bin/env python3
"""Check normalized relay evidence without launching or modifying the application."""
import argparse
import hashlib
import json
from pathlib import Path
import sys


def sha(file):
    with file.open('rb') as stream:
        value = hashlib.file_digest(stream, 'sha256').hexdigest()
    return value


def evidence(item, base):
    file = Path(item['path'])
    if not file.is_absolute():
        file = base / file
    if not file.is_file() or sha(file) != item['sha256']:
        raise ValueError('Missing or changed evidence: ' + str(file))
    return file


def check_case(case, models, enabled, threshold, base, actual):
    issues = []
    def fail(message):
        issues.append(message)
    main = case['baseModel']
    if main not in models:
        raise ValueError('Unknown base model')
    current = main
    generation = 0
    phase = 'new'
    previous_seq = -1
    failures = 0
    signature = None
    assistance = False
    manual = False
    verified = False
    released = False
    operations = set()
    relays = 0
    saw_cancel = False
    saw_manual = False
    saw_external = False
    saw_relay_failure = False
    saw_unavailable = False
    saw_late = False
    for item in case.get('evidence', []):
        evidence(item, base)
    if actual and not case.get('evidence'):
        fail('Actual-app cases require hashed raw evidence')
    events = case.get('events', [])
    for event in events:
        seq = event.get('seq')
        if type(seq) is not int or seq <= previous_seq:
            fail('Event sequence must be strictly increasing')
        else:
            previous_seq = seq
        if event.get('taskId') != case['taskId'] or event.get('chatId') != case['chatId']:
            fail('Task/chat continuity lost')
        kind = event.get('type')
        event_generation = event.get('generation')
        if kind == 'late_result_ignored':
            if type(event_generation) is not int or event_generation >= generation:
                fail('Ignored result must belong to an older generation')
            saw_late = True
            continue
        advancing = kind in ('relay_started', 'base_resumed', 'manual_switch', 'cancelled')
        expected_generation = generation + 1 if advancing else generation
        if type(event_generation) is not int or event_generation != expected_generation:
            fail('Invalid generation for ' + str(kind))
        if phase in ('cancelled', 'completed') and kind != 'resources_released':
            fail('Non-cleanup event after terminal state: ' + str(kind))
        if phase == 'cancelling' and kind not in ('cancelled', 'resources_released'):
            fail('Work continued after cancellation was requested')
        if kind == 'task_started':
            if phase != 'new' or event.get('model') != main:
                fail('Task must start once in the base model')
            phase = 'running'
        elif kind == 'execution_failed':
            if phase not in ('running', 'assisting'):
                fail('Failure outside active work')
            if event.get('failureClass') == 'external':
                saw_external = True
                failures, signature, assistance = 0, None, False
            elif event.get('failureClass') == 'model' and event.get('signature'):
                failures = failures + 1 if event['signature'] == signature else 1
                signature = event['signature']
            else:
                fail('Failure requires model/external classification and signature')
        elif kind == 'assistance_requested':
            if phase not in ('running', 'assisting') or event.get('source') != 'tool' or not event.get('requestId'):
                fail('Assistance must be an explicit tool request in a running task')
            assistance = True
        elif kind == 'relay_started':
            target = event.get('model')
            if not enabled or manual or phase not in ('running', 'assisting'):
                fail('Automatic relay was disabled, manually overridden, or out of phase')
            if target not in models or models[target] <= models.get(current, float('inf')):
                fail('Relay target must be configured and stronger than the current model')
            reason = event.get('reason')
            if not ((reason == 'assistance' and assistance) or (reason == 'consecutive-failures' and failures >= threshold)):
                fail('Relay lacked qualifying runtime evidence')
            if target in models:
                current = target
            generation = expected_generation
            phase = 'assisting'
            failures, signature, assistance, verified = 0, None, False, False
            relays += 1
        elif kind in ('relay_answer', 'relay_failed'):
            if phase != 'assisting' or event.get('model') != current:
                fail('Relay result did not match the active relay')
            phase = 'returning'
            saw_relay_failure = saw_relay_failure or kind == 'relay_failed'
        elif kind == 'base_resumed':
            if phase != 'returning' or event.get('model') != main:
                fail('Return must resume the base model after the relay result')
            generation = expected_generation
            current, phase, verified = main, 'running', False
        elif kind == 'base_verified':
            if phase != 'running' or current != main or event.get('model') != main:
                fail('Only the resumed base model may verify this task')
            verified = True
        elif kind == 'manual_switch':
            target = event.get('model')
            if phase not in ('running', 'assisting', 'returning') or target not in models:
                fail('Invalid manual switch')
            generation = expected_generation
            current, phase, manual, verified = target, 'running', True, False
            failures, signature, assistance = 0, None, False
            saw_manual = True
        elif kind == 'manual_released':
            if not manual or event.get('source') != 'user':
                fail('Manual override release requires an explicit user action')
            manual = False
        elif kind == 'tool_succeeded':
            operation = event.get('operationId')
            if phase not in ('running', 'assisting') or not operation:
                fail('Tool success requires an operation ID during active work')
            elif operation in operations:
                fail('Previously successful operation was replayed: ' + operation)
            operations.add(operation)
            for item in event.get('effects', []):
                evidence(item, base)
            failures, signature = 0, None
        elif kind == 'output_committed':
            if phase != 'running' or event.get('model') != current:
                fail('Output committed outside the current running model')
        elif kind == 'relay_unavailable':
            if phase != 'running' or event.get('reason') != 'no-stronger-model':
                fail('Invalid unavailable event')
            if any(level > models[current] for level in models.values()):
                fail('Reported no stronger model while one was configured')
            saw_unavailable = True
        elif kind == 'cancel_requested':
            if phase not in ('running', 'assisting', 'returning'):
                fail('Invalid cancellation phase')
            phase, saw_cancel = 'cancelling', True
        elif kind == 'cancelled':
            if phase != 'cancelling':
                fail('Cancelled requires an earlier cancel request')
            generation, phase = expected_generation, 'cancelled'
        elif kind == 'resources_released':
            if phase not in ('cancelled', 'completed') or any(type(event.get(key)) is not int or event[key] != 0 for key in ('activeCalls', 'queueSlots', 'childTasks')):
                fail('Resource release requires a terminal state and all three zero counters')
            released = True
        elif kind == 'task_completed':
            if phase != 'running' or (not manual and (current != main or not verified)):
                fail('Completion requires base verification, unless a manual override controls the task')
            persisted = event.get('persistedOutput')
            if actual and not persisted:
                fail('Actual-app completion requires persisted output readback')
            if persisted:
                evidence(persisted, base)
                if persisted['sha256'] != event.get('finalTextSha256'):
                    fail('Persisted text differs from final text')
            phase = 'completed'
        else:
            fail('Unknown event: ' + str(kind))
    if phase not in ('cancelled', 'completed') or not released:
        fail('Case has no terminal state with confirmed resource release')
    scenario = case['scenario']
    requirements = {'upgrade-return': relays > 0 and phase == 'completed' and not saw_manual,
                    'cancel': saw_cancel and phase == 'cancelled',
                    'manual-priority': saw_manual and saw_late,
                    'external-failure': saw_external and relays == 0,
                    'relay-failure': saw_relay_failure and phase == 'completed',
                    'no-stronger-model': saw_unavailable and relays == 0,
                    'disabled': not enabled and relays == 0,
                    'repeated-relay': relays >= 2 and phase == 'completed'}
    if scenario not in requirements or not requirements[scenario]:
        fail('Scenario evidence incomplete: ' + str(scenario))
    return {'id': case['id'], 'scenario': scenario, 'status': 'passed' if not issues else 'failed', 'relayCount': relays, 'operationCount': len(operations), 'issues': issues}


def verify(trace, base):
    if trace.get('schemaVersion') != 1:
        raise ValueError('Expected schemaVersion 1')
    execution = trace['execution']
    kind = execution['kind']
    if kind not in ('checker-fixture', 'actual-app-controlled-model', 'actual-app-live-model'):
        raise ValueError('Unknown execution kind')
    actual = kind != 'checker-fixture'
    if actual:
        if not execution.get('runId') or not execution.get('profilePath'):
            raise ValueError('Actual-app evidence needs a run ID and isolated profile path')
        evidence(execution['executable'], base)
    models = {}
    model_ids = set()
    for model in trace['models']:
        if model['id'] in model_ids or type(model['level']) is not int or model['level'] < 0:
            raise ValueError('Model IDs must be unique and levels nonnegative integers')
        model_ids.add(model['id'])
        if model.get('configured') is True:
            models[model['id']] = model['level']
    ids = set()
    results = []
    for case in trace['cases']:
        if not case.get('id') or case['id'] in ids or not case.get('taskId') or not case.get('chatId'):
            raise ValueError('Cases need unique IDs and stable task/chat IDs')
        ids.add(case['id'])
        if type(case.get('enabled')) is not bool:
            raise ValueError('Every case must record its saved automatic-relay switch')
        threshold = case.get('failureThreshold', 2)
        if type(threshold) is not int or threshold < 1:
            raise ValueError('Invalid failure threshold')
        results.append(check_case(case, models, case['enabled'], threshold, base, actual))
    if not results:
        raise ValueError('At least one case is required')
    return {'schemaVersion': 1, 'status': 'passed' if all(case['status'] == 'passed' for case in results) else 'failed', 'scope': 'relay-evidence-consistency', 'executionKind': kind, 'caseCount': len(results), 'cases': results, 'modelQualityVerified': False, 'independentApplicationExecution': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--trace', required=True)
    parser.add_argument('--out', required=True)
    args = parser.parse_args()
    try:
        file = Path(args.trace).absolute()
        result = verify(json.loads(file.read_text(encoding='utf-8')), file.parent)
        result['traceSha256'] = sha(file)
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
