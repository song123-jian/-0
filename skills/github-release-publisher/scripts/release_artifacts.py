#!/usr/bin/env python3
"""Create release checksums and anonymously verify complete download streams."""

import argparse
import hashlib
import json
import math
import os
import re
import sys
from http.client import HTTPException
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

CHUNK_SIZE = 1024 * 1024
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


class CheckError(ValueError):
    """An expected input or verification failure."""


def asset_name(value):
    if (
        not isinstance(value, str)
        or not value
        or value in {".", ".."}
        or any(ord(char) < 32 or ord(char) == 127 for char in value)
        or any(char in value for char in '/\\:*?"<>|')
        or value != value.strip()
        or value.endswith(".")
    ):
        raise CheckError("Asset name must be a portable filename without a path.")
    return value


def checked_url(value, allow_local_http=False, directory=False):
    if not isinstance(value, str) or any(ord(c) < 33 for c in value):
        raise CheckError("Download URL is invalid.")
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError as exc:
        raise CheckError("Download URL is invalid.") from exc
    local_http = (
        allow_local_http
        and parts.scheme == "http"
        and parts.hostname in LOCAL_HOSTS
    )
    if (
        (parts.scheme != "https" and not local_http)
        or not parts.hostname
        or parts.username is not None
        or parts.password is not None
        or parts.fragment
        or (directory and parts.query)
        or port == 0
    ):
        raise CheckError("Use HTTPS without URL credentials or fragments.")
    return value


def asset_url(base, name, allow_local_http):
    checked_url(base, allow_local_http, directory=True)
    return base.rstrip("/") + "/" + quote(name, safe="")


def write_json_new(path, value):
    with path.open("x", encoding="utf-8", newline="\n") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
        handle.write("\n")


def hash_file(path):
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as handle:
        # fstat checks the opened file even when its path is replaced mid-read.
        before = os.fstat(handle.fileno())
        while chunk := handle.read(CHUNK_SIZE):
            size += len(chunk)
            digest.update(chunk)
        after = os.fstat(handle.fileno())
    current = path.stat()
    def identity(stat):
        return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns

    if identity(before) != identity(after) or identity(after) != identity(current):
        raise CheckError("An artifact changed while calculating its checksum.")
    if size == 0 or size != after.st_size:
        raise CheckError("Artifacts must be nonempty, stable regular files.")
    return size, digest.hexdigest()


def create(args):
    if not args.release.strip():
        raise CheckError("Release label must not be empty.")
    if args.output_dir.exists():
        raise CheckError("Output directory already exists; nothing was overwritten.")
    artifacts = []
    names = set()
    for specification in args.artifact:
        name, separator, local_path = specification.partition("=")
        name = asset_name(name)
        if not separator or not local_path:
            raise CheckError("Use --artifact NAME=LOCAL_PATH.")
        if name.casefold() in names:
            raise CheckError("Duplicate asset name, including case variants.")
        names.add(name.casefold())
        path = Path(local_path)
        if not path.is_file():
            raise CheckError("An artifact path is not a regular file.")
        size, digest = hash_file(path)
        item = {"name": name, "size": size, "sha256": digest}
        if args.base_url:
            item["url"] = asset_url(args.base_url, name, args.allow_local_http)
        artifacts.append(item)
    artifacts.sort(key=lambda item: item["name"])
    manifest = {"schema_version": 1, "release": args.release, "artifacts": artifacts}
    args.output_dir.mkdir(parents=True, exist_ok=False)
    write_json_new(args.output_dir / "release-manifest.json", manifest)
    with (args.output_dir / "SHA256SUMS.txt").open(
        "x", encoding="utf-8", newline="\n"
    ) as handle:
        for item in artifacts:
            handle.write(f"{item['sha256']}  {item['name']}\n")
    print(f"Created manifest and checksums for {len(artifacts)} artifact(s).")
    return 0


def read_manifest(path):
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if (
        not isinstance(manifest, dict)
        or type(manifest.get("schema_version")) is not int
        or manifest["schema_version"] != 1
        or not isinstance(manifest.get("release"), str)
        or not manifest["release"].strip()
        or not isinstance(manifest.get("artifacts"), list)
        or not manifest["artifacts"]
    ):
        raise CheckError("Invalid release manifest header.")
    names = set()
    for item in manifest["artifacts"]:
        if not isinstance(item, dict):
            raise CheckError("Invalid artifact entry.")
        name = asset_name(item.get("name"))
        if name.casefold() in names:
            raise CheckError("Duplicate asset name, including case variants.")
        names.add(name.casefold())
        if type(item.get("size")) is not int or item["size"] <= 0:
            raise CheckError("Artifact size must be a positive integer.")
        if not isinstance(item.get("sha256"), str) or not re.fullmatch(
            r"[0-9a-f]{64}", item["sha256"]
        ):
            raise CheckError("Artifact SHA-256 must be 64 lowercase hex digits.")
    return manifest


class CheckedRedirect(HTTPRedirectHandler):
    def __init__(self, allow_local_http):
        self.allow_local_http = allow_local_http

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        checked_url(newurl, self.allow_local_http)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download_check(item, url, timeout, allow_local_http):
    result = {"name": item["name"], "expected_size": item["size"],
              "expected_sha256": item["sha256"], "ok": False}
    digest = hashlib.sha256()
    size = 0
    try:
        checked_url(url, allow_local_http)
        request = Request(url, headers={"Accept-Encoding": "identity",
                                       "User-Agent": "ReleaseArtifactVerifier/1"})
        opener = build_opener(CheckedRedirect(allow_local_http))
        with opener.open(request, timeout=timeout) as response:
            result["http_status"] = response.status
            if response.status != 200 or response.headers.get("Content-Range"):
                raise CheckError("Expected a complete HTTP 200 response.")
            if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                raise CheckError("Unexpected encoded response.")
            while chunk := response.read(CHUNK_SIZE):
                size += len(chunk)
                digest.update(chunk)
                if size > item["size"]:
                    raise CheckError("Download exceeded the expected file size.")
        result["actual_size"] = size
        result["actual_sha256"] = digest.hexdigest()
        if size != item["size"] or digest.hexdigest() != item["sha256"]:
            raise CheckError("Downloaded bytes do not match the manifest.")
        result["ok"] = True
    except HTTPError as exc:
        result["http_status"] = exc.code
        result["error"] = f"HTTP {exc.code} download failure."
        exc.close()
    except CheckError as exc:
        result["error"] = str(exc)
    except (URLError, HTTPException, OSError, ValueError) as exc:
        # Never expose redirect URLs, temporary signatures or proxy credentials.
        result["error"] = f"Download failed ({type(exc).__name__})."
    result.setdefault("actual_size", size)
    return result


def verify(args):
    if not math.isfinite(args.timeout) or args.timeout <= 0:
        raise CheckError("Timeout must be finite and positive.")
    if args.report.exists():
        raise CheckError("Report already exists; nothing was overwritten.")
    manifest = read_manifest(args.manifest)
    urls = []
    for item in manifest["artifacts"]:
        url = asset_url(args.base_url, item["name"], args.allow_local_http) if (
            args.base_url
        ) else item.get("url")
        urls.append(checked_url(url, args.allow_local_http))
    report = {"schema_version": 1, "release": manifest["release"],
              "artifacts": [], "ok": False}
    # Reserve the report before networking; concurrent runs cannot replace it.
    with args.report.open("x", encoding="utf-8", newline="\n") as handle:
        for item, url in zip(manifest["artifacts"], urls):
            result = download_check(item, url, args.timeout, args.allow_local_http)
            report["artifacts"].append(result)
            report["ok"] = all(row["ok"] for row in report["artifacts"])
            if len(report["artifacts"]) != len(manifest["artifacts"]):
                report["ok"] = False
            handle.seek(0)
            json.dump(report, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.truncate()
            handle.flush()
            print(f"{'OK' if result['ok'] else 'FAIL'}: {item['name']}")
    return 0 if report["ok"] else 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    make = commands.add_parser("create", help="Create a manifest and SHA256SUMS.")
    make.add_argument("--release", required=True)
    make.add_argument("--output-dir", required=True, type=Path)
    make.add_argument("--artifact", required=True, action="append")
    check = commands.add_parser("verify", help="Verify complete anonymous GETs.")
    check.add_argument("--manifest", required=True, type=Path)
    check.add_argument("--report", required=True, type=Path)
    check.add_argument("--timeout", type=float, default=30)
    for command in (make, check):
        command.add_argument("--base-url")
        command.add_argument("--allow-local-http", action="store_true")
    args = parser.parse_args()
    try:
        return create(args) if args.command == "create" else verify(args)
    except (CheckError, OSError, ValueError) as exc:
        if isinstance(exc, CheckError):
            print(f"ERROR: {exc}", file=sys.stderr)
        else:
            print(f"ERROR: Operation failed ({type(exc).__name__}).", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
