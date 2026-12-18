import os
import json


def generate_manifest():
    # Base directory is one level up from this script (in the project root)
    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    data_dir = os.path.join(base_dir, "docs", "data")

    manifest = {}
    # 每日排程只拉最近幾天的指標表（檔案大），這類資料夾的清單要跟 R2 上既有的 manifest 合併
    merge_keys = ("indicators",)
    try:
        with open(os.path.join(data_dir, "manifest.json"), encoding="utf-8") as f:
            old = json.load(f)
    except (OSError, ValueError):
        old = {}

    for market in ["twse", "tpex"]:
        market_dir = os.path.join(data_dir, market)
        if not os.path.exists(market_dir):
            continue

        manifest[market] = {
            "daily_index": [],
            "daily_price": [],
            "gap_jump": [],
            "gap_drop": [],
            "daily_punish": [],
            "disposal_watch": [],
            "daily_attention": [],
            "vcp": [],
            "hs_bottom": [],
            "hs_top": [],
            "vol_candle_red": [],
            "vol_candle_black": [],
            "xiaoge_long": [],
            "xiaoge_short": [],
            "bollinger_pullback": [],
            "bollinger_squeeze": [],
            "new_high_breakout": [],
            "rsi2_oversold": [],
            "nr7_breakout": [],
            "indicators": [],
            "momentum_trend": [],
            "momentum_breakout": [],
            "momentum_volume_a": [],
            "momentum_volume_b": [],
            "momentum_meanrev": [],
        }

        for category in manifest[market].keys():
            category_dir = os.path.join(market_dir, category)
            if os.path.exists(category_dir):
                manifest[market][category] = sorted(
                    [
                        f.replace(".json", "")
                        for f in os.listdir(category_dir)
                        if f.endswith(".json")
                    ],
                    reverse=True,
                )
        for category in merge_keys:
            prev = (old.get(market) or {}).get(category) or []
            manifest[market][category] = sorted(set(manifest[market][category]) | set(prev), reverse=True)

    # Add warrant
    warrant_dir = os.path.join(data_dir, "warrant")
    if os.path.exists(warrant_dir):
        manifest["warrant"] = {
            "daily": sorted(
                [
                    f.replace(".json", "")
                    for f in os.listdir(warrant_dir)
                    if f.endswith(".json")
                ],
                reverse=True,
            )
        }

    manifest_path = os.path.join(data_dir, "manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, separators=(",", ":"))

    print(f"Manifest generated successfully at {manifest_path}")


if __name__ == "__main__":
    generate_manifest()
