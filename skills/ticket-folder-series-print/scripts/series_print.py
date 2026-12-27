#!/usr/bin/env python3
"""Plan and safely orchestrate several A5 ticket folders."""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, Iterable

SCHEMA_VERSION = "1"
DEFAULT_PRINTER = "Canon Generic Plus PCL6"
DEFAULT_DPI = 600
ACTIVE_STATES = {"dispatching", "submitting", "submitted"}


class SeriesError(RuntimeError):
    """Safe-to-report batch planning or execution error."""


def _canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _norm(path: Path) -> str:
    return os.path.normcase(str(path.resolve()))


def _now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _discover_helper() -> Path:
    candidates = []
    override = os.environ.get("A5_FOLDER_TICKET_PRINT_HELPER")
    if override:
        candidates.append(Path(override).expanduser())
    skills = Path(__file__).resolve().parents[2]
    candidates.append(skills / "a5-folder-ticket-print" / "scripts" / "batch_print_a5.py")
    for path in candidates:
        if path.is_file():
            return path.resolve()
    raise SeriesError("找不到 a5-folder-ticket-print 的 batch_print_a5.py")


def load_helper(path: Path | None = None) -> Any:
    """Load the existing renderer/printer helper without copying its logic."""
    helper_path = (path or _discover_helper()).resolve()
    spec = importlib.util.spec_from_file_location("a5_folder_ticket_print_helper", helper_path)
    if spec is None or spec.loader is None:
        raise SeriesError(f"无法加载打印助手: {helper_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _source_signature(folder: Path, analysis: dict[str, Any]) -> list[dict[str, Any]]:
    signature = []
    for record in analysis.get("files", []):
        path = folder / record["name"]
        if not path.is_file():
            raise SeriesError(f"预检后文件不存在: {path}")
        signature.append({
            "name": record["name"],
            "sha256": _sha256_file(path),
            "pages": int(record["pages"]),
            "copies": int(record["copies"]),
        })
    return signature


def _verify_source_signature(item: dict[str, Any]) -> None:
    folder = Path(item["folder"])
    if _source_signature(folder, item["analysis"]) != item["source_signature"]:
        raise SeriesError(f"预检后源文件发生变化: {folder}")


def make_plan(folders: Iterable[Path | str], printer: str, helper: Any) -> dict[str, Any]:
    """Analyze top-level PDFs and produce an order-independent batch plan."""
    if not printer.strip():
        raise SeriesError("打印机名称不能为空")
    paths = [Path(raw).expanduser().resolve() for raw in folders]
    if not paths:
        raise SeriesError("至少需要一个目录")
    seen: set[str] = set()
    items: list[dict[str, Any]] = []
    for folder in paths:
        key = _norm(folder)
        if key in seen:
            raise SeriesError(f"批次中存在重复目录: {folder}")
        seen.add(key)
        if not folder.is_dir():
            raise SeriesError(f"目录不存在: {folder}")
        analysis = helper.analyze_folder(folder)
        if int(analysis.get("pdf_count", 0)) == 0:
            raise SeriesError(f"目录中没有顶层 PDF: {folder}")
        items.append({
            "folder": str(folder),
            "analysis": analysis,
            "source_signature": _source_signature(folder, analysis),
            "duplicate_groups": analysis.get("duplicate_groups", []),
        })
    items.sort(key=lambda item: _norm(Path(item["folder"])))
    totals = {key: sum(int(item["analysis"][key]) for item in items)
              for key in ("pdf_count", "zip_excluded_count", "rail_count",
                          "regular_count", "source_pages", "expected_jobs")}
    identity = {"schema_version": SCHEMA_VERSION, "printer": printer.strip().casefold(),
                "railway_copies": 2, "regular_copies": 1,
                "folders": [{"folder": x["folder"], "files": x["source_signature"]}
                            for x in items]}
    plan_id = _sha256_bytes(_canonical(identity).encode("utf-8"))
    return {"schema_version": SCHEMA_VERSION, "plan_id": plan_id, "printer": printer,
            "dpi": DEFAULT_DPI, "folders": items, "totals": totals, "created_at": _now()}


class Ledger:
    """Small JSON ledger with atomic file replacement and a claim lock."""

    def __init__(self, root: Path):
        self.root = root.expanduser().resolve()
        self.runs = self.root / "runs"
        self.locks = self.root / "locks"

    @staticmethod
    def _write_json(path: Path, value: dict[str, Any]) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
        temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(temporary, path)

    def _manifest_paths(self) -> list[Path]:
        return sorted(self.runs.glob("*/manifest.json")) if self.runs.exists() else []

    def read(self, run_id: str) -> dict[str, Any]:
        path = self.runs / run_id / "manifest.json"
        if not path.is_file():
            raise SeriesError(f"找不到批次记录: {run_id}")
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise SeriesError(f"批次记录损坏，不能安全重试: {path}") from exc

    def _existing_for_plan(self, plan_id: str) -> list[dict[str, Any]]:
        records = []
        for path in self._manifest_paths():
            try:
                record = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as exc:
                raise SeriesError(f"发现无法读取的批次记录: {path}") from exc
            if record.get("plan_id") == plan_id:
                records.append(record)
        return records

    def claim(self, plan: dict[str, Any], allow_reprint: bool = False) -> dict[str, Any]:
        self.root.mkdir(parents=True, exist_ok=True)
        self.runs.mkdir(parents=True, exist_ok=True)
        self.locks.mkdir(parents=True, exist_ok=True)
        lock = self.locks / f"{plan['plan_id']}.lock"
        try:
            lock.mkdir()
        except FileExistsError as exc:
            raise SeriesError("同一批次正在被另一个进程处理") from exc
        try:
            existing = self._existing_for_plan(plan["plan_id"])
            if any(record.get("state") in ACTIVE_STATES for record in existing):
                raise SeriesError("同一批次已有进行中的任务")
            if existing and not allow_reprint:
                raise SeriesError("同一批次已有记录；需要显式 --allow-reprint 才能重打")
            run_id = f"{plan['plan_id'][:16]}-{uuid.uuid4().hex[:10]}"
            record = {
                "schema_version": SCHEMA_VERSION,
                "run_id": run_id,
                "plan_id": plan["plan_id"],
                "printer": plan["printer"],
                "state": "dispatching",
                "created_at": _now(),
                "updated_at": _now(),
                "plan": plan,
            }
            self._write_json(self.runs / run_id / "manifest.json", record)
            return record
        finally:
            try:
                lock.rmdir()
            except OSError:
                pass

    def update(self, run_id: str, **changes: Any) -> dict[str, Any]:
        record = self.read(run_id)
        record.update(changes)
        record["updated_at"] = _now()
        self._write_json(self.runs / run_id / "manifest.json", record)
        return record

    def write_summary(self, run_id: str, result: dict[str, Any]) -> None:
        counts = result.get("counts", {})
        lines = [
            f"# Ticket folder series {run_id}",
            "",
            f"- State: `{result.get('state')}`",
            f"- Printer: `{result.get('printer')}`",
            f"- Expected jobs: {counts.get('expected_jobs')}",
            f"- Submitted jobs: {counts.get('submitted_jobs')}",
            f"- Queue-observed jobs: {counts.get('queue_observed_jobs')}",
            f"- Queue-drained jobs: {counts.get('queue_drained_jobs')}",
            f"- Physical output independently verified: {result.get('physical_output_verified', False)}",
        ]
        path = self.runs / run_id / "summary.md"
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def prepare_batch(plan: dict[str, Any], staging: Path, helper: Any, run_id: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Render each folder through the existing helper and merge the manifests."""
    staging.mkdir(parents=True, exist_ok=True)
    jobs: list[dict[str, Any]] = []
    batch_tag = run_id.replace("-", "")[-12:]
    for index, item in enumerate(plan["folders"], start=1):
        _verify_source_signature(item)
        folder_stage = staging / f"folder-{index:02d}"
        rendered = helper.render_jobs(
            folder=Path(item["folder"]),
            analysis=item["analysis"],
            temp_dir=folder_stage,
            dpi=int(plan["dpi"]),
            sample_first_rail=False,
        )
        for job in rendered["jobs"]:
            copied = dict(job)
            copied["folder"] = item["folder"]
            copied["document_stub"] = f"Series_{batch_tag}_{index:02d}_{job['document_stub']}"
            jobs.append(copied)
    expected: list[dict[str, Any]] = []
    counter = 0
    for job in jobs:
        for copy_number in range(1, int(job["copies"]) + 1):
            counter += 1
            expected.append({
                "document": f"A5Folder_{counter:03d}_{job['document_stub']}_p{job['page']}_c{copy_number}",
                "file": job["file"],
                "folder": job["folder"],
                "page": int(job["page"]),
                "copy": copy_number,
            })
    return {"expected_jobs": len(expected), "sample_first_rail": False, "jobs": jobs}, expected


def _powershell(script: str) -> str:
    executable = shutil.which("powershell.exe") or shutil.which("powershell")
    if not executable:
        raise SeriesError("Windows PowerShell 不可用，无法查询打印队列")
    completed = subprocess.run(
        [executable, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
        capture_output=True, text=True, encoding="utf-8", errors="replace", check=False,
    )
    if completed.returncode != 0:
        raise SeriesError((completed.stderr or completed.stdout or "PowerShell 查询失败").strip())
    return completed.stdout.strip()


def probe_queue(printer: str) -> dict[str, Any]:
    """Return authoritative queue state; failure is never treated as empty."""
    escaped = printer.replace("'", "''")
    script = (
        "$ErrorActionPreference='Stop'; "
        f"$p=Get-Printer -Name '{escaped}'; "
        f"$jobs=@(Get-PrintJob -PrinterName '{escaped}' -ErrorAction SilentlyContinue | "
        "ForEach-Object {[pscustomobject]@{Id=$_.ID;Document=$_.DocumentName;Status=[string]$_.JobStatus}}); "
        "[pscustomobject]@{printer=$p.Name;status=[string]$p.PrinterStatus;jobs=$jobs} | ConvertTo-Json -Depth 5 -Compress"
    )
    try:
        value = json.loads(_powershell(script) or "{}")
    except (json.JSONDecodeError, SeriesError) as exc:
        if isinstance(exc, SeriesError):
            raise
        raise SeriesError("打印队列返回的 JSON 无法解析") from exc
    jobs = value.get("jobs", [])
    if isinstance(jobs, dict):
        jobs = [jobs]
    value["jobs"] = jobs or []
    if not value.get("printer"):
        raise SeriesError("打印机查询未返回打印机名称")
    return value


def submit(helper: Any, printer: str, manifest: dict[str, Any], staging: Path, expected: list[dict[str, Any]]) -> dict[str, Any]:
    """Submit exactly one combined manifest through the existing helper."""
    result = helper.execute_print(manifest, printer, staging)
    if not isinstance(result, dict):
        raise SeriesError("打印助手没有返回结构化结果")
    return result


def _job_names(receipt: dict[str, Any]) -> tuple[set[str], set[str], set[str]]:
    rows = receipt.get("results")
    if not isinstance(rows, list):
        return set(), set(), set()
    submitted = {str(row.get("document")) for row in rows if row.get("submitted") and row.get("document")}
    observed = {str(row.get("document")) for row in rows if row.get("queue_observed") and row.get("document")}
    failed = {str(row.get("document")) for row in rows if row.get("error") and row.get("document")}
    return submitted, observed, failed


def verify_queue(printer: str, expected: list[dict[str, Any]], receipt: dict[str, Any], wait_seconds: int) -> dict[str, Any]:
    """Verify submission and queue drain without inferring physical paper output."""
    names = {row["document"] for row in expected}
    submitted_names, observed_names, failed_names = _job_names(receipt)
    expected_count = len(expected)
    submitted_count = receipt.get("submitted_jobs")
    base = {
        "printer": printer,
        "physical_output_verified": False,
        "receipt": receipt,
        "counts": {
            "expected_jobs": expected_count,
            "submitted_jobs": submitted_count if isinstance(submitted_count, int) else None,
            "queue_observed_jobs": len(observed_names & names),
            "queue_drained_jobs": 0,
        },
    }
    if (not receipt.get("success") or receipt.get("fatal_error") or failed_names or
            submitted_count != expected_count or submitted_names != names or observed_names != names):
        base.update(state="unconfirmed", reason="提交回执不完整或存在失败任务")
        return base
    deadline = time.monotonic() + max(0, int(wait_seconds))
    last_queue: dict[str, Any] | None = None
    while True:
        try:
            last_queue = probe_queue(printer)
        except SeriesError as exc:
            base.update(state="unconfirmed", reason=f"无法核对打印队列: {exc}")
            return base
        active = {str(job.get("Document")) for job in last_queue.get("jobs", []) if str(job.get("Document")) in names}
        errors = [job for job in last_queue.get("jobs", []) if str(job.get("Document")) in names and
                  any(word in str(job.get("Status", "")) for word in ("Error", "Offline", "Blocked", "Paper"))]
        if errors:
            base.update(state="failed", reason="打印队列报告错误状态", queue=last_queue)
            return base
        if not active:
            base.update(state="queue_drained", queue=last_queue)
            base["counts"]["queue_drained_jobs"] = expected_count
            return base
        if time.monotonic() >= deadline:
            base.update(state="unconfirmed", reason="等待超时，相关任务仍在队列", queue=last_queue)
            return base
        time.sleep(2)


def execute_batch(plan: dict[str, Any], helper: Any, ledger: Ledger,
                  allow_reprint: bool = False, wait_seconds: int = 120) -> dict[str, Any]:
    """Claim, render, submit and verify one batch; never auto-resubmit unknown results."""
    claim = ledger.claim(plan, allow_reprint=allow_reprint)
    run_id = claim["run_id"]
    run_dir = ledger.runs / run_id
    staging = run_dir / "staging"
    try:
        before = probe_queue(plan["printer"])
        if str(before.get("status", "")).casefold() in {"offline", "error", "blocked"}:
            raise SeriesError(f"打印机不可用: {before.get('status')}")
        ledger.update(run_id, state="submitting", queue_before=before)
        manifest, expected = prepare_batch(plan, staging, helper, run_id)
        ledger.update(run_id, manifest_summary={"expected_jobs": manifest["expected_jobs"],
                                                "folders": len(plan["folders"])})
        receipt = submit(helper, plan["printer"], manifest, staging, expected)
        verification = verify_queue(plan["printer"], expected, receipt, wait_seconds)
        result = {
            "run_id": run_id,
            "plan_id": plan["plan_id"],
            "state": verification["state"],
            "printer": plan["printer"],
            "counts": verification["counts"],
            "physical_output_verified": False,
            "reason": verification.get("reason"),
        }
        ledger.update(run_id, state=result["state"], receipt=receipt,
                      verification=verification, result=result)
        ledger.write_summary(run_id, result)
        return result
    except Exception as exc:
        if not str(exc):
            exc = SeriesError(type(exc).__name__)
        result = {
            "run_id": run_id,
            "plan_id": plan["plan_id"],
            "state": "unconfirmed",
            "printer": plan["printer"],
            "counts": {"expected_jobs": plan["totals"]["expected_jobs"],
                        "submitted_jobs": None, "queue_observed_jobs": 0, "queue_drained_jobs": 0},
            "physical_output_verified": False,
            "reason": str(exc),
        }
        ledger.update(run_id, state="unconfirmed", result=result, error=str(exc))
        ledger.write_summary(run_id, result)
        return result
    finally:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)


def _write_output(path: Path | None, value: dict[str, Any]) -> None:
    if path:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Preflight or batch-print several A5 ticket folders safely.")
    parser.add_argument("folders", nargs="+", type=Path, help="Top-level folders containing PDFs")
    parser.add_argument("--printer", default=DEFAULT_PRINTER)
    parser.add_argument("--execute", action="store_true", help="Submit jobs; omit for read-only preflight")
    parser.add_argument("--allow-reprint", action="store_true", help="Explicitly allow a previously recorded batch to print again")
    parser.add_argument("--state", type=Path, default=Path.home() / ".codex" / "ticket-folder-series-print")
    parser.add_argument("--output", type=Path, help="Write the result JSON to this path")
    parser.add_argument("--wait-seconds", type=int, default=120)
    parser.add_argument("--helper", type=Path, help="Override path to batch_print_a5.py")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        helper = load_helper(args.helper)
        plan = make_plan(args.folders, args.printer, helper)
        if not args.execute:
            result = {"mode": "preflight", "plan": plan}
        else:
            result = {"mode": "execute", "result": execute_batch(
                plan, helper, Ledger(args.state), args.allow_reprint, args.wait_seconds)}
        _write_output(args.output, result)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result.get("mode") == "preflight" or result["result"]["state"] == "queue_drained" else 1
    except SeriesError as exc:
        error = {"mode": "error", "error": str(exc)}
        _write_output(args.output, error)
        print(json.dumps(error, ensure_ascii=False, indent=2), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
