#!/usr/bin/env python3
"""Install optional Cloudflare Workers AI credentials in the private API env file."""

from __future__ import annotations

import os
import re
import stat
import sys
import tempfile
from pathlib import Path


KEYS = {
    "EPISODE_TRANSCRIPTION_PROVIDER": "cloudflare",
    "CLOUDFLARE_ACCOUNT_ID": None,
    "CLOUDFLARE_API_TOKEN": None,
}


def fail(message: str) -> int:
    print(message, file=sys.stderr)
    return 1


def main() -> int:
    account_id = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "")
    api_token = os.environ.get("CLOUDFLARE_API_TOKEN", "")
    if not account_id and not api_token:
        print("Cloudflare credentials absent; production runtime env unchanged.")
        return 0
    if not account_id or not api_token:
        return fail("Both Cloudflare production credentials must be configured together.")
    if not re.fullmatch(r"[a-fA-F0-9]{32}", account_id):
        return fail("CLOUDFLARE_ACCOUNT_ID has an invalid format.")
    if any(char in api_token for char in "\r\n\x00"):
        return fail("CLOUDFLARE_API_TOKEN contains unsupported newline or NUL characters.")

    env_path_value = os.environ.get("CLOUDFLARE_RUNTIME_ENV_FILE", "")
    if not env_path_value:
        return fail("CLOUDFLARE_RUNTIME_ENV_FILE is not configured.")
    env_path = Path(env_path_value)
    if not env_path.is_absolute():
        return fail("The private API runtime env file does not exist at the configured path.")

    try:
        env_path = env_path.resolve(strict=True)
        if not env_path.is_file():
            return fail("The private API runtime env file does not exist at the configured path.")
        original = env_path.read_text(encoding="utf-8")
    except OSError:
        return fail("Could not read the private API runtime env file.")

    replacements = {
        "EPISODE_TRANSCRIPTION_PROVIDER": "cloudflare",
        "CLOUDFLARE_ACCOUNT_ID": account_id,
        "CLOUDFLARE_API_TOKEN": api_token,
    }
    output: list[str] = []
    seen: set[str] = set()
    for line in original.splitlines(keepends=True):
        key, separator, _ = line.rstrip("\r\n").partition("=")
        if separator and key in KEYS:
            if key not in seen:
                output.append(f"{key}={replacements[key]}\n")
                seen.add(key)
            continue
        output.append(line)
    if output and not output[-1].endswith(("\n", "\r")):
        output[-1] += "\n"
    for key, value in replacements.items():
        if key not in seen:
            output.append(f"{key}={value}\n")

    temporary_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", newline="", dir=env_path.parent,
            prefix=f".{env_path.name}.", suffix=".tmp", delete=False,
        ) as temporary:
            temporary_path = temporary.name
            temporary.write("".join(output))
            temporary.flush()
            os.fsync(temporary.fileno())
        os.chmod(temporary_path, stat.S_IRUSR | stat.S_IWUSR)
        os.replace(temporary_path, env_path)
        temporary_path = None
    except OSError:
        return fail("Could not atomically update the private API runtime env file.")
    finally:
        if temporary_path is not None:
            try:
                os.unlink(temporary_path)
            except OSError:
                pass

    # Deliberately report only keys and state, never credential values.
    print("Cloudflare episode transcription runtime settings installed securely.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
