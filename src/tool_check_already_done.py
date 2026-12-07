"""Decide whether the daily update for a date is already published.

Used by update_data.yml so that several triggers on the same day (Cloudflare
Worker cron, the GitHub schedule fallback, a retry) do the work only once.

A date counts as done when every market has both its daily_price and its
daily_index for that date in manifest.json. The index is published later
than prices, so a run that only got prices is *not* done and the next
trigger will retry it.

    python src/tool_check_already_done.py --manifest manifest.json --date_str 2026-12-07

Prints ``skip=true`` or ``skip=false``; with GITHUB_OUTPUT set it also
writes that line there for later jobs.
"""

import argparse
import json
import os

MARKETS = ("twse", "tpex")
REQUIRED = ("daily_price", "daily_index")


def is_done(manifest, date_str):
    for market in MARKETS:
        section = manifest.get(market) or {}
        for category in REQUIRED:
            if date_str not in (section.get(category) or []):
                return False
    return True


def load_manifest(path):
    """A missing or unreadable manifest means nothing is done yet."""
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument("--manifest", required=True)
    p.add_argument("--date_str", required=True)
    args = p.parse_args(argv)

    skip = is_done(load_manifest(args.manifest), args.date_str)
    line = f"skip={'true' if skip else 'false'}"
    print(line)
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    return skip


if __name__ == "__main__":
    main()
