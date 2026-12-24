"""抓「均線分批賣買／現金固定比率」研究題目的長期資料，寫 ``docs/data/leverage/timing.json``（R2 的 ``leverage/timing.json``）。

比 ``inputs.json`` 多了 ETF 開盤價（隔日開盤成交要用），大盤也往前補到可以涵蓋 2008 年：

- 加權指數收盤、加權報酬指數（含息）：2003-01 起。
- 0050：2010-01 起（證交所個股日成交資訊只提供到 2010-01-04）；00631L：2014-11 起（2014-10-31 上市）。
  格式是 [開盤價, 收盤價]。
- 配息與分割參考價。

全部來自證交所。已經有的月份不會重抓。

    python src/fetch_timing_inputs.py                    # 接著補到今天；沒有檔案就從頭抓
"""

import argparse
import json
import os
from datetime import date

from backfill_ohlcv import _num
from build_adj_factor import parse_date
from fetch_leverage_inputs import TWSE, Client, months, twse_rows

FIRST = {"0050": "2010-01", "00631L": "2014-11"}
START = "2003-01"  # 加權報酬指數最早的月份


def default_out():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(root, "docs", "data", "leverage", "timing.json")


def merge(old, new):
    """把新抓的月份併進舊檔；同一天以新資料為準。"""
    if not old:
        return new
    out = {k: {**old[k], **new[k]} for k in ("taiex", "taiex_tr")}
    out["bars"] = {s: {**old["bars"].get(s, {}), **v} for s, v in new["bars"].items()}
    out["events"] = {
        s: sorted({(e[0], e[1]): e for e in [*old["events"].get(s, []), *v]}.values()) for s, v in new["events"].items()
    }
    return out


def quarters(start, end):
    for y in range(int(start[:4]), int(end[:4]) + 1):
        for q in range(4):
            if f"{y}-{q * 3 + 3:02d}" >= start and f"{y}-{q * 3 + 1:02d}" <= end:
                yield f"{y}{q * 3 + 1:02d}01", f"{y}{('0331', '0630', '0930', '1231')[q]}"


def collect(client, start, end, today):
    index, tr, bars = {}, {}, {s: {} for s in FIRST}
    for y, m in months(start, end):
        ym, ymd = f"{y}-{m:02d}", f"{y}{m:02d}01"
        done = ym < today[:7]  # 過完的月份才快取
        for sid, first in FIRST.items():
            if ym < first:
                continue
            url = f"{TWSE}afterTrading/STOCK_DAY?date={ymd}&stockNo={sid}&response=json"
            for r in twse_rows(client.get(f"{sid}-{ymd}.json", url, twse_rows, cache=done)):
                o, c = _num(r[3]), _num(r[6])
                if o and c:
                    bars[sid][parse_date(r[0])] = [o, c]
        for box, kind, col in ((index, "MI_5MINS_HIST", 4), (tr, "MFI94U", 1)):
            url = f"{TWSE}TAIEX/{kind}?date={ymd}&response=json"
            for r in twse_rows(client.get(f"{kind}-{ymd}.json", url, twse_rows, cache=done)):
                box[parse_date(r[0])] = _num(r[col])
        print(ym, "ok", flush=True)

    events = {s: [] for s in FIRST}  # [生效日, 種類, 前收盤價, 參考價]
    for s, e in quarters(max(start, min(FIRST.values())), end):
        url = f"{TWSE}exRight/TWT49U?startDate={s}&endDate={e}&response=json"
        past = f"{e[:4]}-{e[4:6]}-{e[6:]}" < today
        for r in twse_rows(client.get(f"exright-{s}-{e}.json", url, twse_rows, cache=past)):
            if r[1].strip() in events:
                events[r[1].strip()].append([parse_date(r[0]), "除息", _num(r[3]), _num(r[4])])
    url = f"{TWSE}split/TWTCAU?startDate={start.replace('-', '')}01&endDate={today.replace('-', '')}&response=json"
    for r in twse_rows(client.get("split.json", url, twse_rows, cache=False)):
        if r[1].strip() in events:
            events[r[1].strip()].append([parse_date(r[0]), "分割", _num(r[4]), _num(r[5])])
    return {"taiex": index, "taiex_tr": tr, "bars": bars, "events": {s: sorted(v) for s, v in events.items()}}


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--cache-dir", default="/tmp/leverage")
    p.add_argument("--out", default=default_out())
    a = p.parse_args(argv)
    old = None
    if os.path.exists(a.out):
        with open(a.out, encoding="utf-8") as f:
            old = json.load(f)
    today = date.today().isoformat()
    start = max(old["taiex"])[:7] if old else START
    doc = {"fetched": today, "source": "臺灣證券交易所", **merge(old, collect(Client(a.cache_dir), start, today[:7], today))}
    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    with open(a.out + ".tmp", "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(a.out + ".tmp", a.out)
    print(f"{start}~{today}", len(doc["taiex"]), {s: (min(v), max(v), len(v)) for s, v in doc["bars"].items()})


if __name__ == "__main__":
    main()
