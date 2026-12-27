#!/usr/bin/env python3
import argparse
import json
import shutil
import subprocess
from dataclasses import asdict, dataclass


TOOLS = [
    ("java", ["java", "-version"], "Java runtime required by jadx/apktool"),
    ("keytool", ["keytool", "-help"], "Certificate and keystore inspection"),
    ("jadx", ["jadx", "--version"], "DEX to Java decompiler CLI"),
    ("jadx-gui", ["jadx-gui", "--version"], "DEX GUI decompiler"),
    ("apktool", ["apktool", "--version"], "APK resource and manifest decoder"),
    ("aapt", ["aapt", "version"], "APK badging and manifest metadata"),
    ("aapt2", ["aapt2", "version"], "Modern Android asset packaging tool"),
    ("apksigner", ["apksigner", "--version"], "APK signing certificate verification"),
    ("adb", ["adb", "version"], "Android device bridge"),
    ("zipalign", ["zipalign", "-h"], "APK alignment check"),
    ("baksmali", ["baksmali", "--version"], "DEX to smali disassembler"),
    ("dexdump", ["dexdump", "-h"], "DEX structure dump"),
    ("strings", ["strings", "--version"], "Printable string extraction"),
    ("rg", ["rg", "--version"], "Fast recursive search"),
]


@dataclass
class ToolResult:
    name: str
    available: bool
    path: str | None
    role: str
    version: str
    error: str
    probe_passed: bool = False


def run_version(command, allowed_exit_codes=(0,)):
    try:
        proc = subprocess.run(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=8,
        )
    except Exception as exc:
        return "", str(exc)
    text = (proc.stdout or "").strip()
    first_lines = "\n".join(text.splitlines()[:3])
    if proc.returncode not in allowed_exit_codes:
        return first_lines, f"exit code {proc.returncode}"
    return first_lines, "" if first_lines else "probe returned no version/help output"


def check_tool(name, command, role):
    resolved = shutil.which(name)
    if not resolved:
        return ToolResult(name, False, None, role, "", "not found on PATH")
    # available preserves the existing PATH-discovery field; probe_passed is separate.
    allowed = (0, 1) if command[-1] in ("-h", "-help") else (0,)
    version, error = run_version([resolved, *command[1:]], allowed)
    return ToolResult(name, True, resolved, role, version, error, not error)


def main():
    parser = argparse.ArgumentParser(description="Check local Android analysis toolchain readiness.")
    parser.add_argument("--json", action="store_true", help="Emit JSON instead of text")
    args = parser.parse_args()

    results = [check_tool(*item) for item in TOOLS]
    lookup = {item.name: item.probe_passed for item in results}
    baseline = lookup.get("java", False) and lookup.get("jadx", False) and lookup.get("apktool", False) and (
        lookup.get("aapt", False) or lookup.get("aapt2", False)
    )
    payload = {
        "baseline_passed": baseline,
        "baseline_required": ["java", "jadx", "apktool", "aapt or aapt2"],
        "tools": [asdict(item) for item in results],
        "missing": [item.name for item in results if not item.available],
        "unverified": [item.name for item in results if item.available and not item.probe_passed],
    }

    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 0 if baseline else 2

    print("Android toolchain readiness")
    print("=" * 31)
    print(f"Baseline: {'PASS' if baseline else 'FAIL'}")
    print("Required baseline: java, jadx, apktool, aapt or aapt2")
    print()
    for item in results:
        status = "OK" if item.probe_passed else "UNVERIFIED" if item.available else "MISSING"
        print(f"[{status}] {item.name}")
        print(f"  role: {item.role}")
        if item.path:
            print(f"  path: {item.path}")
        if item.version:
            print(f"  version: {item.version}")
        if item.error:
            print(f"  note: {item.error}")
    if payload["missing"]:
        print()
        print("Missing tools:")
        for name in payload["missing"]:
            print(f"  - {name}")
    return 0 if baseline else 2


if __name__ == "__main__":
    raise SystemExit(main())
