"""回補歷史日 K（開高低收量）到 ``{market}/ohlcv_archive/``，直接抓證交所／櫃買中心公開網站。

- 不呼叫 market.smallplum.xyz（付費主機）。
- 原始 K 棒（``daily_price/``、``stock_history/``）保持唯讀：已經在裡面的日期一律跳過，
  封存只收「缺的日子」，例如 2026 年以前、或 R2 漏抓的交易日。
- 可續跑：``_state.json`` 記錄抓過的日期（含休市日），超過 ``--max-minutes`` 會存檔後停下，
  再跑一次就從斷點繼續。

封存格式（每檔一個檔，日期升冪，成交量單位為「股」）::

    {market}/ohlcv_archive/{id}.json  {"fields": [...FIELDS], "rows": [["2020-01-02", 開, 高, 低, 收, 量, 漲跌], ...]}
    {market}/ohlcv_archive/_state.json  {"checked": ["2020-01-01", ...]}

``漲跌`` 是交易所公布的漲跌價差（相對當日參考價，除權息日與「收盤 − 前收」不同），
留給之後計算還原因子；解析不了時為 null。

    python src/backfill_ohlcv.py --market twse --start 2020-01-01 --end 2026-12-17 --max-minutes 300
"""

import argparse
import json
import os
import random
import re
import time
from datetime import date, datetime, timedelta

import requests

MARKETS = ("twse", "tpex")
ARCHIVE_DIR = "ohlcv_archive"
STATE_FILE = "_state.json"
FIELDS = ("date", "open", "high", "low", "close", "volume", "change")

TWSE_URL = "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date={d}&type=ALLBUT0999NOTIND&response=json"
TPEX_URL = "https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?date={d}&type=EW&response=json"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
}

# 與 daily_price 相同：四碼代號（含 0050 這類 ETF，策略端再自行過濾）
STOCK_ID = re.compile(r"^\d{4}$")


class FetchError(Exception):
    """這一天沒拿到可信的回應（被擋、格式不明）；不記為已抓，下次重試。"""


def _num(val):
    s = str(val).replace(",", "").strip()
    if s in ("", "--", "---", "----"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _row(d, sid, o, h, lo, c, vol, chg):
    if c is None or c <= 0 or vol is None:
        return None  # 無成交
    return {
        "date": d, "id": sid, "open": o, "high": h, "low": lo, "close": c,
        "volume": int(vol), "change": None if chg is None else round(chg, 4),
    }


def _twse_table(payload):
    tables = payload.get("tables")
    if isinstance(tables, list):
        for t in tables:
            if "每日收盤行情" in str(t.get("title", "")) and t.get("data") is not None:
                return t["data"]
        if len(tables) > 8 and tables[8].get("data") is not None:
            return tables[8]["data"]
    # 舊版格式
    if payload.get("data9") is not None:
        return payload["data9"]
    return None


def parse_twse(payload, d):
    """MI_INDEX：0 代號、1 名稱、2 成交股數、5 開、6 高、7 低、8 收、9 漲跌號、10 漲跌價差。"""
    if not isinstance(payload, dict):
        raise FetchError("not json object")
    stat = str(payload.get("stat", ""))
    if "沒有符合條件" in stat:
        return []  # 休市日
    if stat.upper() != "OK":
        raise FetchError(f"stat={stat!r}")
    data = _twse_table(payload)
    if data is None:
        # 有些休市日回 OK 但只有大盤統計，沒有個股表
        return []
    rows = []
    for it in data:
        try:
            sid = str(it[0]).strip()
            if not STOCK_ID.match(sid):
                continue
            sign = re.sub(r"<[^>]+>", "", str(it[9])).strip()
            val = _num(it[10])
            chg = None if val is None or sign.upper() == "X" else (-val if "-" in sign else val)
            r = _row(d, sid, _num(it[5]), _num(it[6]), _num(it[7]), _num(it[8]), _num(it[2]), chg)
        except (IndexError, TypeError):
            continue
        if r:
            rows.append(r)
    return rows


def parse_tpex(payload, d):
    """otc：0 代號、1 名稱、2 收、3 漲跌、4 開、5 高、6 低、7 成交股數。"""
    if not isinstance(payload, dict):
        raise FetchError("not json object")
    tables = payload.get("tables")
    if not isinstance(tables, list):
        raise FetchError(f"stat={payload.get('stat')!r}")
    if not tables or not tables[0].get("data"):
        return []  # 休市日
    rows = []
    for it in tables[0]["data"]:
        try:
            sid = str(it[0]).strip()
            if not STOCK_ID.match(sid):
                continue
            # 除權息日的漲跌欄可能是文字，取不到就留 null，不要丟掉整列
            r = _row(d, sid, _num(it[4]), _num(it[5]), _num(it[6]), _num(it[2]), _num(it[7]), _num(it[3]))
        except (IndexError, TypeError):
            continue
        if r:
            rows.append(r)
    return rows


class PublicFetcher:
    """依市場抓一天的全市場收盤行情；失敗重試，持續失敗丟 FetchError。"""

    def __init__(self, market, retries=3, backoff=20.0, wait=time.sleep):
        self.market = market
        self.retries = retries
        self.backoff = backoff
        self.wait = wait
        self.session = requests.Session()
        self.session.headers.update(HEADERS)
        self.verify = True

    def _get(self, url):
        try:
            return self.session.get(url, timeout=30, verify=self.verify)
        except requests.exceptions.SSLError:
            # 證交所憑證鏈曾讓較新的 OpenSSL 驗證失敗；公開唯讀資料，退回不驗證並留下警告
            if not self.verify:
                raise
            print("::warning::TLS verification failed, retrying without verification")
            self.verify = False
            return self.session.get(url, timeout=30, verify=False)

    def __call__(self, d):
        dt = datetime.strptime(d, "%Y-%m-%d")
        if self.market == "twse":
            url, parse = TWSE_URL.format(d=dt.strftime("%Y%m%d")), parse_twse
        else:
            url, parse = TPEX_URL.format(d=dt.strftime("%Y/%m/%d")), parse_tpex
        last = None
        for attempt in range(self.retries):
            try:
                resp = self._get(url)
                resp.raise_for_status()
                return parse(resp.json(), d)
            except (requests.RequestException, ValueError, FetchError) as e:
                last = e
                self.wait(self.backoff * (attempt + 1))
        raise FetchError(f"{self.market} {d}: {last}")


def _load_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _write_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


def existing_dates(data_dir, market):
    """原始 K 棒已經有的日期：daily_price 檔名 ∪ stock_history 裡出現過的日期。"""
    out = set()
    price_dir = os.path.join(data_dir, market, "daily_price")
    if os.path.isdir(price_dir):
        out.update(f[:-5] for f in os.listdir(price_dir) if f.endswith(".json"))
    hist_dir = os.path.join(data_dir, market, "stock_history")
    if os.path.isdir(hist_dir):
        for fn in os.listdir(hist_dir):
            if fn.endswith(".json") and not fn.startswith("_"):
                out.update(p.get("date") for p in _load_json(os.path.join(hist_dir, fn), []) or [])
    out.discard(None)
    return out


class Archive:
    def __init__(self, data_dir, market):
        self.dir = os.path.join(data_dir, market, ARCHIVE_DIR)
        os.makedirs(self.dir, exist_ok=True)
        st = _load_json(os.path.join(self.dir, STATE_FILE), {}) or {}
        self.checked = set(st.get("checked", []))
        self.rows = {}  # id -> {date: row list}
        self.dirty = set()
        for fn in os.listdir(self.dir):
            if fn.endswith(".json") and not fn.startswith("_"):
                doc = _load_json(os.path.join(self.dir, fn), {}) or {}
                self.rows[fn[:-5]] = {r[0]: r for r in doc.get("rows", [])}

    def put_day(self, d, day_rows):
        for r in day_rows:
            self.rows.setdefault(r["id"], {})[d] = [r[k] for k in FIELDS]
            self.dirty.add(r["id"])
        self.checked.add(d)

    def save(self):
        for sid in sorted(self.dirty):
            rows = [self.rows[sid][d] for d in sorted(self.rows[sid])]
            _write_json(os.path.join(self.dir, f"{sid}.json"), {"fields": list(FIELDS), "rows": rows})
        self.dirty.clear()
        _write_json(os.path.join(self.dir, STATE_FILE), {"checked": sorted(self.checked)})


def weekdays(start, end):
    d = start
    while d <= end:
        if d.weekday() < 5:
            yield d.isoformat()
        d += timedelta(days=1)


def backfill(market, start, end, data_dir, fetch=None, sleep=3.0, max_minutes=None, save_every=20,
             max_errors=5, wait=time.sleep, clock=time.monotonic):
    fetch = fetch or PublicFetcher(market, wait=wait)
    have = existing_dates(data_dir, market)
    arc = Archive(data_dir, market)
    deadline = None if max_minutes is None else clock() + max_minutes * 60
    stats = {"fetched": 0, "trading": 0, "rows": 0, "skipped": 0, "errors": 0, "stopped": None}
    errors_in_row = 0
    pending = 0
    for d in weekdays(start, end):
        if d in have or d in arc.checked:
            stats["skipped"] += 1
            continue
        if deadline is not None and clock() > deadline:
            stats["stopped"] = "time limit"
            break
        try:
            rows = fetch(d)
        except FetchError as e:
            print(f"::warning::{e}")
            stats["errors"] += 1
            errors_in_row += 1
            if errors_in_row >= max_errors:
                stats["stopped"] = f"{max_errors} errors in a row (blocked?)"
                break
            wait(sleep)
            continue
        errors_in_row = 0
        stats["fetched"] += 1
        arc.put_day(d, rows)
        if rows:
            stats["trading"] += 1
            stats["rows"] += len(rows)
        pending += 1
        if pending >= save_every:
            arc.save()
            pending = 0
        # 證交所約每 5 秒 3 次以上會封 IP，加一點隨機間隔
        wait(sleep + random.random())
    arc.save()
    days = len({d for v in arc.rows.values() for d in v})
    print(
        f"[{market}] fetched {stats['fetched']} day(s) ({stats['trading']} trading, {stats['rows']} rows), "
        f"skipped {stats['skipped']}, errors {stats['errors']}; archive has {len(arc.rows)} stocks over {days} day(s)"
        + (f" — stopped: {stats['stopped']}" if stats["stopped"] else "")
    )
    return stats


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--market", choices=MARKETS, required=True)
    p.add_argument("--start", default="2020-01-01")
    p.add_argument("--end", default=(date.today() - timedelta(days=1)).isoformat())
    p.add_argument("--sleep", type=float, default=3.0, help="seconds between requests")
    p.add_argument("--max-minutes", type=float, default=None)
    p.add_argument("--data-dir", default=None)
    a = p.parse_args(argv)
    data_dir = a.data_dir or os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs", "data")
    start = datetime.strptime(a.start, "%Y-%m-%d").date()
    end = datetime.strptime(a.end, "%Y-%m-%d").date()
    stats = backfill(a.market, start, end, data_dir, sleep=a.sleep, max_minutes=a.max_minutes)
    if stats["stopped"] and "errors" in stats["stopped"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
