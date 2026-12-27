#!/usr/bin/env python3
"""Read-only component and Windows shortcut checks. Python standard library only."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import stat
import subprocess
import sys


def digest(file):
    before = file.stat()
    value = hashlib.sha256()
    with file.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(block)
    after = file.stat()
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise ValueError('File changed during hashing: ' + str(file))
    return value.hexdigest()


def relative(value):
    value = str(value).replace('\\', '/')
    if not value or value.startswith('/') or PureWindowsPath(value).drive:
        raise ValueError('Expected a relative component path: ' + value)
    if any(part in ('', '.', '..') or ':' in part for part in value.split('/')):
        raise ValueError('Unsafe component path: ' + value)
    return value


def reparse(file):
    return file.is_symlink() or bool(file.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT) if os.name == 'nt' else file.is_symlink()


def scan(root, exclusions):
    if not root.is_dir() or reparse(root):
        raise ValueError('Root must be an existing ordinary directory')
    result = {}
    seen = set()
    for parent, directories, filenames in os.walk(root, followlinks=False):
        kept = []
        for name in directories:
            file = Path(parent) / name
            key = file.relative_to(root).as_posix()
            if any(key.casefold() == item.casefold() or key.casefold().startswith(item.casefold() + '/') for item in exclusions):
                continue
            if reparse(file):
                raise ValueError('Reparse point is outside this verifier contract: ' + key)
            kept.append(name)
        directories[:] = kept
        for name in filenames:
            file = Path(parent) / name
            key = relative(file.relative_to(root).as_posix())
            if any(key.casefold() == item.casefold() or key.casefold().startswith(item.casefold() + '/') for item in exclusions):
                continue
            if reparse(file) or not file.is_file():
                raise ValueError('Not an ordinary component file: ' + key)
            if key.casefold() in seen:
                raise ValueError('Case-insensitive duplicate path: ' + key)
            seen.add(key.casefold())
            result[key] = {'size': file.stat().st_size, 'sha256': digest(file)}
    if not result:
        raise ValueError('The versioned component set is empty')
    return dict(sorted(result.items()))


def load_manifest(file):
    data = json.loads(file.read_text(encoding='utf-8'))
    if data.get('schemaVersion') != 1 or not isinstance(data.get('version'), str) or not data['version']:
        raise ValueError('Invalid manifest schema/version')
    exclusions = [relative(item) for item in data.get('excluded', [])]
    entry = relative(data['entry'])
    if not isinstance(data.get('files'), list) or not data['files']:
        raise ValueError('Manifest files must be nonempty')
    result = {}
    seen = set()
    for item in data['files']:
        key = relative(item['path'])
        if key.casefold() in seen:
            raise ValueError('Duplicate manifest component: ' + key)
        if type(item.get('size')) is not int or item['size'] < 0:
            raise ValueError('Invalid component size')
        value = item.get('sha256', '')
        if len(value) != 64 or any(char not in '0123456789abcdef' for char in value):
            raise ValueError('Invalid SHA-256')
        if any(key.casefold() == exc.casefold() or key.casefold().startswith(exc.casefold() + '/') for exc in exclusions):
            raise ValueError('Manifest component also excluded: ' + key)
        seen.add(key.casefold())
        result[key] = {'size': item['size'], 'sha256': value}
    if entry not in result:
        raise ValueError('Entry is not a component in the manifest')
    return data, exclusions, result


def shortcut_info(file):
    if os.name != 'nt':
        raise ValueError('Shortcut inspection requires Windows')
    if not file.is_file() or file.suffix.lower() != '.lnk':
        raise ValueError('Shortcut must be an existing .lnk file')
    script = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $ErrorActionPreference='Stop'; $link=(New-Object -ComObject WScript.Shell).CreateShortcut($env:SKILL_SHORTCUT_PATH); @{target=$link.TargetPath;workingDirectory=$link.WorkingDirectory;arguments=$link.Arguments}|ConvertTo-Json -Compress"
    env = dict(os.environ, SKILL_SHORTCUT_PATH=str(file))
    response = subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script], env=env, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=20)
    if response.returncode:
        raise ValueError('Windows shortcut inspection failed; inspect this shortcut manually')
    return json.loads(response.stdout)


def save_new(file, data, protected_root=None):
    file = file.absolute()
    if protected_root and file.resolve().is_relative_to(protected_root.resolve()):
        raise ValueError('Write the report/manifest outside the component root')
    file.parent.mkdir(parents=True, exist_ok=True)
    with file.open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(data, stream, ensure_ascii=False, indent=2)
        stream.write('\n')


def execute(args):
    root = Path(args.root).absolute()
    if args.command == 'snapshot':
        exclusions = [relative(item) for item in args.exclude]
        files = scan(root, exclusions)
        entry = relative(args.entry)
        if entry not in files:
            raise ValueError('Entry was missing or excluded')
        result = {'schemaVersion': 1, 'version': args.version, 'versionEvidence': 'caller-supplied; embedded version and UI must be checked separately', 'entry': entry, 'excluded': exclusions, 'files': [dict(path=key, **value) for key, value in files.items()]}
        if not args.version.strip():
            raise ValueError('Version must be nonempty')
        save_new(Path(args.out), result, root)
        return {'status': 'passed', 'scope': 'component-snapshot', 'fileCount': len(files), 'manifest': str(Path(args.out).absolute())}, 0
    manifest, exclusions, expected = load_manifest(Path(args.manifest))
    actual = scan(root, exclusions)
    issues = []
    for key in sorted(set(expected) | set(actual)):
        if key not in actual:
            issues.append({'kind': 'missing', 'path': key})
        elif key not in expected:
            issues.append({'kind': 'unexpected', 'path': key})
        elif expected[key] != actual[key]:
            issues.append({'kind': 'changed', 'path': key})
    if args.expected_version and manifest['version'] != args.expected_version:
        issues.append({'kind': 'manifest-version-mismatch'})
    shortcut = None
    if args.shortcut:
        info = shortcut_info(Path(args.shortcut).absolute())
        target = Path(info['target'])
        wanted = (root / manifest['entry']).resolve()
        shortcut = {'path': str(Path(args.shortcut).absolute()), 'target': str(target), 'workingDirectory': info['workingDirectory'], 'argumentsSha256': hashlib.sha256(info['arguments'].encode('utf-8')).hexdigest()}
        if not target.is_absolute() or target.resolve() != wanted:
            issues.append({'kind': 'shortcut-target-mismatch'})
        if args.working_directory and Path(info['workingDirectory']).resolve() != Path(args.working_directory).resolve():
            issues.append({'kind': 'shortcut-working-directory-mismatch'})
        if args.expected_arguments_sha256 and shortcut['argumentsSha256'] != args.expected_arguments_sha256.lower():
            issues.append({'kind': 'shortcut-arguments-mismatch'})
    elif args.working_directory or args.expected_arguments_sha256:
        raise ValueError('Shortcut options require --shortcut')
    result = {'schemaVersion': 1, 'status': 'passed' if not issues else 'failed', 'scope': 'component-and-entry-integrity-only', 'root': str(root), 'version': manifest['version'], 'manifestSha256': digest(Path(args.manifest)), 'fileCount': len(actual), 'issues': issues, 'shortcut': shortcut, 'businessWorkflowVerified': False}
    save_new(Path(args.out), result, root)
    return result, 1 if issues else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest='command', required=True)
    snapshot = subs.add_parser('snapshot')
    snapshot.add_argument('--root', required=True)
    snapshot.add_argument('--entry', required=True)
    snapshot.add_argument('--version', required=True)
    snapshot.add_argument('--exclude', action='append', default=[])
    snapshot.add_argument('--out', required=True)
    verify = subs.add_parser('verify')
    verify.add_argument('--root', required=True)
    verify.add_argument('--manifest', required=True)
    verify.add_argument('--out', required=True)
    verify.add_argument('--expected-version')
    verify.add_argument('--shortcut')
    verify.add_argument('--working-directory')
    verify.add_argument('--expected-arguments-sha256')
    args = parser.parse_args()
    try:
        result, code = execute(args)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError) as error:
        result, code = {'status': 'error', 'error': str(error)}, 2
    print(json.dumps(result, ensure_ascii=False))
    return code


if __name__ == '__main__':
    sys.exit(main())
