"""抓「0050、正二與台指期轉倉」研究題目的每日原始資料，寫 ``docs/research/inputs/leverage-compare.json``。

R2 的日 K 只收四碼代號，沒有槓桿型 ETF，也沒有台指期，所以另外從公開網站抓：

- 證交所：STOCK_DAY（ETF 日收盤）、TWT49U（除息參考價）、TWTCAU（ETF 分割參考價）、
  MI_5MINS_HIST（加權指數）、MFI94U（加權報酬指數，含息）。
- 期交所：futDataDown（臺股期貨 TX 每日各月份契約）、futIndxFSP（最後結算價）。

歷史資料不會變，抓一次進 git；研究腳本 ``research_leverage_compare.py`` 只讀這個檔。

    python src/fetch_leverage_inputs.py --start 2019-12 --end 2025-12 --cache-dir /tmp/leverage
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
    return os.path.join(root, "docs", "research", "inputs", "leverage-compare.json")


def months(start, end):
    y, m = map(int, start.split("-"))
    while f"{y}-{m:02d}" <= end:
        yield y, m
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


class Client:
    """有快取、會重試的下載；抓過的月份存檔，中斷後可續跑。"""

    def __init__(self, cache_dir, sleep=3.0):
        self.cache_dir, self.sleep = cache_dir, sleep
        self.session = requests.Session()
        self.session.headers.update(HEADERS)
        os.makedirs(cache_dir, exist_ok=True)

    def get(self, name, url, check, data=None, encoding="utf-8"):
        path = os.path.join(self.cache_dir, name)
        if os.path.exists(path):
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


def collect(client, start, end):
    ms = list(months(start, end))
    first, last = f"{start}-01", f"{end}-31"
    etf = {s: {} for s in ETFS}
    index, tr, futures = {}, {}, {}
    for y, m in ms:
        ymd = f"{y}{m:02d}01"
        for sid in ETFS:
            url = f"{TWSE}afterTrading/STOCK_DAY?date={ymd}&stockNo={sid}&response=json"
            for r in twse_rows(client.get(f"{sid}-{ymd}.json", url, twse_rows)):
                c = _num(r[6])
                if c:
                    etf[sid][parse_date(r[0])] = c
        for box, kind, col in ((index, "MI_5MINS_HIST", 4), (tr, "MFI94U", 1)):
            url = f"{TWSE}TAIEX/{kind}?date={ymd}&response=json"
            for r in twse_rows(client.get(f"{kind}-{ymd}.json", url, twse_rows)):
                box[parse_date(r[0])] = _num(r[col])
        ny, nm = (y + 1, 1) if m == 12 else (y, m + 1)
        month_end = date.fromordinal(date(ny, nm, 1).toordinal() - 1)
        form = {"down_type": "1", "queryStartDate": f"{y}/{m:02d}/01", "queryEndDate": month_end.strftime("%Y/%m/%d"),
                "commodity_id": "TX", "commodity_id2": ""}  # fmt: skip
        futures.update(parse_futures(
            client.get(f"tx-{ymd}.csv", TAIFEX + "3/futDataDown", _need_futures, form, "big5")
        ))  # fmt: skip
        print(f"{y}-{m:02d} ok", flush=True)

    events = {s: [] for s in ETFS}  # [生效日, 種類, 前收盤價, 參考價]
    for y in sorted({y for y, _ in ms}):
        for q in range(4):
            s = f"{y}{q * 3 + 1:02d}01"
            e = f"{y}{('0331', '0630', '0930', '1231')[q]}"
            url = f"{TWSE}exRight/TWT49U?startDate={s}&endDate={e}&response=json"
            for r in twse_rows(client.get(f"exright-{s}.json", url, twse_rows)):
                if r[1].strip() in events:
                    events[r[1].strip()].append([parse_date(r[0]), "除息", _num(r[3]), _num(r[4])])
    url = f"{TWSE}split/TWTCAU?startDate={start.replace('-', '')}01&endDate={end.replace('-', '')}31&response=json"
    for r in twse_rows(client.get("split.json", url, twse_rows)):
        if r[1].strip() in events:
            events[r[1].strip()].append([parse_date(r[0]), "分割", _num(r[4]), _num(r[5])])
    events = {s: sorted(e for e in v if first <= e[0] <= last) for s, v in events.items()}

    # 結束月再多抓一個月，最後一個契約才有結算日
    ey, em = ms[-1]
    ny, nm = (ey + 1, 1) if em == 12 else (ey, em + 1)
    form = {"commodityIds": "1", "start_year": str(ms[0][0]), "start_month": f"{ms[0][1]:02d}",
            "end_year": str(ny), "end_month": f"{nm:02d}"}  # fmt: skip
    fsp = parse_fsp(client.get("fsp.html", TAIFEX + "5/futIndxFSP", _need_fsp, form))
    return {"etf": etf, "events": events, "taiex": index, "taiex_tr": tr, "futures": futures, "settlement": fsp}


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--start", default="2019-12", help="YYYY-MM")
    p.add_argument("--end", default="2025-12", help="YYYY-MM")
    p.add_argument("--cache-dir", default="/tmp/leverage")
    p.add_argument("--out", default=default_out())
    a = p.parse_args(argv)
    doc = {"fetched": date.today().isoformat(), "source": "臺灣證券交易所、臺灣期貨交易所",
           **collect(Client(a.cache_dir), a.start, a.end)}  # fmt: skip
    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    print({k: len(v) for k, v in doc.items() if isinstance(v, dict)}, {s: len(v) for s, v in doc["etf"].items()})


if __name__ == "__main__":
    main()
