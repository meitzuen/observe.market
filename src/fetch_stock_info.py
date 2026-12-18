import json
import os

import requests

from config import API_DOMAIN


def stock_lookup(raw):
    # FinMind may list a company in both a broad index and a specific sector.
    broad = {"電子工業", "化學生技醫療", "所有證券", "創新板股票", "創新版股票", "其他"}
    aliases = {
        "其他電子類": "其他電子業",
        "電子通路類": "電子通路業",
        "觀光事業": "觀光餐旅",
        "數位雲端類": "數位雲端",
        "居家生活類": "居家生活",
        "運動休閒類": "運動休閒",
        "綠能環保類": "綠能環保",
        "金融業": "金融保險",
        "農業科技業": "農業科技",
    }
    lookup = {}
    for item in raw:
        sid = item.get("stock_id")
        if not sid:
            continue
        info = lookup.setdefault(
            sid,
            {
                "name": item.get("stock_name", ""),
                "type": item.get("type", ""),
            },
        )
        sector = item.get("industry_category")
        if sector and (
            "industry" not in info
            or (info["industry"] in broad and sector not in broad)
        ):
            info["industry"] = aliases.get(sector, sector)
    return lookup


def fetch_stock_info():
    url = f"{API_DOMAIN}/api/finmind/stock/info"
    try:
        response = requests.get(url, timeout=30)
        response.raise_for_status()
        raw = response.json()
    except (requests.RequestException, ValueError) as e:
        print(f"Failed to fetch stock info: {e}")
        return

    lookup = stock_lookup(raw)

    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out_path = os.path.join(base_dir, "docs", "data", "stock_info.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(lookup, f, ensure_ascii=False, separators=(",", ":"))

    print(f"Saved {len(lookup)} stocks to {out_path}")


if __name__ == "__main__":
    fetch_stock_info()
