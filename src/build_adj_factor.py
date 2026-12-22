"""公司事件還原因子：除權息、減資、股票面額變更的官方參考價，寫 ``{market}/adj_factor.json``。

因子 f = 除權息參考價 ÷ 除權息前收盤價（除權息日 E 當天生效）。indicators.compute_all 用
C_t = ∏_{E≤t} f_E 把價格還原，只用 t 以前已發生的因子，所以沒有前視偏差。

- 上市：TWT49U、TWTAUU、TWTB8U。
- 上櫃：bulletin/exDailyQ、bulletin/revivt、bulletin/pvChgRslt。
- schema_version=2：各來源獨立記錄已驗證的連續日期區間；舊版 first/covered 不作完整證明。

兩邊表格前 5 欄都是：日期、代號、名稱、除權息前收盤價、除權息參考價；有欄名時依欄名找。
不呼叫 market.smallplum.xyz。

    python src/build_adj_factor.py --market twse --start 2020-01-01        # 回補（每季一個請求）
    python src/build_adj_factor.py --market twse --days 14                 # 每日：補最近 14 天
"""

import argparse
import json
import hashlib
import math
import os
import re
import time
from datetime import date, datetime, timedelta

from backfill_ohlcv import HEADERS, MARKETS, FetchError
import requests

SCHEMA = 2
KINDS = ("ex_rights", "reduction", "split")
ENDPOINTS = {
    "twse": dict(zip(KINDS, ("exRight/TWT49U", "reducation/TWTAUU", "change/TWTB8U"))),
    "tpex": dict(zip(KINDS, ("bulletin/exDailyQ", "bulletin/revivt", "bulletin/pvChgRslt"))),
}
FILE = "adj_factor.json"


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


def parse_events(payload, kind="ex_rights"):
    """回傳 [(date, id, prev_close, ref_price)]；格式不認得丟 FetchError，查無資料回 []。"""
    if isinstance(payload, dict):
        stat = str(payload.get("stat", ""))
        if "沒有符合條件" in stat or "查無" in stat:
            return []
        if stat and stat.lower() != "ok":
            raise FetchError(f"source reported failure: {stat[:100]}")
    tables = _tables(payload)
    if not tables:
        if isinstance(payload, dict) and (payload.get("iTotalRecords") == 0 or payload.get("totalCount") == 0):
            return []
        raise FetchError(f"unknown ex-right payload: {str(payload)[:200]}")
    events = []
    recognized = False
    for fields, data in tables:
        if fields:
            i_prev = _idx(fields, "除權息前收盤價", "停止買賣前收盤價格", "最後交易日之收盤價格")
            i_ref = _idx(fields, "除權息參考價") if kind == "ex_rights" else _idx(
                fields, "恢復買賣參考價", "恢復買賣開始參考價", "減資恢復買賣開始日參考價格")
            i_date = _idx(fields, "資料日期", "除權息日期", "恢復買賣日期", "日期")
            i_id = _idx(fields, "代號")
            if None in (i_prev, i_ref, i_date, i_id):
                continue
        else:
            i_date, i_id, i_prev, i_ref = 0, 1, 3, 4
        recognized = True
        for row in data:
            try:
                sid = re.sub(r"<[^>]+>", "", str(row[i_id])).strip()
                if not re.fullmatch(r"\d{4}", sid) or sid.startswith("00"):
                    continue  # This pipeline computes common-stock indicators, not ETFs.
                d = parse_date(row[i_date])
                prev, ref = _num(row[i_prev]), _num(row[i_ref])
            except (IndexError, TypeError):
                raise FetchError(f"malformed {kind} row") from None
            if not d or not all(v is not None and math.isfinite(v) and v > 0 for v in (prev, ref)):
                raise FetchError(f"invalid {kind} prices/date: {sid} {d}")
            events.append((d, sid, prev, ref))
    if not recognized:
        raise FetchError(f"unrecognized {kind} columns")
    for t in payload.get("tables", []):
        if t.get("totalCount") is not None and int(t["totalCount"]) != len(t.get("data", [])):
            raise FetchError("truncated corporate-action response")
    return events


def fetch_range(market, start, end, session=None, wait=time.sleep, tries=3, kind="ex_rights"):
    session = session or requests.Session()
    session.headers.update(HEADERS)
    root = "https://www.twse.com.tw/rwd/zh/" if market == "twse" else "https://www.tpex.org.tw/www/zh-tw/"
    fmt = "%Y%m%d" if market == "twse" else "%Y/%m/%d"
    urls = [root + ENDPOINTS[market][kind] + f"?startDate={start.strftime(fmt)}&endDate={end.strftime(fmt)}&response=json"]
    last = None
    for url in urls:
        for attempt in range(tries):
            try:
                resp = session.get(url, timeout=30)
                resp.raise_for_status()
                payload = json.loads(resp.content)
                events = parse_events(payload, kind)
                # A successful response for the wrong date range is not coverage.
                reported = payload.get("date")
                if reported and "~" in reported:
                    actual = tuple(parse_date(v) for v in reported.split("~"))
                    if actual != (start.isoformat(), end.isoformat()):
                        raise FetchError(f"wrong response range: {reported}")
                if payload.get("strDate") and payload.get("endDate"):
                    if (parse_date(payload["strDate"]), parse_date(payload["endDate"])) != (start.isoformat(), end.isoformat()):
                        raise FetchError("wrong response range")
                if any(not start.isoformat() <= d <= end.isoformat() for d, *_ in events):
                    raise FetchError("event outside requested range")
                return events
            except (requests.RequestException, ValueError, FetchError) as e:
                last = e
                if attempt + 1 < tries:
                    wait(2 * (attempt + 1))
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
        if not math.isfinite(f) or f <= 0:
            raise FetchError(f"invalid factor: {sid} {d}")
        lst = doc["events"].setdefault(sid, [])
        lst[:] = [e for e in lst if e[0] != d]
        lst.append([d, f, prev, ref])
        lst.sort()
        added += 1
    return added


def intervals(ranges):
    """Normalize overlapping/adjacent inclusive calendar ranges; reject bad metadata."""
    out = []
    for key in sorted(ranges):
        s, e = (date.fromisoformat(v) for v in key.split("~"))
        if s > e:
            raise ValueError("reversed coverage interval")
        if out and s <= out[-1][1] + timedelta(days=1):
            out[-1] = (out[-1][0], max(e, out[-1][1]))
        else:
            out.append((s, e))
    return out


def gaps(ranges, start, end):
    cursor, end = date.fromisoformat(start), date.fromisoformat(end)
    if cursor > end:
        return [f"{start}~{end}"]
    missing = []
    for s, e in intervals(ranges):
        if e < cursor:
            continue
        if s > end:
            break
        if s > cursor:
            missing.append(f"{cursor}~{s - timedelta(days=1)}")
        cursor = max(cursor, e + timedelta(days=1))
    if cursor <= end:
        missing.append(f"{cursor}~{end}")
    return missing


def coverage(doc, start, end):
    doc = doc or {}
    if not start or not end or doc.get("schema_version") != SCHEMA:
        return {"complete": False, "start": start, "end": end, "missing": {"schema": ["unverified legacy data"]}}
    try:
        missing = {k: gaps(doc.get("coverage", {}).get(k, []), start, end) for k in KINDS}
    except (ValueError, TypeError):
        return {"complete": False, "start": start, "end": end, "missing": {"metadata": ["invalid intervals"]}}
    missing = {k: v for k, v in missing.items() if v}
    return {"complete": not missing, "start": start, "end": end, "missing": missing, "kinds": list(KINDS)}


def revision(doc, end):
    """Only events effective by end participate, so future events cannot invalidate prior state."""
    rows = [(sid, e) for sid, evs in sorted((doc or {}).get("events", {}).items()) for e in evs if e[0] <= end]
    return hashlib.sha256(json.dumps(rows, separators=(",", ":")).encode()).hexdigest()


def save(path, doc):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    os.replace(path + ".tmp", path)


def rebuild_events(doc):
    combined = {}
    for kind in KINDS:
        for sid, evs in doc["source_events"].get(kind, {}).items():
            for event in evs:
                key = (sid, event[0])
                if key in combined and not math.isclose(combined[key][1], event[1], rel_tol=1e-7):
                    raise FetchError(f"conflicting company actions: {sid} {event[0]}")
                combined[key] = event
    doc["events"] = {}
    for (sid, _), event in sorted(combined.items()):
        doc["events"].setdefault(sid, []).append(event)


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
    if start > end:
        raise ValueError("start must not be after end")
    if doc.get("schema_version") != SCHEMA:
        doc = {"schema_version": SCHEMA, "market": market, "events": {}, "source_events": {}, "coverage": {}}
    total = 0
    for kind in KINDS:
        covered = doc["coverage"].setdefault(kind, [])
        for s, e in chunks(start, end):
            key = f"{s}~{e}"
            if not gaps(covered, str(s), str(e)) and e < date.today() - timedelta(days=7):
                continue
            evs = fetch(market, s, e, kind=kind)
            if any(not str(s) <= d <= str(e) for d, *_ in evs):
                raise FetchError("event outside requested range")
            source = doc["source_events"].setdefault(kind, {})
            # Replace this slice, including withdrawn/corrected events.
            source = {sid: [v for v in vs if not str(s) <= v[0] <= str(e)] for sid, vs in source.items()}
            source = {sid: vs for sid, vs in source.items() if vs}
            total += merge({"events": source}, evs)
            doc["source_events"][kind] = source
            rebuild_events(doc)
            covered[:] = [f"{a}~{b}" for a, b in intervals([*covered, key])]
            doc["updated"] = datetime.now().isoformat(timespec="seconds")
            save(path, doc)  # checkpoint only validated ranges; failure can safely resume
            print(f"[{market}] {kind} {key}: {len(evs)} events", flush=True)
            wait(sleep)
    n = sum(len(v) for v in doc["events"].values())
    print(f"[{market}] {total} fetched; {n} events for {len(doc['events'])} stocks")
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
