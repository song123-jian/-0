#!/usr/bin/env python3
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import time
import tempfile
import zipfile
from pathlib import Path


KEYWORDS = {
    "network": [r"https?://[^\s\"'<>]+", r"wss?://[^\s\"'<>]+"],
    "crypto": [r"AES", r"DESede?", r"RSA", r"ECIES", r"HmacSHA\d+", r"PBKDF2", r"SecretKeySpec", r"IvParameterSpec"],
    "drm": [r"widevine", r"MediaDrm", r"ExoPlayer", r"DrmSession", r"license", r"provision"],
    "secrets": [r"api[_-]?key", r"secret", r"token", r"client[_-]?id", r"client[_-]?secret"],
}


def sha256_file(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def run_command(command, cwd=None, timeout=120):
    try:
        proc = subprocess.run(
            command,
            cwd=cwd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
        return {"command": command, "exit_code": proc.returncode, "output": proc.stdout}
    except Exception as exc:
        return {"command": command, "exit_code": None, "output": str(exc)}


def printable_strings(data, min_len=5):
    current = []
    for byte in data:
        if 32 <= byte <= 126:
            current.append(chr(byte))
        else:
            if len(current) >= min_len:
                yield "".join(current)
            current = []
    if len(current) >= min_len:
        yield "".join(current)


MAX_MEMBER_BYTES = 16 * 1024 * 1024
MAX_SCAN_BYTES = 128 * 1024 * 1024


def extract_strings(apk_path, limit=20000):
    """Read bounded decompressed members without writing archive paths to disk."""
    found = []
    scan = {
        "scope": "Printable ASCII from decompressed ZIP members",
        "member_byte_limit": MAX_MEMBER_BYTES,
        "total_byte_limit": MAX_SCAN_BYTES,
        "string_limit": limit,
        "bytes_scanned": 0,
        "read_budget_used": 0,
        "scanned_members": 0,
        "truncated": False,
        "skipped_members": [],
        "errors": [],
    }
    with zipfile.ZipFile(apk_path) as archive:
        members = [member for member in archive.infolist() if not member.is_dir()]
        scan["total_members"] = len(members)
        for member in members:
            remaining = MAX_SCAN_BYTES - scan["read_budget_used"]
            if len(found) >= limit or remaining <= 0:
                scan["truncated"] = True
                scan["skipped_members"].append({"member": member.filename, "reason": "global limit reached"})
                continue
            read_limit = min(MAX_MEMBER_BYTES, remaining, member.file_size)
            # Reserve attempted bytes even if CRC/decryption fails after reading.
            scan["read_budget_used"] += read_limit
            try:
                with archive.open(member) as stream:
                    data = stream.read(read_limit)
            except (OSError, RuntimeError, zipfile.BadZipFile, NotImplementedError) as error:
                scan["errors"].append({"member": member.filename, "error": type(error).__name__})
                continue
            scan["bytes_scanned"] += len(data)
            scan["scanned_members"] += 1
            if member.file_size > len(data):
                scan["truncated"] = True
                scan["skipped_members"].append({"member": member.filename, "reason": "member or total byte limit", "unread_bytes": member.file_size - len(data)})
            for value in printable_strings(data):
                if len(found) >= limit:
                    scan["truncated"] = True
                    scan["skipped_members"].append({"member": member.filename, "reason": "remaining strings exceed limit"})
                    break
                found.append(value)
    return found, scan


def grep_patterns(strings):
    findings = {}
    for category, patterns in KEYWORDS.items():
        matches = []
        for text in strings:
            for pattern in patterns:
                if re.search(pattern, text, re.I):
                    matches.append(text)
                    break
            if len(matches) >= 200:
                break
        findings[category] = sorted(set(matches))[:200]
    return findings


def parse_manifest_from_apktool(decoded_dir):
    manifest = decoded_dir / "AndroidManifest.xml"
    if not manifest.exists():
        return []
    text = manifest.read_text(encoding="utf-8", errors="replace")
    components = []
    pattern = re.compile(r"<(activity|activity-alias|service|receiver|provider)\b([^>]*)>", re.I)
    for match in pattern.finditer(text):
        kind, attrs = match.groups()
        name = re.search(r'android:name="([^"]+)"', attrs)
        exported = re.search(r'android:exported="([^"]+)"', attrs)
        permission = re.search(r'android:permission="([^"]+)"', attrs)
        components.append({
            "type": kind,
            "name": name.group(1) if name else "",
            "exported": exported.group(1) if exported else "implicit-or-unspecified",
            "permission": permission.group(1) if permission else "",
        })
    return components


def write_report(report_path, payload):
    lines = []
    lines.append("# APK Static Analysis Report")
    lines.append("")
    lines.append("This report is for owned or authorized APK analysis only.")
    lines.append("")
    lines.append("## Artifact")
    lines.append("")
    lines.append(f"- Path: `{payload['apk_path']}`")
    lines.append(f"- SHA-256: `{payload['sha256']}`")
    lines.append(f"- Size: `{payload['size_bytes']}` bytes")
    lines.append(f"- Generated: `{payload['generated_at']}`")
    lines.append("")
    lines.append("## Tool Stages")
    lines.append("")
    for stage in payload["stages"]:
        status = "passed" if stage["ran"] and stage["exit_code"] == 0 else "skipped" if not stage["ran"] else "failed"
        lines.append(f"- {stage['name']}: {status}")
    lines.append("")
    lines.append("## Exported Component Candidates")
    lines.append("")
    if payload["components"]:
        lines.append("| Type | Name | Exported | Permission |")
        lines.append("|---|---|---|---|")
        for item in payload["components"]:
            lines.append(f"| {item['type']} | `{item['name']}` | {item['exported']} | `{item['permission']}` |")
    else:
        lines.append("No decoded manifest component table was available.")
    lines.append("")
    lines.append("## String Indicators")
    lines.append("")
    lines.append("This bounded scan reads printable ASCII from decompressed ZIP members; Unicode, encrypted or omitted content may remain unobserved.")
    scan = payload["string_scan"]
    lines.append(f"Scanned members: {scan['scanned_members']}/{scan['total_members']}; bytes: {scan['bytes_scanned']}; truncated: {scan['truncated']}; member errors: {len(scan['errors'])}.")
    lines.append("Check string_scan in findings.json for limits and skipped/error details. No match does not establish absence of risk.")
    lines.append("")
    for category, values in payload["string_indicators"].items():
        lines.append(f"### {category}")
        if not values:
            lines.append("- None found in printable-string scan.")
        else:
            for value in values[:30]:
                redacted = re.sub(r"(?i)(api[_-]?key|secret|token)=([^&\s]+)", r"\1=<redacted>", value)
                lines.append(f"- `{redacted[:220]}`")
        lines.append("")
    lines.append("## Recommended Follow-Up")
    lines.append("")
    lines.append("- Review exported components with `android-manifest-exported-audit`.")
    lines.append("- Review code structure with `android-dex-decompile`.")
    lines.append("- Review crypto indicators with `android-crypto-parameter-audit`.")
    lines.append("- Review DRM indicators with `android-drm-info-audit`.")
    lines.append("- Convert final findings with `mobile-reverse-report`.")
    report_path.write_text("\n".join(lines), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description="Run a safe static APK analysis pipeline.")
    parser.add_argument("apk", help="Path to an authorized APK")
    parser.add_argument("--out-dir", default="outputs/apk-analysis", help="Output directory root")
    parser.add_argument("--no-jadx", action="store_true", help="Skip jadx decompilation")
    parser.add_argument("--no-apktool", action="store_true", help="Skip apktool decoding")
    args = parser.parse_args()

    apk_path = Path(args.apk).expanduser().resolve()
    if not apk_path.exists():
        raise SystemExit(f"APK not found: {apk_path}")
    if apk_path.suffix.lower() != ".apk":
        raise SystemExit(f"Expected .apk file: {apk_path}")

    if not zipfile.is_zipfile(apk_path):
        raise SystemExit(f"Invalid APK ZIP container: {apk_path}")
    stamp = time.strftime("%Y%m%d-%H%M%S")
    output_root = Path(args.out_dir).expanduser().resolve()
    output_root.mkdir(parents=True, exist_ok=True)
    out_dir = Path(tempfile.mkdtemp(prefix=f"{apk_path.stem}-{stamp}-", dir=output_root))

    strings, string_scan = extract_strings(apk_path)
    (out_dir / "strings.txt").write_text("\n".join(strings), encoding="utf-8")

    stages = []
    components = []

    aapt = shutil.which("aapt") or shutil.which("aapt2")
    if aapt:
        result = run_command([aapt, "dump", "badging", str(apk_path)], timeout=60)
        (out_dir / "aapt-badging.txt").write_text(result["output"], encoding="utf-8")
        stages.append({"name": "aapt badging", "ran": True, "exit_code": result["exit_code"]})
    else:
        stages.append({"name": "aapt badging", "ran": False, "exit_code": None})

    apksigner = shutil.which("apksigner")
    if apksigner:
        result = run_command([apksigner, "verify", "--print-certs", str(apk_path)], timeout=60)
        (out_dir / "apksigner.txt").write_text(result["output"], encoding="utf-8")
        stages.append({"name": "apksigner verify", "ran": True, "exit_code": result["exit_code"]})
    else:
        stages.append({"name": "apksigner verify", "ran": False, "exit_code": None})

    apktool = shutil.which("apktool")
    decoded_dir = out_dir / "apktool"
    if apktool and not args.no_apktool:
        result = run_command([apktool, "d", "-f", "-o", str(decoded_dir), str(apk_path)], timeout=180)
        (out_dir / "apktool.log").write_text(result["output"], encoding="utf-8")
        stages.append({"name": "apktool decode", "ran": True, "exit_code": result["exit_code"]})
        if result["exit_code"] == 0:
            components = parse_manifest_from_apktool(decoded_dir)
    else:
        stages.append({"name": "apktool decode", "ran": False, "exit_code": None})

    jadx = shutil.which("jadx")
    jadx_dir = out_dir / "jadx"
    if jadx and not args.no_jadx:
        result = run_command([jadx, "-d", str(jadx_dir), str(apk_path)], timeout=240)
        (out_dir / "jadx.log").write_text(result["output"], encoding="utf-8")
        stages.append({"name": "jadx decompile", "ran": True, "exit_code": result["exit_code"]})
    else:
        stages.append({"name": "jadx decompile", "ran": False, "exit_code": None})

    zip_entries = []
    with zipfile.ZipFile(apk_path) as zf:
        zip_entries = zf.namelist()
    (out_dir / "zip-entries.txt").write_text("\n".join(zip_entries), encoding="utf-8")

    payload = {
        "apk_path": str(apk_path),
        "sha256": sha256_file(apk_path),
        "size_bytes": apk_path.stat().st_size,
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "output_dir": str(out_dir),
        "stages": stages,
        "components": components,
        "string_indicators": grep_patterns(strings),
        "string_scan_scope": string_scan["scope"],
        "string_scan_limit": string_scan["string_limit"],
        "string_scan_truncated": string_scan["truncated"],
        "string_scan": string_scan,
        "zip_entry_count": len(zip_entries),
    }
    (out_dir / "findings.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    write_report(out_dir / "report.md", payload)
    print(out_dir)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
