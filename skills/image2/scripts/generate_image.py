#!/usr/bin/env python3
"""Generate image assets through a configured image2 endpoint; preserve each returned image."""
import argparse
import base64
import binascii
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

DEFAULT_BASE_URL = "https://datasea.fun/v1"
DEFAULT_MODEL = "gpt-image-2"


def load_dotenv(path):
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def validate_url(url, *, credentials=False):
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("Expected an HTTP(S) URL without embedded credentials.")
    if credentials and parsed.scheme != "https" and parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("API credentials require HTTPS; HTTP is allowed only for local test endpoints.")
    return url


class NoApiRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise RuntimeError("API redirect refused; confirm the configured endpoint before retrying.")


def request_json(url, api_key, payload, timeout):
    validate_url(url, credentials=True)
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }, method="POST")
    try:
        with urllib.request.build_opener(NoApiRedirect()).open(req, timeout=timeout) as response:
            text = response.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        # Response bodies can contain credentials, signed URLs or private prompts.
        raise RuntimeError(f"API returned HTTP {exc.code}; no automatic request retry was made.") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError("API request failed; check connection and request status before retrying.") from exc
    try:
        response = json.loads(text)
    except (json.JSONDecodeError, UnicodeError) as exc:
        raise RuntimeError("API returned invalid JSON; response content was not printed.") from exc
    if not isinstance(response, dict):
        raise RuntimeError("API returned an unsupported top-level response.")
    return response


def find_image_payloads(response):
    """Accept documented image fields, not arbitrary URLs echoed in text or prompts."""
    images = []
    data = response.get("data")
    if isinstance(data, list):
        for item in data:
            if not isinstance(item, dict):
                continue
            for key in ("b64_json", "base64", "image", "content", "url", "image_url"):
                value = item.get(key)
                if not isinstance(value, str) or not value.strip():
                    continue
                value = value.strip()
                kind = "data_uri" if value.startswith("data:image/") else "url" if key in {"url", "image_url"} else "base64"
                images.append((kind, value))
                break
    if images:
        return images
    output = response.get("output")
    if isinstance(output, list):
        for item in output:
            if isinstance(item, dict) and item.get("type") == "image_generation_call":
                value = item.get("result")
                if isinstance(value, str) and value.strip():
                    images.append(("data_uri" if value.startswith("data:image/") else "base64", value.strip()))
    return images


def image_suffix(data):
    # Lightweight format check only; the calling workflow must still decode/view the result.
    if len(data) >= 24 and data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if len(data) >= 4 and data.startswith(b"\xff\xd8") and data.endswith(b"\xff\xd9"):
        return ".jpg"
    if len(data) >= 13 and data[:6] in (b"GIF87a", b"GIF89a"):
        return ".gif"
    if len(data) >= 16 and data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return ".webp"
    raise ValueError("Payload is empty or not a supported PNG, JPEG, GIF or WebP image.")


def save_image(kind, value, out_dir, stem, timeout):
    if kind == "url":
        validate_url(value)
        with urllib.request.urlopen(value, timeout=timeout) as response:
            validate_url(response.geturl())
            image_bytes = response.read()
    else:
        if kind == "data_uri":
            header, value = value.split(",", 1)
            if not re.fullmatch(r"data:image/[A-Za-z0-9.+-]+;base64", header):
                raise ValueError("Unsupported image data URI.")
        try:
            image_bytes = base64.b64decode(re.sub(r"\s+", "", value), validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("Invalid image base64.") from exc
    suffix = image_suffix(image_bytes)
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / f"{stem}{suffix}"
    with path.open("xb") as output:
        output.write(image_bytes)
    return path


def run():
    dotenv_path = Path.home() / ".codex" / ".env"
    load_dotenv(dotenv_path)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prompt", help="Image prompt")
    parser.add_argument("--base-url", default=os.environ.get("IMAGE2_BASE_URL", DEFAULT_BASE_URL))
    parser.add_argument("--model", default=os.environ.get("IMAGE2_MODEL", DEFAULT_MODEL))
    parser.add_argument("--size", default=os.environ.get("IMAGE2_SIZE", "1024x1024"))
    parser.add_argument("--quality", default=os.environ.get("IMAGE2_QUALITY"))
    parser.add_argument("--n", type=int, default=os.environ.get("IMAGE2_N", "1"))
    parser.add_argument("--out-dir", default=os.environ.get("IMAGE2_OUTPUT_DIR", "outputs/image2"))
    parser.add_argument("--timeout", type=int, default=os.environ.get("IMAGE2_TIMEOUT", "180"))
    parser.add_argument("--raw", action="store_true", help="Save diagnostic JSON only; does not verify image completion")
    args = parser.parse_args()
    if args.n < 1 or args.timeout < 1:
        parser.error("--n and --timeout must be positive integers")
    if not args.prompt.strip():
        parser.error("prompt must not be empty")
    api_key = os.environ.get("IMAGE2_API_KEY")
    if not api_key:
        print(f"IMAGE2_API_KEY is not set. Add it to {dotenv_path} or the shell environment.", file=sys.stderr)
        return 2
    endpoint = f"{args.base_url.rstrip('/')}/images/generations"
    payload = {"model": args.model, "prompt": args.prompt, "size": args.size, "n": args.n}
    if args.quality:
        payload["quality"] = args.quality
    response = request_json(endpoint, api_key, payload, args.timeout)
    out_dir = Path(args.out_dir).expanduser().resolve()
    stem = f"image2-{time.strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex}"
    out_dir.mkdir(parents=True, exist_ok=True)
    raw_path = out_dir / f"{stem}.json"
    with raw_path.open("x", encoding="utf-8", newline="\n") as output:
        json.dump(response, output, ensure_ascii=False, indent=2)
        output.write("\n")
    if args.raw:
        print(raw_path)
        return 0
    images = find_image_payloads(response)
    if not images:
        print(f"No completed image payload found. Diagnostic JSON: {raw_path}", file=sys.stderr)
        return 3
    saved = 0
    for index, (kind, value) in enumerate(images, 1):
        try:
            path = save_image(kind, value, out_dir, f"{stem}-{index:02d}", args.timeout)
        except (OSError, ValueError) as exc:
            print(f"Image {index} could not be saved ({type(exc).__name__}). Diagnostic JSON: {raw_path}", file=sys.stderr)
            continue
        print(path)
        saved += 1
    if saved != args.n or saved != len(images):
        print(f"Incomplete result: requested {args.n}, returned {len(images)}, saved {saved}. Diagnostic JSON: {raw_path}", file=sys.stderr)
        return 4
    return 0


def main():
    try:
        return run()
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"Image2 failed: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
