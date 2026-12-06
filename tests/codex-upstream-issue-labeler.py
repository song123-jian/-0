"""Exercise the pinned upstream issue-labeler entry point against a local server."""

import argparse
import contextlib
import hashlib
import io
import json
import os
import tempfile
import threading
import time
import urllib.request
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch


RELEASE = "29eb79e9866b3262a777fdf8195c1b9e63684c91"
SHA256 = "8c5630293f46fde42e6c1df1d55a98457debc479b01726b208fdad9efacfef31"
GIT_BLOB = "da8145aa30bb42e268507207f097f5ce9381fb41"
REMOTE_URL = "https://api.openai.com/v1/responses"
REPORT = Path(__file__).resolve().parents[1] / "release/round-1.3.81/cli-v0.170.0/upstream-issue-labeler-verification.json"
SUCCESS = "\u6210\u529f"
ISSUE = {"title": "Synthetic CLI issue", "body": "PowerShell loses a draft: \u6d4b\u8bd5."}
Request = urllib.request.Request


def response(suggestion):
    def message(phase, text):
        return {"type": "message", "phase": phase, "content": [{"type": "output_text", "text": text}]}

    return {
        "status": "completed",
        "output": [
            message("commentary", "Not a label suggestion"),
            message("final_answer", json.dumps(suggestion)),
            message(None, "Ignore this later unphased message"),
        ],
    }


@contextlib.contextmanager
def local_api(replies):
    pending = deque(replies)
    traffic = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size < 65536 or not pending:
                self.send_error(500, "Unexpected fixture request")
                return
            traffic.append((self.command, self.path, self.headers, json.loads(self.rfile.read(size))))
            status, headers, body = pending.popleft()
            payload = json.dumps(body).encode()
            self.send_response(status)
            for name, value in headers.items():
                self.send_header(name, value)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_GET(self):
            traffic.append((self.command, self.path, self.headers, None))
            self.send_error(404)

        def log_message(self, *_args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05})
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", traffic, pending
        finally:
            server.shutdown()
            thread.join(timeout=2)
            assert not thread.is_alive(), "local HTTP worker must stop"


def execute(entry, event_path, api_key, replies, error=None):
    request_urls, sleeps = [], []
    stdout = io.StringIO()
    environment = {"GITHUB_EVENT_PATH": str(event_path)}
    if api_key is not None:
        environment["OPENAI_API_KEY"] = api_key

    with local_api(replies) as (origin, traffic, pending):
        class LocalRequest(Request):
            def __init__(self, url, *args, **kwargs):
                request_urls.append(url)
                assert url == REMOTE_URL, "only the intended Responses endpoint may be constructed"
                super().__init__(origin + "/v1/responses", *args, **kwargs)

        with (
            patch.dict(os.environ, environment, clear=True),
            patch.object(urllib.request, "Request", LocalRequest),
            patch.object(urllib.request, "getproxies", return_value={}),
            patch.object(time, "sleep", side_effect=sleeps.append),
            contextlib.redirect_stdout(stdout),
        ):
            if error is None:
                exec(entry, {"__name__": "__main__"})
            else:
                try:
                    exec(entry, {"__name__": "__main__"})
                except error[0] as exc:
                    assert str(exc) == error[1], str(exc)
                else:
                    raise AssertionError("expected upstream entry point to reject input")
                assert stdout.getvalue() == "", "rejections must not print a labels output"
        assert not pending, "all expected local replies must be consumed"
    return stdout.getvalue(), request_urls, traffic, sleeps


def check_request(item):
    method, target, headers, body = item
    assert (method, target) == ("POST", "/v1/responses")
    assert headers["Authorization"] == "Bearer local-test-key"
    assert headers["Content-Type"] == "application/json" and headers["Accept"] == "application/json"
    assert json.loads(body["input"]) == ISSUE
    assert (body["tools"], body["tool_choice"], body["store"]) == ([], "none", False)
    fmt = body["text"]["format"]
    assert (fmt["type"], fmt["name"], fmt["strict"]) == ("json_schema", "issue_labels", True)
    schema = fmt["schema"]
    assert schema["type"] == "object" and schema["additionalProperties"] is False
    assert set(schema["required"]) == set(schema["properties"]) == {"issue_type", "product", "areas"}
    assert "bug" in schema["properties"]["issue_type"]["enum"]
    assert {"CLI", None} <= set(schema["properties"]["product"]["enum"])
    assert "windows-os" in schema["properties"]["areas"]["items"]["enum"]


def main():
    if not __debug__:
        raise SystemExit("Run this verifier with Python assertions enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="unmodified issue_labeler.py from the pinned release")
    args = parser.parse_args()
    if REPORT.exists():
        raise FileExistsError(REPORT)
    data = args.source.read_bytes()
    assert hashlib.sha256(data).hexdigest() == SHA256, "wrong upstream script bytes"
    blob_header = f"blob {len(data)}\0".encode()
    assert hashlib.sha1(blob_header + data, usedforsecurity=False).hexdigest() == GIT_BLOB
    entry = compile(data, str(args.source.resolve()), "exec")
    checks = []

    def checked(name, **evidence):
        checks.append({"status": SUCCESS, "name": name, **evidence})

    with tempfile.TemporaryDirectory(prefix="scodex-issue-event-") as directory:
        event_path = Path(directory) / "event.json"
        event_path.write_text(json.dumps({"issue": ISSUE}), encoding="utf-8")
        labels = {"issue_type": "bug", "product": "CLI", "areas": ["windows-os", "TUI", "windows-os"]}
        success = (200, {}, response(labels))
        out, urls, traffic, waits = execute(entry, event_path, "  local-test-key\t\n", [success])
        assert out == "labels=bug,CLI,windows-os,TUI\n" and urls == [REMOTE_URL] and not waits
        assert len(traffic) == 1
        check_request(traffic[0])
        checked("strict Responses request and final-answer label output", requestCount=1, output=out.strip())

        for invalid in (" \t\n", "invalid\r\nkey", "invalid\x7fkey", "invalid\u00e9key"):
            out, urls, traffic, waits = execute(entry, event_path, invalid, [], (SystemExit, "Invalid API key format"))
            assert not (out or urls or traffic or waits)
        checked("four invalid keys rejected before constructing a request", invalidCases=4, requestCount=0)

        optional = (200, {}, response({"issue_type": "enhancement", "product": None, "areas": ["config"]}))
        out, urls, traffic, waits = execute(entry, event_path, "local-test-key", [(429, {"Retry-After": "5"}, {}), (503, {}, {}), optional])
        assert out == "labels=enhancement,config\n" and urls == [REMOTE_URL] and len(traffic) == 3
        assert waits == [5, 2], waits
        for request in traffic:
            check_request(request)
        checked("retries honor Retry-After and exponential fallback", requestCount=3, scheduledWaits=waits, output=out.strip())

        _, urls, traffic, waits = execute(entry, event_path, "local-test-key", [(503, {}, {})] * 3, (SystemExit, "Label request returned HTTP 503"))
        assert urls == [REMOTE_URL] and len(traffic) == 3 and waits == [1, 2]
        checked("retryable failures stop after three requests", requestCount=3, scheduledWaits=waits)

        _, urls, traffic, waits = execute(entry, event_path, "local-test-key", [(302, {"Location": "/must-not-follow"}, {})], (SystemExit, "Label request returned HTTP 302"))
        assert urls == [REMOTE_URL] and len(traffic) == 1 and not waits
        check_request(traffic[0])
        checked("redirect not followed and no labels emitted", requestCount=1)

        unknown = (200, {}, response({"issue_type": "bug", "product": "CLI", "areas": ["outside-catalog"]}))
        _, urls, traffic, waits = execute(entry, event_path, "local-test-key", [unknown], (ValueError, "Expected areas from the issue label catalog"))
        assert urls == [REMOTE_URL] and len(traffic) == 1 and not waits
        checked("unknown labels rejected without writing labels output", requestCount=1)

    assert not Path(directory).exists(), "synthetic issue fixture removed"
    report = {
        "status": SUCCESS,
        "pullRequests": [60897, 60964],
        "sourceReleaseCommit": RELEASE,
        "source": ".github/scripts/issue_labeler.py",
        "sourceSha256": SHA256,
        "sourceGitBlob": GIT_BLOB,
        "scope": "Pinned Python entry point, synthetic issue and key, loopback Responses API, recorded rather than elapsed retry delays",
        "checks": checks,
        "fixtureRemoved": True,
        "notExercised": ["live model", "GitHub Actions runner", "GitHub issue writes", "network timeout and HTTP-date Retry-After"],
    }
    with REPORT.open("x", encoding="utf-8", newline="\n") as file:
        json.dump(report, file, ensure_ascii=False, indent=2)
        file.write("\n")
    print(f"{len(checks)} isolated upstream checks passed: {REPORT}")


if __name__ == "__main__":
    main()
