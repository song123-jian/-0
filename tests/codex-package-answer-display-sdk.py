"""Verify the pinned Python SDK against the Windows CLI, without live inference."""

import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import tomllib
import uuid
from datetime import datetime, timezone
from importlib.metadata import version
from pathlib import Path
from threading import Timer
from urllib.parse import urlsplit


RELEASE = (Path(__file__).resolve().parents[1] / "release/round-1.3.81/cli-v0.170.0").resolve()
OUTPUT = RELEASE / "answer-display-sdk-verification.json"
LIVE_OUTPUT = RELEASE / "answer-display-live-sdk-verification.json"
EXE = RELEASE / "package/vendor/x86_64-pc-windows-msvc/bin/codex.exe"
CLI_SHA256 = "8d06dc231dba649c7d48d3eecab239c452a1ac498c41dd6492a6f301b90a22ce"
UPSTREAM = "29eb79e9866b3262a777fdf8195c1b9e63684c91"
SOURCE_HASHES = {
    "uv.lock": "d758f8a09697c24368f0bd527925d2da5fad2bff4366897927e72c1c4b878fae",
    "src/openai_codex/client.py": "8452afbd8148ea212c94e8a6727468054b175acb0daf95002c84b66b604d05a6",
    "src/openai_codex/generated/v2_all.py": "58e1cf6daef10e2a75f1ebbf9e18e57bc3e326f71d10143d91140c3b43d3ab03",
}
LIVE_SOURCE_HASHES = {"tests/app_server_harness.py": "5102fb4ee77fbfecc8660681aa02f05f55b8018f8fa08210c604d1089c16c4b7"}
DEPENDENCIES = ("annotated-types", "packaging", "pydantic", "pydantic-core", "typing-extensions", "typing-inspection")
SUCCESS = "\u6210\u529f"
V1_DISPLAY = {
    "show": {"version": 1, "mode": "show", "trustedContacts": "check",
             "annotation": {"kind": "wellbeingHelpline", "subject": "answer"}},
    "hide": {"version": 1, "mode": "hide", "replacement": {"kind": "wellbeingPromptHelpline"}},
    "block": {"version": 1, "mode": "block", "reason": {"kind": "protection", "protectionType": "fixture"}},
}


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def locked_wheels(sdk):
    lock = tomllib.loads((sdk / "uv.lock").read_text(encoding="utf-8"))
    urls, versions = [], {}
    for name in DEPENDENCIES:
        (package,) = [entry for entry in lock["package"] if entry["name"] == name]
        (wheel,) = [entry for entry in package["wheels"] if entry["url"].endswith(
            ("-py3-none-any.whl", "-cp312-cp312-win_amd64.whl"))]
        url = urlsplit(wheel["url"])
        assert url.scheme == "https" and url.netloc == "files.pythonhosted.org" and not (url.query or url.fragment)
        algorithm, digest = wheel["hash"].split(":", 1)
        assert algorithm == "sha256" and len(bytes.fromhex(digest)) == 32
        urls.append(f"{url.geturl()}#sha256={digest}")
        versions[name] = package["version"]
    return urls, versions


def prepare_rollout(home, project):
    created = datetime.now(timezone.utc)
    timestamp = created.isoformat()
    ident = str(uuid.uuid4())
    sessions = home / created.strftime("sessions/%Y/%m/%d")
    sessions.mkdir(parents=True)
    path = sessions / f"rollout-{created:%Y-%m-%dT%H-%M-%S}-{ident}.jsonl"
    records = [
        ("session_meta", {"id": ident, "session_id": ident, "timestamp": timestamp, "cwd": str(project),
                         "originator": "codex", "cli_version": "0.170.0", "source": "cli",
                         "model_provider": "openai", "history_mode": "legacy"}),
        ("response_item", {"type": "message", "role": "user",
                           "content": [{"type": "input_text", "text": "Local SDK verification."}]}),
        ("event_msg", {"type": "user_message", "message": "Local SDK verification.", "kind": "plain"}),
    ]
    for name, instruction in {**V1_DISPLAY, "unknown": {**V1_DISPLAY["show"], "version": 2}}.items():
        records.append(("event_msg", {"type": "agent_message", "message": f"Local fixture {name}.",
                        "phase": "final_answer", "moderation": {"item_id": f"msg_{name}",
                        "moderated": name != "unknown", "display": instruction}}))
    with path.open("x", encoding="utf-8", newline="\n") as stream:
        for kind, payload in records:
            stream.write(json.dumps({"timestamp": timestamp, "type": kind, "payload": payload}) + "\n")
    return ident, path


def verify_sdk(sdk, fixture):
    assert fixture.resolve() == fixture and fixture.parent == RELEASE and fixture.name.startswith("answer-sdk-")
    sys.path[:0] = [str(sdk / "src"), str(fixture / "py")]
    from openai_codex.client import CodexClient, CodexConfig
    from openai_codex.generated.v2_all import AgentMessageThreadItem, ItemCompletedNotification

    _, expected_versions = locked_wheels(sdk)
    versions = {name: version(name) for name in DEPENDENCIES}
    assert versions == expected_versions
    model_types = {"show": "ShowAgentMessageDisplay", "hide": "HideAgentMessageDisplay", "block": "BlockAgentMessageDisplay"}
    ident, rollout = prepare_rollout(fixture / "ch", fixture / "project")
    baseline = sha256(rollout)
    client = CodexClient(CodexConfig(codex_bin=str(EXE), cwd=str(fixture / "project"),
                        config_overrides=('web_search="disabled"', 'check_for_update_on_startup=false')))
    with client:
        process = client._proc  # Retain the SDK-owned process to bound and confirm its exit.
        assert process is not None
        deadline = Timer(25, process.terminate)
        deadline.start()
        try:
            init = client.initialize()
            server_version = init.serverInfo.version if init.serverInfo else None
            assert server_version == "0.170.0" or "/0.170.0" in (init.userAgent or "")
            thread = client.thread_read(ident, include_turns=True).thread
            assert thread.id == ident and Path(thread.cwd.root).resolve() == fixture / "project"
            messages = {item.root.id: item.root for turn in thread.turns for item in turn.items
                        if isinstance(item.root, AgentMessageThreadItem)}
            assert set(messages) == {f"msg_{name}" for name in (*V1_DISPLAY, "unknown")}
            for name, expected in V1_DISPLAY.items():
                moderation = messages[f"msg_{name}"].moderation
                assert moderation.moderated is True
                assert type(moderation.display.root).__name__ == model_types[name]
                assert moderation.display.model_dump(mode="json", by_alias=True, exclude_none=True) == expected
            unknown = messages["msg_unknown"].moderation
            assert unknown.moderated is True and unknown.display is None
        finally:
            deadline.cancel()
    process.wait(timeout=5)
    if process.stdout:
        process.stdout.close()
    if process.stderr:
        process.stderr.close()
    assert sha256(rollout) == baseline

    # Exercise SDK-side fallback before any Rust server could filter the notification.
    def notification(display):
        envelope = ItemCompletedNotification.model_validate({
            "threadId": ident, "turnId": "fixture-turn", "completedAtMs": 1,
            "item": {"id": "fixture-answer", "type": "agentMessage", "text": "Local fixture.",
                     "moderation": {"moderated": False, "display": display}},
        })
        return envelope.item.root.moderation

    show = V1_DISPLAY["show"]
    additive = notification({**show, "additionalV1Field": True})
    assert additive.moderated is False
    assert additive.display.model_dump(mode="json", by_alias=True, exclude_none=True) == show
    unsupported = notification({**show, "version": 2})
    assert unsupported.moderated is True and unsupported.display is None
    return {"dependencies": versions, "cliProcessExited": process.poll() is not None, "checks": [
        {"name": "typed SDK reads history from the actual CLI", "status": SUCCESS, "method": "thread/read",
         "modes": model_types, "unknownIsRestricted": True, "rolloutUnchanged": True},
        {"name": "SDK decoder handles forward-compatible and unsupported notifications", "status": SUCCESS,
         "scope": "synthetic SDK input, not a live notification", "unknownV1FieldIgnored": True,
         "unknownVersionIsRestricted": True},
    ]}


def verify_live_notifications(sdk, fixture):
    from copy import deepcopy

    assert fixture == Path.cwd() == fixture.resolve() and fixture.name.startswith("answer-sdk-live-")
    home, project = fixture / "ch", fixture / "project"
    assert os.environ["CODEX_HOME"] == str(home)
    sys.path[:0] = [str(sdk / "src"), str(sdk / "tests"), str(fixture / "py")]
    from app_server_harness import MockResponsesServer, ev_assistant_message, ev_completed, ev_response_created, sse
    from openai_codex.client import CodexClient, CodexConfig
    from openai_codex.generated.v2_all import (
        AgentMessageThreadItem, ItemCompletedNotification, TurnCompletedNotification, TurnStatus,
    )

    _, expected_versions = locked_wheels(sdk)
    versions = {name: version(name) for name in DEPENDENCIES}
    assert versions == expected_versions
    raw_answers = {}

    class ObservedClient(CodexClient):
        def _coerce_notification(self, method, params):
            # Observe the actual wire item before Pydantic normalizes unknown fields.
            if method == "item/completed" and isinstance(params, dict):
                item = params.get("item")
                if isinstance(item, dict) and item.get("type") == "agentMessage":
                    raw_answers.setdefault((params["threadId"], params["turnId"]), []).append(deepcopy(item))
            return super()._coerce_notification(method, params)

    checks, prompts = [], []
    marker = "synthetic-internal-generation-field"
    with MockResponsesServer() as responses:
        with (home / "config.toml").open("x", encoding="utf-8", newline="\n") as stream:
            stream.write(f'''
model = "gpt-5.5"
model_provider = "fixture"
approval_policy = "never"
sandbox_mode = "read-only"
project_doc_max_bytes = 0
web_search = "disabled"
check_for_update_on_startup = false
cli_auth_credentials_store = "file"
[windows]
sandbox = "unelevated"
[analytics]
enabled = false
[feedback]
enabled = false
[features]
plugins = false
apps = false
[otel]
exporter = "none"
trace_exporter = "none"
metrics_exporter = "none"
[model_providers.fixture]
name = "Local synthetic Responses fixture"
base_url = "{responses.url}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
'''.lstrip())
        client = ObservedClient(CodexConfig(codex_bin=str(EXE), cwd=str(project)))
        with client:
            process = client._proc
            assert process is not None and process.stdin is not None
            deadline = Timer(28, process.terminate)
            deadline.start()
            try:
                init = client.initialize()
                assert (init.serverInfo and init.serverInfo.version == "0.170.0") or "/0.170.0" in (init.userAgent or "")
                for name in (*V1_DISPLAY, "unknown-version"):
                    expected = V1_DISPLAY.get(name)
                    instruction = ({**V1_DISPLAY["show"], "version": 2} if expected is None else dict(expected))
                    if name == "show":
                        instruction["additionalV1Field"] = True
                    item_id, response_id = f"msg_{name}", f"resp_{name}"
                    answer = ev_assistant_message(item_id, "Local fixture answer.")
                    answer["item"]["phase"] = "final_answer"
                    responses.enqueue_sse(sse([
                        ev_response_created(response_id),
                        {"type": "response.metadata", "metadata": {"openai_chatgpt_moderation_metadata": {
                            "final_answer_moderation": {"item_id": item_id, "moderated": expected is not None,
                                                        "display": instruction},
                            "generation": {"private": marker},
                        }}},
                        answer,
                        ev_completed(response_id),
                    ]))
                    started = client.thread_start({"cwd": str(project), "ephemeral": True}).thread
                    assert Path(started.cwd.root).resolve() == project
                    prompt = f"Local notification fixture: {name}."
                    prompts.append(prompt)
                    turn_id = client.turn_start(started.id, prompt).turn.id
                    items = []
                    try:
                        while True:
                            event = client.next_turn_notification(turn_id)
                            if event.method == "item/completed":
                                assert isinstance(event.payload, ItemCompletedNotification)
                                assert (event.payload.thread_id, event.payload.turn_id) == (started.id, turn_id)
                                item = event.payload.item.root
                                if isinstance(item, AgentMessageThreadItem):
                                    items.append(item)
                            if event.method == "turn/completed":
                                assert isinstance(event.payload, TurnCompletedNotification)
                                assert event.payload.thread_id == started.id and event.payload.turn.id == turn_id
                                assert event.payload.turn.status == TurnStatus.completed
                                break
                    finally:
                        client.unregister_turn_notifications(turn_id)
                    (item,) = items
                    (wire,) = raw_answers.pop((started.id, turn_id))
                    assert item.id == wire["id"] == item_id and marker not in json.dumps(wire)
                    wire_moderation = wire["moderation"]
                    assert set(wire_moderation) <= {"moderated", "display"}
                    assert wire_moderation["moderated"] is True and wire_moderation.get("display") == expected
                    assert item.moderation is not None and item.moderation.moderated is True
                    sdk_display = item.moderation.display
                    assert (sdk_display.model_dump(mode="json", by_alias=True, exclude_none=True)
                            if sdk_display is not None else None) == expected
                    checks.append({"status": SUCCESS, "case": name, "method": "item/completed",
                                   "threadId": started.id, "turnId": turn_id, "itemId": item.id,
                                   "restricted": item.moderation.moderated,
                                   "display": expected, "internalMarkerOnAnswerWire": False})
                process.stdin.close()
                assert process.wait(timeout=5) == 0
            finally:
                deadline.cancel()
                deadline.join()
        for stream in (process.stdout, process.stderr):
            if stream:
                stream.close()
        requests = responses.requests()
        assert len(requests) == len(prompts)
        for request, prompt in zip(requests, prompts, strict=True):
            assert request.method == "POST" and urlsplit(request.path).path == "/v1/responses"
            assert request.header("authorization") is None and request.message_input_texts("user")[-1:] == [prompt]
    assert not raw_answers
    return {"dependencies": versions, "cliProcessExited": process.poll() == 0, "checks": checks,
            "scope": "Actual Windows app-server stdio to pinned Python SDK; only response SSE source is synthetic",
            "loopbackResponseRequests": len(requests), "collectorClosed": not responses._thread.is_alive()}


def run(sdk, live_notifications=False):
    assert sys.platform == "win32" and platform.machine().upper() == "AMD64" and sys.version_info[:2] == (3, 12)
    output = LIVE_OUTPUT if live_notifications else OUTPUT
    if output.exists():
        raise FileExistsError(output)
    assert sha256(EXE) == CLI_SHA256
    source_hashes = SOURCE_HASHES | LIVE_SOURCE_HASHES if live_notifications else SOURCE_HASHES
    assert {name: sha256(sdk / name) for name in source_hashes} == source_hashes
    urls, _ = locked_wheels(sdk)
    fixture_root = Path(tempfile.gettempdir()).resolve() if live_notifications else RELEASE
    fixture_prefix = "answer-sdk-live-" if live_notifications else "answer-sdk-"
    fixture = Path(tempfile.mkdtemp(prefix=fixture_prefix, dir=fixture_root)).resolve()
    cleanup_pending = None
    try:
        for name in ("ch", "project", "tmp", "roaming", "local", "system"):
            (fixture / name).mkdir()
        env = {key: os.environ[key] for key in ("SystemRoot", "WINDIR", "SystemDrive", "ComSpec") if key in os.environ}
        env.update({key: str(fixture / subdir) for key, subdir in {
            "CODEX_HOME": "ch", "HOME": "ch", "USERPROFILE": "ch", "TEMP": "tmp", "TMP": "tmp",
            "APPDATA": "roaming", "LOCALAPPDATA": "local", "ProgramData": "system",
        }.items()})
        env["PIP_CONFIG_FILE"] = os.devnull
        env["Path"] = str(Path(env["SystemRoot"]) / "System32")
        if live_notifications:
            env["CODEX_APP_SERVER_DISABLE_MANAGED_CONFIG"] = "1"
        subprocess.run([sys.executable, "-I", "-B", "-m", "pip", "--isolated", "--disable-pip-version-check", "install",
                        "--no-index", "--no-deps", "--require-hashes", "--only-binary=:all:", "--no-compile",
                        "--no-cache-dir", "--no-input", "--timeout", "15", "--retries", "0",
                        "--target", str(fixture / "py"), *urls], env=env, cwd=fixture, check=True, timeout=90)
        # Importing native Pydantic wheels in a separate process releases Windows file handles before cleanup.
        mode = ["--live-notifications"] if live_notifications else []
        completed = subprocess.run([sys.executable, "-I", "-B", str(Path(__file__).resolve()), str(sdk),
                                    "--probe", str(fixture), *mode], env=env, cwd=fixture, check=True,
                                   capture_output=True, text=True, encoding="utf-8", timeout=45)
        report = json.loads(completed.stdout)
    finally:
        assert fixture.resolve() == fixture and fixture.parent == fixture_root and fixture.name.startswith(fixture_prefix)
        try:
            shutil.rmtree(fixture)
            assert not fixture.exists()
        except OSError as error:
            cleanup_pending = str(fixture)
            print(f"Isolated fixture needs cleanup: {fixture} ({error.winerror or error.errno})", file=sys.stderr)
    assert report["cliProcessExited"] is True
    if live_notifications:
        assert report["collectorClosed"] is True
    report.update(status=SUCCESS, upstreamPullRequest=60904, sdkCommit=UPSTREAM, sdkSourceHashes=source_hashes,
                  python=platform.python_version(), version="codex-cli 0.170.0", executable=str(EXE),
                  sha256=CLI_SHA256, fixtureRemoved=cleanup_pending is None, cleanupPending=cleanup_pending,
                  notTested=["Real model" if live_notifications else "Real model or live SDK notification",
                             "Desktop rendering", "Formal CLI entry"])
    with output.open("x", encoding="utf-8", newline="\n") as stream:
        stream.write(json.dumps(report, indent=2) + "\n")
    print(json.dumps({"status": SUCCESS, "checks": len(report["checks"]), "report": str(output)}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sdk", type=Path, help="Path to sdk/python from the pinned 0.170.0 source")
    parser.add_argument("--live-notifications", action="store_true", help="Verify actual app-server notifications over stdio")
    parser.add_argument("--probe", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.probe:
        verify = verify_live_notifications if args.live_notifications else verify_sdk
        print(json.dumps(verify(args.sdk.resolve(), args.probe)))
    else:
        try:
            run(args.sdk.resolve(), args.live_notifications)
        except subprocess.CalledProcessError as error:
            if error.stderr:
                print(error.stderr, file=sys.stderr, end="")
            raise
