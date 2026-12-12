#!/usr/bin/env python3
"""Assert that canonical Guild and Taverna aliases adapt to the intended redirects."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Iterator


def nodes(value: Any) -> Iterator[dict[str, Any]]:
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from nodes(child)
    elif isinstance(value, list):
        for child in value:
            yield from nodes(child)


def has_redirect(route: dict[str, Any], destination: str) -> bool:
    return any(
        node.get("handler") == "static_response"
        and node.get("status_code") == 302
        and node.get("headers", {}).get("Location") == [destination]
        for node in nodes(route)
    )


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: verify-route-redirects.py <adapted-caddy-json>", file=sys.stderr)
        return 2

    config = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    routes = list(nodes(config))
    expectations = {"/guilda": "/membros/", "/taverna": "/membros/taverna"}

    for source, destination in expectations.items():
        matched = any(
            any(
                matcher.get("path") == [source]
                for matcher in route.get("match", [])
            )
            and has_redirect(route, destination)
            for route in routes
        )
        if not matched:
            print(
                f"Caddy route {source} must issue HTTP 302 to {destination}",
                file=sys.stderr,
            )
            return 1

    print("Caddy root alias redirects passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
