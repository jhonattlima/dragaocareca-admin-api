#!/usr/bin/env python3
"""Private, single-lane HTTP boundary for the optional WhisperX aligner."""

from __future__ import annotations

import json
import os
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

MAX_REQUEST_BYTES = 32_768
MAX_OUTPUT_BYTES = 1_000_000
ALIGNMENT_TIMEOUT_SECONDS = 300
PORT = int(os.environ.get("TRAILER_CAPTION_ALIGNER_PORT", "8090"))
SCRIPT = Path(__file__).with_name("whisperx_align.py").resolve()
ROOTS = tuple(
    Path(value).resolve()
    for value in os.environ.get(
        "TRAILER_CAPTION_ALIGNER_ROOTS", "/app/data/media:/app/data/generated"
    ).split(":")
    if value
)
LANE = threading.BoundedSemaphore(1)


def within(candidate: Path, roots: tuple[Path, ...]) -> bool:
    for root in roots:
        try:
            candidate.relative_to(root)
            return True
        except ValueError:
            continue
    return False


def safe_file(value: object, *, roots: tuple[Path, ...]) -> Path:
    if not isinstance(value, str) or not value.startswith("/") or "\x00" in value:
        raise ValueError("invalid_path")
    source = Path(value)
    if source.is_symlink():
        raise ValueError("invalid_file")
    candidate = source.resolve(strict=True)
    if not candidate.is_file():
        raise ValueError("invalid_file")
    if not within(candidate, roots):
        raise ValueError("path_outside_roots")
    return candidate


class Handler(BaseHTTPRequestHandler):
    server_version = "dc-caption-aligner/1"

    def log_message(self, _format: str, *_args: object) -> None:
        # Never log private media paths or transcript-bearing provider diagnostics.
        return

    def send_json(self, status: int, value: dict[str, object]) -> None:
        payload = json.dumps(value, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self) -> None:  # noqa: N802
        if urlsplit(self.path).path != "/health":
            self.send_json(404, {"status": "not_found"})
            return
        self.send_json(200, {"status": "ok", "lane": "single"})

    def do_POST(self) -> None:  # noqa: N802
        if urlsplit(self.path).path != "/v1/align":
            self.send_json(404, {"status": "not_found"})
            return
        if self.headers.get("Content-Type", "").split(";", 1)[0].strip() != "application/json":
            self.send_json(415, {"status": "unavailable", "reason": "invalid_content_type"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_REQUEST_BYTES:
            self.send_json(413, {"status": "unavailable", "reason": "request_too_large"})
            return
        try:
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict) or set(payload) != {"audioPath", "transcriptPath", "modelPath"}:
                raise ValueError("invalid_payload")
            audio = safe_file(payload["audioPath"], roots=ROOTS)
            transcript = safe_file(payload["transcriptPath"], roots=ROOTS)
            model_source = Path(str(payload["modelPath"]))
            if model_source.is_symlink():
                raise ValueError("invalid_model")
            model = model_source.resolve(strict=True)
            if not model.is_dir() or not within(model, ROOTS):
                raise ValueError("invalid_model")
        except (ValueError, OSError, json.JSONDecodeError):
            self.send_json(400, {"status": "unavailable", "reason": "invalid_request"})
            return
        if not LANE.acquire(blocking=False):
            self.send_json(503, {"status": "unavailable", "reason": "busy"})
            return
        try:
            completed = subprocess.run(
                [
                    "python3",
                    str(SCRIPT),
                    "--audio",
                    str(audio),
                    "--transcript",
                    str(transcript),
                    "--model-dir",
                    str(model),
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=ALIGNMENT_TIMEOUT_SECONDS,
                check=False,
                env={
                    **os.environ,
                    "HF_HUB_OFFLINE": "1",
                    "TRANSFORMERS_OFFLINE": "1",
                    "HF_DATASETS_OFFLINE": "1",
                },
            )
            if completed.returncode != 0 or len(completed.stdout) > MAX_OUTPUT_BYTES:
                self.send_json(503, {"status": "unavailable", "reason": "alignment_failed"})
                return
            result = json.loads(completed.stdout)
            if not isinstance(result, dict):
                raise ValueError("invalid_result")
            self.send_json(200, result)
        except (subprocess.TimeoutExpired, ValueError, json.JSONDecodeError):
            self.send_json(503, {"status": "unavailable", "reason": "alignment_failed"})
        finally:
            LANE.release()


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
