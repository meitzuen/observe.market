"""抓「0050、正二與台指期轉倉」研究題目的每日原始資料，寫 ``docs/data/leverage/inputs.json``（R2 的 ``leverage/inputs.json``）。

R2 的日 K 只收四碼代號，沒有槓桿型 ETF，也沒有台指期，所以另外從公開網站抓：

- 證交所：STOCK_DAY（ETF 日收盤）、TWT49U（除息參考價）、TWTCAU（ETF 分割參考價）、
  MI_5MINS_HIST（加權指數）、MFI94U（加權報酬指數，含息）。
- 期交所：futDataDown（臺股期貨 TX 每日各月份契約）、futIndxFSP（最後結算價）。

已經有的月份不會重抓：檔案存在時從最後一天所在的月份接著抓，再併回去。研究腳本只讀這個檔。

    python src/fetch_leverage_inputs.py                    # 接著補到今天；沒有檔案就從 2019-12 抓起
"""

import argparse
import csv
import io
import json
import os
import re
import time
from datetime import date

import requests
from backfill_ohlcv import HEADERS, FetchError, _num
from build_adj_factor import parse_date

ETFS = ("0050", "00631L", "00663L", "00685L")
TWSE = "https://www.twse.com.tw/rwd/zh/"
TAIFEX = "https://www.taifex.com.tw/cht/"
N_CONTRACTS = 2  # 每天留最近的兩個月份契約，足夠做近月轉次月


def default_out():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(root, "docs", "data", "leverage", "inputs.json")


def months(start, end):
    y, m = map(int, start.split("-"))
    while f"{y}-{m:02d}" <= end:
        yield y, m
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


class Client:
    """會重試的下載；cache=True 的回應存檔，中斷後可續跑。還會變動的月份不能快取。"""

    def __init__(self, cache_dir, sleep=3.0):
        self.cache_dir, self.sleep = cache_dir, sleep
        self.session = requests.Session()
        self.session.headers.update(HEADERS)
        os.makedirs(cache_dir, exist_ok=True)

    def get(self, name, url, check, data=None, encoding="utf-8", cache=True):
        path = os.path.join(self.cache_dir, name)
        if cache and os.path.exists(path):
            with open(path, encoding="utf-8") as f:
                return f.read()
        last = None
        for attempt in range(6):  # 證交所偶爾回安全性提示頁，放慢再試
            time.sleep(self.sleep * (attempt + 1))
            try:
                r = self.session.post(url, data=data, timeout=60) if data else self.session.get(url, timeout=60)
                r.raise_for_status()
                text = r.content.decode(encoding, errors="replace")
                check(text)
                if cache:
                    with open(path, "w", encoding="utf-8") as f:
                        f.write(text)
                return text
            except (requests.RequestException, ValueError, FetchError) as e:
                last = e
        raise FetchError(f"{name}: {last}")


def twse_rows(text):
    """證交所 JSON 的 data；查無資料回 []，其他失敗丟例外。"""
    p = json.loads(text)
    stat = str(p.get("stat", ""))
    if "沒有符合條件" in stat:
        return []
    if stat != "OK" or "data" not in p:
        raise FetchError(f"TWSE: {stat[:100]}")
    return p["data"]


def parse_futures(text):
    """TX 一般時段的月契約 → {日期: [[到期月, 收盤價, 結算價], ...]}，結算日到期契約的結算價是 0，記為 None。"""
    out = {}
    for row in csv.reader(io.StringIO(text)):
        if len(row) < 18 or row[1].strip() != "TX" or row[17].strip() != "一般":
            continue
        month = row[2].strip()
        if not re.fullmatch(r"\d{6}", month):  # 排除週契約與跨月價差
            continue
        out.setdefault(row[0].strip().replace("/", "-"), []).append([month, _num(row[6]), _num(row[10]) or None])
    return {d: sorted(v)[:N_CONTRACTS] for d, v in out.items()}


def parse_fsp(text):
    """最後結算價頁面 → {到期月: [最後結算日, 臺股期貨最後結算價]}，只收月契約。"""
    plain = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", text))
    return {
        m: [d.replace("/", "-"), float(p.replace(",", "")) if p != "-" else None]
        for d, m, p in re.findall(r"(\d{4}/\d{2}/\d{2}) (\d{6}) ([\d,.]+|-)", plain)
    }


def _need_futures(text):
    if "交易日期" not in text[:200]:
        raise FetchError("not a futures CSV")


def _need_fsp(text):
    if not parse_fsp(text):
        raise FetchError("no settlement prices")


def merge(old, new):
    """把新抓的月份併進舊檔；同一天以新資料為準。"""
    if not old:
        return new
    out = {k: {**old[k], **new[k]} for k in ("taiex", "taiex_tr", "futures", "settlement")}
    out["etf"] = {s: {**old["etf"].get(s, {}), **v} for s, v in new["etf"].items()}
    out["events"] = {
        s: sorted({(e[0], e[1]): e for e in [*old["events"].get(s, []), *v]}.values()) for s, v in new["events"].items()
    }
    return out


def collect(client, start, end):
    ms = list(months(start, end))
    this_month = date.today().strftime("%Y-%m")
    first, last = f"{start}-01", f"{end}-31"
    etf = {s: {} for s in ETFS}
    index, tr, futures = {}, {}, {}
    for y, m in ms:
        ymd = f"{y}{m:02d}01"
        done = f"{y}-{m:02d}" < this_month  # 過完的月份才快取
        for sid in ETFS:
            url = f"{TWSE}afterTrading/STOCK_DAY?date={ymd}&stockNo={sid}&response=json"
            for r in twse_rows(client.get(f"{sid}-{ymd}.json", url, twse_rows, cache=done)):
                c = _num(r[6])
                if c:
                    etf[sid][parse_date(r[0])] = c
        for box, kind, col in ((index, "MI_5MINS_HIST", 4), (tr, "MFI94U", 1)):
            url = f"{TWSE}TAIEX/{kind}?date={ymd}&response=json"
            for r in twse_rows(client.get(f"{kind}-{ymd}.json", url, twse_rows, cache=done)):
                box[parse_date(r[0])] = _num(r[col])
        ny, nm = (y + 1, 1) if m == 12 else (y, m + 1)
        month_end = date.fromordinal(date(ny, nm, 1).toordinal() - 1)
        form = {"down_type": "1", "queryStartDate": f"{y}/{m:02d}/01", "queryEndDate": month_end.strftime("%Y/%m/%d"),
                "commodity_id": "TX", "commodity_id2": ""}  # fmt: skip
        futures.update(parse_futures(
            client.get(f"tx-{ymd}.csv", TAIFEX + "3/futDataDown", _need_futures, form, "big5", done)
        ))  # fmt: skip
        print(f"{y}-{m:02d} ok", flush=True)

    events = {s: [] for s in ETFS}  # [生效日, 種類, 前收盤價, 參考價]
    for y in sorted({y for y, _ in ms}):
        for q in range(4):
            if not start <= f"{y}-{q * 3 + 3:02d}" or f"{y}-{q * 3 + 1:02d}" > end:
                continue
            s = f"{y}{q * 3 + 1:02d}01"
            e = f"{y}{('0331', '0630', '0930', '1231')[q]}"
            url = f"{TWSE}exRight/TWT49U?startDate={s}&endDate={e}&response=json"
            for r in twse_rows(client.get(f"exright-{s}.json", url, twse_rows, cache=False)):
                if r[1].strip() in events:
                    events[r[1].strip()].append([parse_date(r[0]), "除息", _num(r[3]), _num(r[4])])
    url = f"{TWSE}split/TWTCAU?startDate={start.replace('-', '')}01&endDate={end.replace('-', '')}31&response=json"
    for r in twse_rows(client.get("split.json", url, twse_rows, cache=False)):
        if r[1].strip() in events:
            events[r[1].strip()].append([parse_date(r[0]), "分割", _num(r[4]), _num(r[5])])
    events = {s: sorted(e for e in v if first <= e[0] <= last) for s, v in events.items()}

    # 結束月再多抓一個月，最後一個契約才有結算日
    ey, em = ms[-1]
    ny, nm = (ey + 1, 1) if em == 12 else (ey, em + 1)
    form = {"commodityIds": "1", "start_year": str(ms[0][0]), "start_month": f"{ms[0][1]:02d}",
            "end_year": str(ny), "end_month": f"{nm:02d}"}  # fmt: skip
    fsp = parse_fsp(client.get("fsp.html", TAIFEX + "5/futIndxFSP", _need_fsp, form, cache=False))
    return {"etf": etf, "events": events, "taiex": index, "taiex_tr": tr, "futures": futures, "settlement": fsp}


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--start", default=None, help="YYYY-MM；預設接著現有檔案的最後一個月")
    p.add_argument("--end", default=None, help="YYYY-MM；預設這個月")
    p.add_argument("--cache-dir", default="/tmp/leverage")
    p.add_argument("--out", default=default_out())
    a = p.parse_args(argv)
    old = None
    if os.path.exists(a.out):
        with open(a.out, encoding="utf-8") as f:
            old = json.load(f)
    start = a.start or (max(old["taiex"])[:7] if old else "2019-12")
    end = a.end or date.today().strftime("%Y-%m")
    doc = {"fetched": date.today().isoformat(), "source": "臺灣證券交易所、臺灣期貨交易所",
           **merge(old, collect(Client(a.cache_dir), start, end))}  # fmt: skip
    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    with open(a.out + ".tmp", "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(a.out + ".tmp", a.out)
    print(f"{start}~{end}", {s: max(v) for s, v in doc["etf"].items()}, {"taiex": max(doc["taiex"]), "tx": max(doc["futures"])})


if __name__ == "__main__":
    main()
