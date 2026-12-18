"""印出 ``aws s3 sync --include`` 參數：manifest 裡某類型最近 N 天的檔案（每日排程只拉這些）。

    scripts/sync-data-r2.sh pull --exclude "*" $(python src/tool_recent_files.py indicators 10)
"""

import json
import os
import sys


def includes(manifest, kind, n, markets=("twse", "tpex")):
    out = []
    for m in markets:
        for d in ((manifest.get(m) or {}).get(kind) or [])[:n]:
            out += ["--include", f"{m}/{kind}/{d}.json"]
    return out


def main(argv=None):
    argv = argv if argv is not None else sys.argv[1:]
    kind, n = argv[0], int(argv[1]) if len(argv) > 1 else 10
    path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs", "data", "manifest.json")
    try:
        with open(path, encoding="utf-8") as f:
            manifest = json.load(f)
    except (OSError, ValueError):
        manifest = {}
    args = includes(manifest, kind, n)
    # 沒有任何檔案時給一個不存在的路徑，避免 --exclude "*" 之後什麼都沒 include 而報錯
    print(" ".join(args) if args else f"--include _none_/{kind}")


if __name__ == "__main__":
    main()
