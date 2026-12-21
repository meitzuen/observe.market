"""集保戶股權分散表：每週抓一次，寫 ``tdcc/weekly/{date}.json`` 與 ``tdcc/summary.json``。

資料來源（都是公開網站，不經 market.smallplum.xyz）：

- 最新一週：集保結算所開放資料 ``getOD.ashx?id=1-5``（CSV，所有證券，只有最新一週）。
  欄位：資料日期、證券代號、持股分級、人數、股數、占集保庫存數比例%。
  持股分級 1–15 依持股數由小到大，15 = 1,000,001 股以上（千張大戶）；16 = 差異數調整；17 = 合計。
- 回補：集保「股權分散表查詢」頁（``smWeb/qryStock``），可查最近約 51 週，一次一檔一週，
  沒有驗證碼；先 GET 取得 SYNCHRONIZER_TOKEN 與週別清單，每次 POST 回應會帶下一個 token。

只留普通股（4 碼、不是 0 開頭），每檔存 15 個分級的人數與占比，以及合計的人數與股數。

    python src/fetch_tdcc.py                       # 抓最新一週並重建 summary
    python src/fetch_tdcc.py --backfill 12         # 另外回補最近 12 週（可中斷、重跑會接續）
    python src/fetch_tdcc.py --summary-only        # 只用現有週檔重建 summary
"""

import argparse
import csv
import io
import json
import os
import re
import sys
import time
from datetime import date, datetime, timedelta, timezone

import requests

OPENDATA_URLS = (
    "https://opendata.tdcc.com.tw/getOD.ashx?id=1-5",
    "https://smart.tdcc.com.tw/opendata/getOD.ashx?id=1-5",
)
QRY_URL = "https://www.tdcc.com.tw/portal/zh/smWeb/qryStock"
HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}

LEVELS = 15  # 持股分級 1–15；16 差異數調整、17 合計
BIG1000_FROM = 15  # 1,000,001 股以上 = 千張大戶
BIG400_FROM = 12  # 400,001 股以上 = 400 張大戶
SUMMARY_WEEKS = 52
COMMON_STOCK_RE = re.compile(r"^[1-9]\d{3}$")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "docs", "data")


class FetchError(RuntimeError):
    pass


def is_common_stock(code):
    return bool(COMMON_STOCK_RE.match(str(code or "").strip()))


def _num(v):
    s = re.sub(r"<[^>]+>", "", str(v if v is not None else "")).replace(",", "").strip()
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def iso_date(s):
    """20261218、2026-12-18、2026/12/18 → 2026-12-18；無法解析回傳 None。"""
    digits = re.sub(r"\D", "", str(s or ""))
    if len(digits) != 8:
        return None
    try:
        return date(int(digits[:4]), int(digits[4:6]), int(digits[6:])).isoformat()
    except ValueError:
        return None


def empty_record():
    return {"n": [0] * LEVELS, "p": [0.0] * LEVELS, "holders": None, "shares": None}


def finish_record(rec):
    """合計缺漏時用 1–15 級加總補上；全部是 0 的視為沒有資料。"""
    if rec["holders"] is None:
        rec["holders"] = int(sum(rec["n"]))
    if not rec["holders"] and not any(rec["p"]):
        return None
    rec["p"] = [round(x, 2) for x in rec["p"]]
    return rec


def decode_csv(raw):
    for enc in ("utf-8-sig", "cp950"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def parse_opendata_csv(text):
    """開放資料 CSV → (資料日期 ISO, {代號: record})。只留普通股。"""
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        raise FetchError("集保開放資料是空的")
    head = [c.strip() for c in rows[0]]
    has_head = any("證券代號" in c for c in head)
    if has_head:
        def col(key, default):
            return next((i for i, c in enumerate(head) if key in c), default)
        i_date, i_code, i_lv = col("資料日期", 0), col("證券代號", 1), col("持股分級", 2)
        i_n, i_s, i_p = col("人數", 3), col("股數", 4), col("比例", 5)
        body = rows[1:]
    else:
        i_date, i_code, i_lv, i_n, i_s, i_p = range(6)
        body = rows
    dates = set()
    out = {}
    for r in body:
        if len(r) <= max(i_date, i_code, i_lv, i_n, i_s, i_p):
            continue
        code = r[i_code].strip()
        if not is_common_stock(code):
            continue
        d = iso_date(r[i_date])
        lv = _num(r[i_lv])
        if not d or lv is None:
            continue
        dates.add(d)
        rec = out.setdefault(code, empty_record())
        lv = int(lv)
        n, s, p = _num(r[i_n]), _num(r[i_s]), _num(r[i_p])
        if 1 <= lv <= LEVELS:
            rec["n"][lv - 1] = int(n or 0)
            rec["p"][lv - 1] = float(p or 0.0)
        elif lv == 17:
            rec["holders"] = int(n) if n is not None else None
            rec["shares"] = int(s) if s is not None else None
    if not dates:
        raise FetchError("集保開放資料沒有可用的列，格式可能已變更")
    if len(dates) > 1:
        raise FetchError(f"集保開放資料含多個資料日期：{sorted(dates)}")
    stocks = {c: rec for c, rec in ((c, finish_record(r)) for c, r in out.items()) if rec}
    return dates.pop(), stocks


def fetch_opendata(session=None):
    s = session or requests.Session()
    last = None
    for url in OPENDATA_URLS:
        try:
            res = s.get(url, headers=HEADERS, timeout=120)
            res.raise_for_status()
            return parse_opendata_csv(decode_csv(res.content))
        except (requests.RequestException, FetchError) as e:
            last = e
            print(f"  {url} 失敗：{e}")
    raise FetchError(f"集保開放資料取不到：{last}")


# ── 回補：股權分散表查詢頁 ──────────────────────────────────────────────

TOKEN_RE = re.compile(r'name="SYNCHRONIZER_TOKEN"[^>]*value="([^"]+)"|value="([^"]+)"[^>]*name="SYNCHRONIZER_TOKEN"')
FIRDATE_RE = re.compile(r'name="firDate"[^>]*value="(\d+)"|value="(\d+)"[^>]*name="firDate"')
SELECT_RE = re.compile(r'<select[^>]*name="scaDate".*?</select>', re.S)
TABLE_RE = re.compile(r"<table.*?</table>", re.S)
ROW_RE = re.compile(r"<tr[^>]*>(.*?)</tr>", re.S)
CELL_RE = re.compile(r"<t[dh][^>]*>(.*?)</t[dh]>", re.S)
TAG_RE = re.compile(r"<[^>]+>")
NO_DATA = "查無此資料"


def _first(m):
    return next((g for g in m.groups() if g), None) if m else None


def parse_query_form(html):
    """(token, firDate, 可選週別 ISO 新到舊)。"""
    token, fir = _first(TOKEN_RE.search(html)), _first(FIRDATE_RE.search(html))
    sel = SELECT_RE.search(html)
    weeks = [iso_date(v) for v in re.findall(r'<option[^>]*value="?(\d{8})', sel.group(0))] if sel else []
    weeks = [w for w in weeks if w]
    if not (token and fir and weeks):
        raise FetchError("集保查詢頁結構與預期不符（找不到 token 或週別清單）")
    return token, fir, weeks


def parse_query_result(html):
    """查詢結果表 → record；查無資料回傳 None；看不懂的頁面丟 FetchError。"""
    for table in TABLE_RE.findall(html):
        rows = [[TAG_RE.sub("", c).replace("\u3000", "").strip() for c in CELL_RE.findall(r)] for r in ROW_RE.findall(table)]
        head = next((i for i, r in enumerate(rows) if any("分級" in c for c in r)), None)
        if head is None:
            continue
        rec = empty_record()
        width = len(rows[head])
        for r in rows[head + 1:]:
            if len(r) != width:
                continue  # 查無此資料的單一儲存格
            label = r[1] if len(r) > 1 else ""
            n, s, p = _num(r[2]), _num(r[3]), _num(r[4])
            if label.startswith("差異數調整"):
                continue
            if label.startswith("合"):
                rec["holders"] = int(n) if n is not None else None
                rec["shares"] = int(s) if s is not None else None
                continue
            lv = _num(r[0])
            if lv is None or not 1 <= lv <= LEVELS:
                continue
            rec["n"][int(lv) - 1] = int(n or 0)
            rec["p"][int(lv) - 1] = float(p or 0.0)
        if rec["holders"] is None and not any(rec["n"]):
            break
        return finish_record(rec)
    if NO_DATA in html:
        return None
    raise FetchError("集保查詢頁的回應無法解析（可能改版或暫時無法使用）")


class StockQuery:
    """查詢頁的一個 session：週別清單，再一次查一檔一週（每次用上一個回應給的 token）。"""

    def __init__(self, session=None, delay=0.3):
        self.s = session or requests.Session()
        self.delay = delay
        self._load()

    def _load(self):
        res = self.s.get(QRY_URL, headers=HEADERS, timeout=60)
        res.raise_for_status()
        self.token, self.fir, self.weeks = parse_query_form(res.text)

    def week(self, code, iso):
        data = {
            "SYNCHRONIZER_TOKEN": self.token,
            "SYNCHRONIZER_URI": "/portal/zh/smWeb/qryStock",
            "method": "submit",
            "firDate": self.fir,
            "scaDate": iso.replace("-", ""),
            "sqlMethod": "StockNo",
            "stockNo": code,
            "stockName": "",
        }
        res = self.s.post(QRY_URL, data=data, headers=HEADERS, timeout=60)
        res.raise_for_status()
        nxt = _first(TOKEN_RE.search(res.text))
        if nxt:
            self.token = nxt
        else:
            self._load()
        time.sleep(self.delay)
        return parse_query_result(res.text)


# ── 檔案 ─────────────────────────────────────────────────────────────

def weekly_dir(data_dir=DATA_DIR):
    return os.path.join(data_dir, "tdcc", "weekly")


def week_path(iso, data_dir=DATA_DIR):
    return os.path.join(weekly_dir(data_dir), f"{iso}.json")


def load_week(iso, data_dir=DATA_DIR):
    try:
        with open(week_path(iso, data_dir), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def save_week(iso, stocks, source, data_dir=DATA_DIR):
    os.makedirs(weekly_dir(data_dir), exist_ok=True)
    doc = {"date": iso, "source": source, "stocks": dict(sorted(stocks.items()))}
    with open(week_path(iso, data_dir), "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))


def list_weeks(data_dir=DATA_DIR):
    d = weekly_dir(data_dir)
    if not os.path.isdir(d):
        return []
    return sorted(f[:-5] for f in os.listdir(d) if re.match(r"^\d{4}-\d{2}-\d{2}\.json$", f))


def stock_universe(data_dir=DATA_DIR):
    """回補要查的代號：最新週檔的普通股，沒有就用 stock_info.json。"""
    weeks = list_weeks(data_dir)
    if weeks:
        doc = load_week(weeks[-1], data_dir) or {}
        codes = sorted((doc.get("stocks") or {}).keys())
        if codes:
            return codes
    try:
        with open(os.path.join(data_dir, "stock_info.json"), encoding="utf-8") as f:
            return sorted(c for c in json.load(f) if is_common_stock(c))
    except (OSError, ValueError):
        return []


# ── summary ─────────────────────────────────────────────────────────

def big_pct(rec, start):
    return round(sum(rec["p"][start - 1:LEVELS]), 2)


def load_closes(data_dir, iso, lookback=7):
    """資料日期當天（或往前最近的交易日）的收盤價：{代號: 收盤}；找不到回傳 {}。"""
    day = date.fromisoformat(iso)
    for back in range(lookback):
        d = (day - timedelta(days=back)).isoformat()
        out = {}
        for market in ("twse", "tpex"):
            p = os.path.join(data_dir, market, "daily_price", f"{d}.json")
            try:
                with open(p, encoding="utf-8") as f:
                    doc = json.load(f)
            except (OSError, ValueError):
                continue
            rows = doc.get("data", doc) if isinstance(doc, dict) else doc
            for r in rows or []:
                if isinstance(r, dict) and r.get("id") and isinstance(r.get("close"), (int, float)) and r["close"] > 0:
                    out[str(r["id"])] = r["close"]
        if out:
            return out
    return {}


def build_summary(data_dir=DATA_DIR, weeks=SUMMARY_WEEKS):
    """最近 N 週每檔的千張／400 張大戶比例、股東人數、收盤價，給頁面一次載入。"""
    dates = list_weeks(data_dir)[-weeks:]
    docs = [load_week(d, data_dir) or {"stocks": {}} for d in dates]
    closes = [load_closes(data_dir, d) for d in dates]
    codes = sorted({c for doc in docs for c in (doc.get("stocks") or {})})
    stocks = {}
    for code in codes:
        b1000, b400, holders, close = [], [], [], []
        for doc, cl in zip(docs, closes):
            rec = (doc.get("stocks") or {}).get(code)
            b1000.append(big_pct(rec, BIG1000_FROM) if rec else None)
            b400.append(big_pct(rec, BIG400_FROM) if rec else None)
            holders.append(rec.get("holders") if rec else None)
            close.append(cl.get(code))
        stocks[code] = {"b1000": b1000, "b400": b400, "holders": holders, "close": close}
    summary = {
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "dates": dates,
        "stocks": stocks,
    }
    out = os.path.join(data_dir, "tdcc", "summary.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, separators=(",", ":"))
    return summary


# ── 主流程 ───────────────────────────────────────────────────────────

def run_latest(data_dir=DATA_DIR):
    iso, stocks = fetch_opendata()
    prev = load_week(iso, data_dir)
    if prev and prev.get("source") == "opendata" and len(prev.get("stocks") or {}) >= len(stocks):
        print(f"{iso} 已存在（{len(stocks)} 檔），不覆寫")
        return iso
    save_week(iso, stocks, "opendata", data_dir)
    print(f"{iso}：{len(stocks)} 檔普通股")
    return iso


def run_backfill(n_weeks, data_dir=DATA_DIR, max_minutes=300, codes=None, query=None):
    """回補最近 n 週（不含已有開放資料的週）。每檔每週一個請求，已有的跳過，所以可以分次跑。"""
    started = time.monotonic()
    q = query or StockQuery()
    codes = codes or stock_universe(data_dir)
    if not codes:
        raise FetchError("沒有可回補的代號（需要先有一週資料或 stock_info.json）")
    done = 0
    for iso in q.weeks[:n_weeks]:
        doc = load_week(iso, data_dir) or {"stocks": {}, "source": "qryStock"}
        if doc.get("source") == "opendata":
            continue
        stocks = doc.get("stocks") or {}
        missing = doc.get("missing") or []
        todo = [c for c in codes if c not in stocks and c not in missing]
        print(f"{iso}：已有 {len(stocks)} 檔，待查 {len(todo)} 檔")
        for i, code in enumerate(todo, 1):
            if time.monotonic() - started > max_minutes * 60:
                save_partial(iso, stocks, missing, data_dir)
                print(f"超過 {max_minutes} 分鐘，先停在 {iso} 第 {i} 檔；重跑會接續")
                return done
            try:
                rec = q.week(code, iso)
            except (requests.RequestException, FetchError) as e:
                print(f"  {code} {iso} 失敗：{e}")
                time.sleep(5)
                try:
                    q._load()
                except (requests.RequestException, FetchError):
                    pass
                continue
            if rec:
                stocks[code] = rec
            else:
                missing.append(code)
            done += 1
            if i % 200 == 0:
                save_partial(iso, stocks, missing, data_dir)
                print(f"  {iso} {i}/{len(todo)}")
        save_partial(iso, stocks, missing, data_dir)
    return done


def save_partial(iso, stocks, missing, data_dir):
    save_week(iso, stocks, "qryStock", data_dir)
    path = week_path(iso, data_dir)
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    doc["missing"] = sorted(set(missing))
    with open(path, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--backfill", type=int, default=0, help="另外回補最近 N 週")
    ap.add_argument("--max-minutes", type=float, default=300, help="回補最多跑幾分鐘")
    ap.add_argument("--summary-only", action="store_true")
    args = ap.parse_args(argv)
    ok = True
    if not args.summary_only:
        try:
            run_latest()
        except FetchError as e:
            print(f"::warning::{e}")
            ok = False
        if args.backfill > 0:
            try:
                n = run_backfill(args.backfill, max_minutes=args.max_minutes)
                print(f"回補完成 {n} 筆查詢")
            except (requests.RequestException, FetchError) as e:
                print(f"::warning::回補失敗：{e}")
    summary = build_summary()
    print(f"summary：{len(summary['dates'])} 週、{len(summary['stocks'])} 檔")
    return 0 if ok or summary["dates"] else 1


if __name__ == "__main__":
    sys.exit(main())
