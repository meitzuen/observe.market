"""除權息還原因子：抓證交所／櫃買中心公開的「除權除息計算結果表」，寫 ``{market}/adj_factor.json``。

因子 f = 除權息參考價 ÷ 除權息前收盤價（除權息日 E 當天生效）。indicators.compute_all 用
C_t = ∏_{E≤t} f_E 把價格還原，只用 t 以前已發生的因子，所以沒有前視偏差。

- 上市：TWSE TWT49U（``/rwd/zh/exRight/TWT49U``）
- 上櫃：TPEx 除權除息計算結果表（新版 ``/www/zh-tw/exright/dailyQuo``，取不到再試舊版 php）

兩邊表格前 5 欄都是：日期、代號、名稱、除權息前收盤價、除權息參考價；有欄名時依欄名找。
不呼叫 market.smallplum.xyz。

    python src/build_adj_factor.py --market twse --start 2020-01-01        # 回補（每季一個請求）
    python src/build_adj_factor.py --market twse --days 14                 # 每日：補最近 14 天
"""

import argparse
import json
import os
import re
import time
from datetime import date, datetime, timedelta

from backfill_ohlcv import HEADERS, MARKETS, FetchError
import requests

TWSE_URL = "https://www.twse.com.tw/rwd/zh/exRight/TWT49U?startDate={s}&endDate={e}&response=json"
TPEX_URLS = (
    "https://www.tpex.org.tw/www/zh-tw/exright/dailyQuo?startDate={s}&endDate={e}&response=json",
    "https://www.tpex.org.tw/web/stock/exright/dailyquo/exDailyQ_result.php?l=zh-tw&d={rs}&ed={re}&o=json",
)
FILE = "adj_factor.json"
# 合理範圍：一般配息／配股 f < 1；現金增資認購價高於市價時 f 可能略大於 1
F_MIN, F_MAX = 0.2, 1.5


def parse_date(s):
    """支援 113年01月02日、113/01/02、1130102、2024-01-02、20240102。"""
    s = re.sub(r"<[^>]+>", "", str(s)).strip()
    m = re.match(r"^(\d{2,4})\D+(\d{1,2})\D+(\d{1,2})", s)
    if m:
        y, mo, d = (int(x) for x in m.groups())
    elif re.match(r"^\d{7,8}$", s):
        y, mo, d = int(s[:-4]), int(s[-4:-2]), int(s[-2:])
    else:
        return None
    if y < 1911:
        y += 1911
    try:
        return date(y, mo, d).isoformat()
    except ValueError:
        return None


def _num(v):
    s = re.sub(r"<[^>]+>", "", str(v)).replace(",", "").strip()
    try:
        return float(s)
    except ValueError:
        return None


def _tables(payload):
    """回傳 [(fields or None, data)]。"""
    out = []
    if not isinstance(payload, dict):
        return out
    for t in payload.get("tables") or []:
        if isinstance(t, dict) and isinstance(t.get("data"), list):
            out.append((t.get("fields"), t["data"]))
    if isinstance(payload.get("data"), list):
        out.append((payload.get("fields"), payload["data"]))
    if isinstance(payload.get("aaData"), list):
        out.append((None, payload["aaData"]))
    return out


def _idx(fields, *names):
    for i, f in enumerate(fields or []):
        f = str(f)
        if any(n in f for n in names):
            return i
    return None


def parse_events(payload):
    """回傳 [(date, id, prev_close, ref_price)]；格式不認得丟 FetchError，查無資料回 []。"""
    if isinstance(payload, dict):
        stat = str(payload.get("stat", ""))
        if "沒有符合條件" in stat or "查無" in stat:
            return []
    tables = _tables(payload)
    if not tables:
        if isinstance(payload, dict) and (payload.get("iTotalRecords") == 0 or payload.get("totalCount") == 0):
            return []
        raise FetchError(f"unknown ex-right payload: {str(payload)[:200]}")
    events = []
    for fields, data in tables:
        if fields:
            i_prev = _idx(fields, "除權息前收盤價", "前收盤")
            i_ref = _idx(fields, "除權息參考價")
            if i_prev is None or i_ref is None:
                continue
            i_date = _idx(fields, "資料日期", "除權息日期", "日期")
            i_id = _idx(fields, "代號")
        else:
            i_date, i_id, i_prev, i_ref = 0, 1, 3, 4
        for row in data:
            try:
                d = parse_date(row[i_date])
                sid = re.sub(r"<[^>]+>", "", str(row[i_id])).strip()
                prev, ref = _num(row[i_prev]), _num(row[i_ref])
            except (IndexError, TypeError):
                continue
            if d and re.match(r"^\d{4}$", sid) and prev and ref and prev > 0 and ref > 0:
                events.append((d, sid, prev, ref))
    return events


def fetch_range(market, start, end, session=None, wait=time.sleep, tries=3):
    session = session or requests.Session()
    session.headers.update(HEADERS)
    if market == "twse":
        urls = [TWSE_URL.format(s=start.strftime("%Y%m%d"), e=end.strftime("%Y%m%d"))]
    else:
        rs = f"{start.year - 1911}/{start:%m/%d}"
        re_ = f"{end.year - 1911}/{end:%m/%d}"
        urls = [
            u.format(s=start.strftime("%Y/%m/%d"), e=end.strftime("%Y/%m/%d"), rs=rs, re=re_) for u in TPEX_URLS
        ]
    last = None
    for url in urls:
        for attempt in range(tries):
            try:
                try:
                    resp = session.get(url, timeout=30)
                except requests.exceptions.SSLError:
                    resp = session.get(url, timeout=30, verify=False)
                resp.raise_for_status()
                return parse_events(resp.json())
            except (requests.RequestException, ValueError, FetchError) as e:
                last = e
                wait(10 * (attempt + 1))
    raise FetchError(f"{market} {start}~{end}: {last}")


def load(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {"events": {}, "covered": []}


def merge(doc, events):
    """加入事件（同股同日覆蓋），回傳新增筆數。events：[(date, id, prev, ref)]。"""
    added = 0
    for d, sid, prev, ref in events:
        f = ref / prev
        if not (F_MIN <= f <= F_MAX):
            print(f"::warning::skip {sid} {d}: factor {f:.4f} out of range")
            continue
        lst = doc["events"].setdefault(sid, [])
        lst[:] = [e for e in lst if e[0] != d]
        lst.append([d, round(f, 8), prev, ref])
        lst.sort()
        added += 1
    return added


def chunks(start, end, months=3):
    s = start
    while s <= end:
        y, m = s.year + (s.month - 1 + months) // 12, (s.month - 1 + months) % 12 + 1
        e = min(end, date(y, m, 1) - timedelta(days=1))
        yield s, e
        s = e + timedelta(days=1)


def build(market, start, end, data_dir, fetch=fetch_range, sleep=3.0, wait=time.sleep):
    path = os.path.join(data_dir, market, FILE)
    doc = load(path)
    covered = set(doc.get("covered", []))
    total = 0
    for s, e in chunks(start, end):
        key = f"{s}~{e}"
        # 整段都在過去且已抓過就跳過；最近的區段每次重抓
        if key in covered and e < date.today() - timedelta(days=7):
            continue
        evs = fetch(market, s, e)
        total += merge(doc, evs)
        if e < date.today() - timedelta(days=7):
            covered.add(key)
        wait(sleep)
    doc["covered"] = sorted(covered)
    doc["market"] = market
    doc["first"] = min((c.split("~")[0] for c in covered), default=None)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    n = sum(len(v) for v in doc["events"].values())
    print(f"[{market}] {total} event(s) fetched; {n} event(s) for {len(doc['events'])} stock(s) since {doc['first']}")
    return doc


def factors_for(doc):
    """{id: [(date, f), ...]}，給 indicators.compute_all。"""
    return {sid: [(e[0], e[1]) for e in evs] for sid, evs in (doc or {}).get("events", {}).items()}


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--market", choices=MARKETS, required=True)
    p.add_argument("--start", default=None, help="YYYY-MM-DD（回補）")
    p.add_argument("--days", type=int, default=None, help="只補最近 N 天（每日）")
    p.add_argument("--end", default=None)
    p.add_argument("--data-dir", default=None)
    a = p.parse_args(argv)
    data_dir = a.data_dir or os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs", "data")
    end = datetime.strptime(a.end, "%Y-%m-%d").date() if a.end else date.today()
    if a.start:
        start = datetime.strptime(a.start, "%Y-%m-%d").date()
    else:
        start = end - timedelta(days=a.days or 14)
    build(a.market, start, end, data_dir)


if __name__ == "__main__":
    main()
