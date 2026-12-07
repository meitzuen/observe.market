import re
import requests
import json
import os
import argparse
import time
from datetime import datetime, timedelta
from typing import Dict, Any, List
from config import API_DOMAIN, PATH

RETENTION_DAYS = 730

CONDITION_ARTIFACT_RE = re.compile(r"\(\./[^)]*\)\s*$")


def roc_to_iso(roc_date: str) -> str:
    y, m, d = roc_date.split("/")
    return f"{int(y) + 1911}-{m}-{d}"


def split_index_by_date(rows: List[Dict]) -> Dict[str, List[Dict]]:
    """Group the upstream rolling-month index window by ISO date. Saving every
    row (not just today's) backfills days a previous run missed and replaces
    same-day preliminary figures with the final ones."""
    out: Dict[str, List[Dict]] = {}
    for row in rows or []:
        try:
            out.setdefault(roc_to_iso(row["date"]), []).append(row)
        except (KeyError, ValueError, AttributeError, TypeError):
            continue
    return out


# The index endpoint (TWSE FMTQIK / TPEX tradingIndex) is published later
# than the per-stock closing prices, so a run right after the close can get a
# window that still ends on the previous trading day. Retry for a while.
INDEX_RETRY_ATTEMPTS = int(os.environ.get("INDEX_RETRY_ATTEMPTS", "6"))
INDEX_RETRY_INTERVAL = int(os.environ.get("INDEX_RETRY_INTERVAL", "300"))


def index_has_date(rows: List[Dict], date_str: str) -> bool:
    return date_str in split_index_by_date(rows)


def fetch_index_window(
    market: str,
    date_str: str,
    expect_today: bool,
    attempts: int = None,
    interval: int = None,
    fetch=None,
    sleep=time.sleep,
) -> List[Dict]:
    """Fetch the index window; when date_str is a trading day (prices exist)
    but the window does not include it yet, wait and retry."""
    attempts = INDEX_RETRY_ATTEMPTS if attempts is None else attempts
    interval = INDEX_RETRY_INTERVAL if interval is None else interval
    fetch = fetch or get_daily_index
    rows = fetch(market, date_str)
    tries = 1
    while expect_today and not index_has_date(rows, date_str) and tries <= attempts:
        print(
            f"[{market}] index for {date_str} not published yet; "
            f"retry {tries}/{attempts} in {interval}s"
        )
        sleep(interval)
        rows = fetch(market, date_str) or rows
        tries += 1
    if expect_today and not index_has_date(rows, date_str):
        print(f"::warning::[{market}] daily_index for {date_str} still missing")
    return rows


def save_index_window(rows: List[Dict], market: str) -> None:
    for iso, day_rows in split_index_by_date(rows).items():
        save_to_file(day_rows, f"{market}/daily_index", iso)
    rebuild_index_history(market)


def strip_condition_artifacts(records: List[Dict]) -> List[Dict]:
    """The upstream punishment endpoint leaves a scraped HTML fragment like
    "(./attention.html)" appended to the condition text."""
    for record in records:
        condition = record.get("condition")
        if condition:
            record["condition"] = CONDITION_ARTIFACT_RE.sub("", condition).rstrip()
    return records


def get_daily_index(type: str, date_str: str) -> Dict[str, Any]:
    index_url = f"{API_DOMAIN}/{PATH}/{type}/daily/index?date_str={date_str}"
    try:
        response = requests.get(index_url)
        response.raise_for_status()
        return response.json()
    except Exception as e:
        print(f"抓取日線數據失敗: {e}")
        return None


def get_daily_price(type: str, date_str: str) -> Dict[str, Any]:
    daily_url = f"{API_DOMAIN}/{PATH}/{type}/daily/stock_price?date_str={date_str}"
    try:
        response = requests.get(daily_url)
        response.raise_for_status()
        return response.json()
    except Exception as e:
        print(f"抓取日線數據失敗: {e}")
        return None


def get_punish_stock(type: str, date_str: str) -> Dict[str, Any]:
    daily_url = f"{API_DOMAIN}/{PATH}/{type}/daily/punishment?start_date={date_str}&end_date={date_str}"
    try:
        response = requests.get(daily_url)
        response.raise_for_status()
        return response.json()
    except Exception as e:
        print(f"抓取日線數據失敗: {e}")
        return None


def get_disposal_watch(type: str) -> Dict[str, Any]:
    """Latest '注意累計次數可能達處置標準' list with next-day trigger prices.
    The exchanges only publish the current day, so it is kept as a snapshot."""
    url = f"{API_DOMAIN}/{PATH}/{type}/daily/disposal_watch"
    try:
        response = requests.get(url, timeout=60)
        response.raise_for_status()
        return response.json()
    except Exception as e:
        print(f"抓取可能處置名單失敗: {e}")
        return None


def get_attention(type: str, date_str: str) -> List[Dict]:
    url = f"{API_DOMAIN}/{PATH}/{type}/daily/attention?start_date={date_str}&end_date={date_str}"
    try:
        response = requests.get(url, timeout=60)
        response.raise_for_status()
        return response.json()
    except Exception as e:
        print(f"抓取注意股失敗: {e}")
        return None


def save_disposal_watch(market: str, watch: Dict[str, Any]) -> str:
    """Save the snapshot under the list's own date (the run date can be a day
    ahead when the exchange has not published yet). Returns the date used."""
    if not watch or not watch.get("date"):
        return None
    save_to_file(watch, f"{market}/disposal_watch", watch["date"])
    return watch["date"]


def get_warrant_stock() -> Dict[str, Any]:
    warrant_url = f"{API_DOMAIN}/{PATH}/warrant/daily?language=zh-tw"
    try:
        response = requests.get(warrant_url)
        response.raise_for_status()
        return response.json()
    except Exception as e:
        print(f"抓取日線數據失敗: {e}")
        return None


def data_root_path() -> str:
    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base_dir, "docs", "data")


def save_to_file(data: Dict[str, Any], path: str, filename: str) -> None:
    try:
        data_root = data_root_path()
        target_dir = os.path.join(data_root, path)
        os.makedirs(data_root, exist_ok=True)
        os.makedirs(target_dir, exist_ok=True)
        file_path = os.path.join(target_dir, f"{filename}.json")
        with open(file_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        print(f"成功更新資料: {filename} at {file_path}")
    except Exception as e:
        print(f"抓取失敗: {e}")


def rebuild_index_history(market: str) -> None:
    """Merge all daily_index files into a single index_history.json."""
    data_root = data_root_path()
    index_dir = os.path.join(data_root, market, "daily_index")
    if not os.path.exists(index_dir):
        return

    seen_dates = set()
    all_rows: List[Dict] = []

    for fname in sorted(os.listdir(index_dir)):
        if not fname.endswith(".json"):
            continue
        try:
            with open(os.path.join(index_dir, fname), encoding="utf-8") as f:
                rows = json.load(f)
            for row in rows:
                if row.get("date") not in seen_dates:
                    all_rows.append(row)
                    seen_dates.add(row["date"])
        except Exception as e:
            print(f"Error reading {fname}: {e}")

    all_rows.sort(key=lambda r: r.get("date", ""))

    out_path = os.path.join(data_root, market, "index_history.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(all_rows, f, ensure_ascii=False, separators=(",", ":"))
    print(f"Rebuilt index_history.json for {market}: {len(all_rows)} rows")


def write_latest(market: str, price_data: List[Dict], date_str: str) -> None:
    """Write latest.json — today's price data with date metadata."""
    data_root = data_root_path()
    out = {"date": date_str, "stocks": price_data}
    out_path = os.path.join(data_root, market, "latest.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"Wrote latest.json for {market} ({date_str})")


def update_punish_history(market: str, new_records: List[Dict]) -> None:
    """Append new punish records to punish_history.json, deduplicating by id+publish_date."""
    data_root = data_root_path()
    out_path = os.path.join(data_root, market, "punish_history.json")

    existing: List[Dict] = []
    if os.path.exists(out_path):
        try:
            with open(out_path, encoding="utf-8") as f:
                existing = json.load(f)
        except Exception:
            existing = []

    seen = {(r["id"], r["publish_date"]) for r in existing}
    added = 0
    for r in new_records:
        key = (r.get("id"), r.get("publish_date"))
        if key not in seen:
            existing.append(r)
            seen.add(key)
            added += 1

    existing.sort(key=lambda r: r.get("publish_date", ""), reverse=True)

    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(existing, f, ensure_ascii=False, separators=(",", ":"))
    print(
        f"Updated punish_history.json for {market}: +{added} new records, {len(existing)} total"
    )


def apply_retention_dir(directory: str, label: str) -> None:
    """Delete YYYY-MM-DD.json files in directory older than RETENTION_DAYS days."""
    if not os.path.exists(directory):
        return
    cutoff_str = (datetime.now() - timedelta(days=RETENTION_DAYS)).strftime("%Y-%m-%d")
    for fname in os.listdir(directory):
        if not fname.endswith(".json"):
            continue
        date_part = fname.replace(".json", "")
        if len(date_part) == 10 and date_part < cutoff_str:
            os.remove(os.path.join(directory, fname))
            print(f"Deleted old file: {label}/{fname}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Fetch daily market data.")
    parser.add_argument(
        "--date_str",
        type=str,
        default=datetime.now().strftime("%Y-%m-%d"),
        help="Date string in YYYY-MM-DD format (default: today)",
    )
    args = parser.parse_args()
    date_str = args.date_str

    # --- TWSE ---
    twse_price = get_daily_price("twse", date_str)
    if twse_price:
        save_to_file(twse_price, "twse/daily_price", date_str)
        write_latest("twse", twse_price, date_str)

    twse_index = fetch_index_window("twse", date_str, expect_today=bool(twse_price))
    if twse_index:
        save_index_window(twse_index, "twse")

    twse_punish = get_punish_stock("twse", date_str)
    if twse_punish:
        twse_punish = strip_condition_artifacts(twse_punish)
        save_to_file(twse_punish, "twse/daily_punish", date_str)
        update_punish_history("twse", twse_punish)

    save_disposal_watch("twse", get_disposal_watch("twse"))
    twse_attention = get_attention("twse", date_str)
    if twse_attention:
        save_to_file(twse_attention, "twse/daily_attention", date_str)

    # --- TPEX ---
    tpex_price = get_daily_price("tpex", date_str)
    if tpex_price:
        save_to_file(tpex_price, "tpex/daily_price", date_str)
        write_latest("tpex", tpex_price, date_str)

    tpex_index = fetch_index_window("tpex", date_str, expect_today=bool(tpex_price))
    if tpex_index:
        save_index_window(tpex_index, "tpex")

    tpex_punish = get_punish_stock("tpex", date_str)
    if tpex_punish:
        tpex_punish = strip_condition_artifacts(tpex_punish)
        save_to_file(tpex_punish, "tpex/daily_punish", date_str)
        update_punish_history("tpex", tpex_punish)

    save_disposal_watch("tpex", get_disposal_watch("tpex"))
    tpex_attention = get_attention("tpex", date_str)
    if tpex_attention:
        save_to_file(tpex_attention, "tpex/daily_attention", date_str)

    # --- Warrant ---
    warrant_data = get_warrant_stock()
    if warrant_data:
        save_to_file(warrant_data, "warrant", date_str)

    # --- Retention: keep only last 180 days of per-day files ---
    data_root = data_root_path()
    for market in ["twse", "tpex"]:
        for cat in [
            "daily_index",
            "daily_price",
            "daily_punish",
            "disposal_watch",
            "daily_attention",
            "gap_jump",
            "gap_drop",
        ]:
            apply_retention_dir(os.path.join(data_root, market, cat), f"{market}/{cat}")
    apply_retention_dir(os.path.join(data_root, "warrant"), "warrant")
