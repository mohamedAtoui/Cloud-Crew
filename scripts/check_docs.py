#!/usr/bin/env python3
"""Every documentation link in missions.js must resolve.

A dead link is a small lie, and this game does not tell those. The rest of the project
refuses to simulate a Google Cloud call; pointing a learner at a 404 is the same failure
wearing a different hat.

Run it before you ship:  python3 scripts/check_docs.py
Exits non-zero on the first URL that is not reachable, and names it.
"""

import concurrent.futures
import pathlib
import re
import sys
import urllib.error
import urllib.request

MISSIONS = pathlib.Path(__file__).resolve().parents[1] / "frontend" / "js" / "missions.js"

# Some doc sites answer HEAD with a 405 but are perfectly alive, so fall back to a
# ranged GET rather than reporting a false failure.
UA = "cloud-crew-doc-check/1.0 (+link checker)"
TIMEOUT = 25


def urls() -> list[str]:
    text = MISSIONS.read_text(encoding="utf-8")
    found = re.findall(r"url:\s*'([^']+)'", text)
    if not found:
        sys.exit(f"no doc URLs found in {MISSIONS} -- has the schema changed?")
    return found


def check(url: str) -> tuple[str, int | str]:
    for method in ("HEAD", "GET"):
        req = urllib.request.Request(url, method=method, headers={"User-Agent": UA})
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                if resp.status == 200:
                    return url, 200
                if method == "GET":
                    return url, resp.status
        except urllib.error.HTTPError as exc:
            if method == "GET" or exc.code not in (403, 405):
                return url, exc.code
        except Exception as exc:  # noqa: BLE001
            if method == "GET":
                return url, type(exc).__name__
    return url, "unreachable"


def main() -> int:
    todo = urls()
    uniq = sorted(set(todo))
    print(f"checking {len(uniq)} unique URLs ({len(todo)} references)\n")

    bad = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for url, status in pool.map(check, uniq):
            ok = status == 200
            print(f"  {'ok ' if ok else 'FAIL'}  {status:<5}  {url}")
            if not ok:
                bad.append((url, status))

    if bad:
        print(f"\n{len(bad)} dead link(s). Fix or remove them:", file=sys.stderr)
        for url, status in bad:
            print(f"  {status}  {url}", file=sys.stderr)
        return 1

    print(f"\nall {len(uniq)} links resolve.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
