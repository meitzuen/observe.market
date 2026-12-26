"""借券賣出餘額：每個交易日抓一次全市場，寫 ``{market}/sbl/{代號前兩碼}.json``（個股頁籌碼區用）。

資料來源（都是公開網站，不經 market.smallplum.xyz）：

- 上市：證交所「信用額度總量管制餘額表」``marginTrading/TWT93U``
- 上櫃：櫃買中心「信用額度總量管制餘額表」``margin/sbl``

兩邊的表都是前半融券、後半借券賣出，取最後一個「當日餘額」欄（單位股），存成張。
依代號前兩碼分檔，個股頁只要載一個小檔：

    {"dates": ["2026-12-23", ...], "stocks": {"2313": [77958, null, ...]}}

    python src/fetch_sbl.py                 # 補最近 10 天裡還沒有的交易日
    python src/fetch_sbl.py --days 370      # 第一次回補約一年（可中斷、重跑會接續）
"""

import argparse
import json
import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone

import requests

URLS = {
    "twse": "https://www.twse.com.tw/rwd/zh/marginTrading/TWT93U?date={d:%Y%m%d}&response=json",
    "tpex": "https://www.tpex.org.tw/www/zh-tw/margin/sbl?date={d:%Y/%m/%d}&response=json",
}
HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
KEEP_DAYS = 250  # 交易日，約一年
STOCK_RE = re.compile(r"^\d{4,6}[A-Z]?$")
TAIPEI = timezone(timedelta(hours=8))

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "docs", "data")


class FetchError(RuntimeError):
    pass


def parse(doc, day):
    """回應 JSON → {代號: 借券賣出餘額（張）}；休市或尚未公布回傳 {}。"""
    if not isinstance(doc, dict):
        raise FetchError("回應不是 JSON 物件")
    table = (doc.get("tables") or [{}])[0] if "tables" in doc else doc
    rows = table.get("data") or []
    if not rows:
        return {}
    if str(doc.get("date")) != f"{day:%Y%m%d}":
        raise FetchError(f"要 {day}，回應卻是 {doc.get('date')}")
    fields = [str(f).strip() for f in table.get("fields") or []]
    adjust = next((i for i, f in enumerate(fields) if f.startswith("當日調整")), None)
    if adjust is None or fields[adjust + 1 : adjust + 2] != ["當日餘額"]:
        raise FetchError(f"欄位與預期不符：{fields}")
    out = {}
    for r in rows:
        code = str(r[0]).strip()
        if not STOCK_RE.match(code):
            continue
        try:
            out[code] = round(int(str(r[adjust + 1]).replace(",", "")) / 1000)
        except ValueError:
            continue
    if not out:
        raise FetchError("有資料列但一檔都解析不出來")
    return out


def fetch_day(market, day, session, tries=5, wait=6):
    """證交所連續查詢會用 307 擋一下，等一等再試。"""
    last = None
    for i in range(tries):
        if i:
            time.sleep(wait * i)
        try:
            res = session.get(URLS[market].format(d=day), headers=HEADERS, timeout=30, allow_redirects=False)
            if res.status_code == 200:
                return parse(res.json(), day)
            last = f"HTTP {res.status_code}"
        except (requests.RequestException, ValueError) as e:
            last = e
    raise FetchError(f"{market} {day} 取不到：{last}")


def shard_dir(market, data_dir=DATA_DIR):
    return os.path.join(data_dir, market, "sbl")


def load(market, data_dir=DATA_DIR):
    """所有分檔 → {日期: {代號: 張}}。"""
    days = {}
    d = shard_dir(market, data_dir)
    for name in sorted(os.listdir(d)) if os.path.isdir(d) else []:
        if not name.endswith(".json"):
            continue
        with open(os.path.join(d, name), encoding="utf-8") as f:
            doc = json.load(f)
        for i, iso in enumerate(doc["dates"]):
            day = days.setdefault(iso, {})
            for code, values in doc["stocks"].items():
                if values[i] is not None:
                    day[code] = values[i]
    return days


def save(market, days, data_dir=DATA_DIR):
    dates = sorted(days)[-KEEP_DAYS:]
    d = shard_dir(market, data_dir)
    os.makedirs(d, exist_ok=True)
    shards = {}
    for code in sorted({c for iso in dates for c in days[iso]}):
        shards.setdefault(code[:2], {})[code] = [days[iso].get(code) for iso in dates]
    # 整組代號都下市的分檔也要更新日期軸，否則 load 會把舊日期當成還在
    for name in os.listdir(d):
        if name.endswith(".json"):
            shards.setdefault(name[:-5], {})
    for key, stocks in shards.items():
        path = os.path.join(d, f"{key}.json")
        with open(path + ".tmp", "w", encoding="utf-8") as f:
            json.dump({"dates": dates, "stocks": stocks}, f, separators=(",", ":"))
        os.replace(path + ".tmp", path)
    return dates


def update(market, lookback, today, session=None, data_dir=DATA_DIR, delay=2.5, max_minutes=60):
    """補 lookback 天內缺的交易日；中途失敗會先存已抓到的，再把錯誤丟出去。"""
    s = session or requests.Session()
    have = load(market, data_dir)
    started = time.monotonic()
    todo = [today - timedelta(days=i) for i in range(lookback)]
    todo = [d for d in todo if d.weekday() < 5 and d.isoformat() not in have]
    added = 0
    try:
        for d in todo:
            if time.monotonic() - started > max_minutes * 60:
                print(f"{market}：超過 {max_minutes} 分鐘，先停在 {d}；重跑會接續")
                break
            rows = fetch_day(market, d, s)
            if rows:
                have[d.isoformat()] = rows
                added += 1
            time.sleep(delay)
    finally:
        if added:
            save(market, have, data_dir)
    latest = max(have) if have else "無"
    print(f"{market}：新增 {added} 天，最新 {latest}，共 {len(have)} 天")
    return added


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--days", type=int, default=10, help="往回檢查幾個日曆天")
    args = ap.parse_args(argv)
    today = datetime.now(TAIPEI).date()
    failed = False
    for market in URLS:  # 一邊失敗不影響另一邊
        try:
            update(market, args.days, today)
        except FetchError as e:
            failed = True
            print(f"::error::{e}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
