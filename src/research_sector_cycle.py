"""策略研究：類股輪動一波行情從發動到最高點、到結束，通常走多久？是不是三個月？

- 資料：``stock_history`` ＋ ``ohlcv_archive``（還原 ``adj_factor.json``），上市＋上櫃普通股。
- 類股分兩層各算一次：產業別（``stock_info.json``，大類）與題材（``concept/stock_concepts.json``，
  細分族群；成分股重疊一半以上的只留檔數多的那組）。
  成分股是「現在」的名單往回套，已下市或改分類的股票沒有還原當時狀態。
- 類股指數：成分股每日還原漲跌幅等權平均後連乘；大盤用全市場等權，不受台積電主導。
- 一波行情：從低點漲 ≥ ``LAUNCH`` 算發動；從最高點回檔 ≥ ``END`` 算結束。只留從低點到最高點
  漲幅 ≥ ``MIN_GAIN``，而且贏大盤 ≥ ``MIN_EXCESS`` 的波段。
- 對照組：把每天的漲跌隨機重排（同一天全部類股一起搬，保留波動度與類股間的連動），用同一套
  規則量。真實結果若和它差不多，長度就只是波動度與門檻造成的，不是固定週期。

    python src/research_sector_cycle.py                     # 寫 docs/research/sector-cycle.json
    python src/research_sector_cycle.py --data-dir docs/data --out /tmp/x.json
"""

import argparse
import json
import os
import sys
import warnings
from datetime import datetime, timezone

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_indicators as bi  # noqa: E402
import build_rotation  # noqa: E402
from research_first_limit_up import load_panel  # noqa: E402

SLUG = "sector-cycle"
TITLE = "類股輪動一波走多久？是不是三個月"
MONTH = 21  # 一個月約 21 個交易日
LAUNCH = 0.10
END = 0.10
MIN_GAIN = 0.20
MIN_EXCESS = 0.10
CONF_EXCESS = 0.05
MIN_MEMBERS = 8
MIN_CONCEPT_MEMBERS = 5
CLIP = 0.11  # 漲跌停 10%；新上市前五日無漲跌幅限制，截掉避免扭曲
SIMS = 200
MAX_OVERLAP = 0.5
SEED = 20261223
SKIP_INDUSTRY = {"其他", "存託憑證", "所有證券", "電子工業", "大盤", "Index"}
BUCKETS = ((0, 1, "1 個月內"), (1, 2, "1～2 個月"), (2, 3, "2～3 個月"), (3, 4, "3～4 個月"),
           (4, 6, "4～6 個月"), (6, 9, "6～9 個月"), (9, np.inf, "9 個月以上"))  # fmt: skip
FWD = (5, 10, 21, 42, 63, 84, 126)


def default_out():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(root, "docs", "research", f"{SLUG}.json")


def daily_returns(close):
    """每檔相對「自己前一次成交」的漲跌幅；停牌當天為 NaN。"""
    out = np.full(close.shape, np.nan)
    last = np.full(close.shape[1], np.nan)
    with np.errstate(invalid="ignore", divide="ignore"):
        for t in range(close.shape[0]):
            c = close[t]
            out[t] = c / last - 1
            last = np.where(np.isnan(c), last, c)
    return np.clip(out, -CLIP, CLIP)


def group_returns(ret, ids, groups, min_members):
    """(名稱, 日期 × 類股的等權日報酬, 全市場等權日報酬)。檔數不足的類股略過。"""
    col = {sid: j for j, sid in enumerate(ids)}
    names, cols = [], []
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # 第一天整列都是 NaN
        for name in sorted(groups):
            js = sorted(col[i] for i in groups[name] if i in col)
            if len(js) < min_members:
                continue
            names.append(name)
            cols.append(np.nan_to_num(np.nanmean(ret[:, js], axis=1)))
        market = np.nan_to_num(np.nanmean(ret, axis=1))
    return names, np.column_stack(cols) if cols else np.zeros((ret.shape[0], 0)), market


def drop_overlaps(groups, ids, limit=MAX_OVERLAP):
    """成分股重疊（Jaccard）達 ``limit`` 的組別只留檔數多的，避免同一波行情重複算。"""
    have = set(ids)
    kept = {}
    for name in sorted(groups, key=lambda k: (-len(groups[k] & have), k)):
        g = groups[name] & have
        if g and all(len(g & k) / len(g | k) < limit for k in kept.values()):
            kept[name] = g
    return kept


def find_waves(index, launch=LAUNCH, end=END):
    """逐日掃描每一欄（日期 × 序列）的波段，回傳 int 陣列 [欄, 低點, 發動確認, 最高點, 結束]。

    結束為 -1 代表資料截止時還沒結束。低點落在第一天的波段起點不明，不收。
    """
    n, m = index.shape
    cols = np.arange(m)
    up = np.zeros(m, bool)
    ext = index[0].copy()  # 找低點時是最低價，上漲中是最高價
    ext_i = np.zeros(m, int)
    trough, conf = np.zeros(m, int), np.zeros(m, int)
    out = []

    def emit(mask, end_i):
        c = cols[mask]
        out.append(np.column_stack([c, trough[c], conf[c], ext_i[c], np.full(c.size, end_i)]))

    for t in range(1, n):
        p = index[t]
        start = ~up & (p >= ext * (1 + launch))
        stop = up & (p <= ext * (1 - end))
        if stop.any():
            emit(stop, t)
        trough[start], conf[start] = ext_i[start], t
        new_ext = start | stop | (up & (p >= ext)) | (~up & (p <= ext))
        ext = np.where(new_ext, p, ext)
        ext_i = np.where(new_ext, t, ext_i)
        up = (up | start) & ~stop
    emit(up, -1)
    w = np.vstack(out)
    return w[w[:, 1] > 0]


def gains(index, bench, waves, to):
    """低點到 ``to``（欄位編號）的漲幅與贏大盤幅度。bench 與 index 同形狀。"""
    c, a, b = waves[:, 0], waves[:, 1], waves[:, to]
    g = index[b, c] / index[a, c] - 1
    return g, g - (bench[b, c] / bench[a, c] - 1)


def select(index, bench, launch=LAUNCH, end=END, min_gain=MIN_GAIN, min_excess=MIN_EXCESS):
    """符合條件的波段：(已結束, 進行中)。"""
    w = find_waves(index, launch, end)
    g, ex = gains(index, bench, w, 3)
    w = w[(g >= min_gain) & (ex >= min_excess)]
    return w[w[:, 4] >= 0], w[w[:, 4] < 0]


def durations(w):
    return {
        "total": w[:, 3] - w[:, 1],  # 低點 → 最高點
        "after_conf": w[:, 3] - w[:, 2],  # 發動確認 → 最高點
        "fade": w[:, 4] - w[:, 3],  # 最高點 → 結束
        "life": w[:, 4] - w[:, 1],  # 低點 → 結束
    }


def shares(days):
    m = np.asarray(days) / MONTH
    # 每組含上界：剛好 3 個月算「2～3 個月」
    return [float(np.mean((m > lo) & (m <= hi))) if m.size else None for lo, hi, _ in BUCKETS]


def shares_by(labels, mask):
    """每個標籤底下符合 mask 的個數。"""
    return {k: int(mask[labels == k].sum()) for k in sorted(set(labels.tolist()))}


def near_three(days):
    """落在 2～4 個月（三個月上下）的比例。"""
    m = np.asarray(days) / MONTH
    return float(np.mean((m > 2) & (m <= 4))) if m.size else None


def hazard(days, months=8):
    """走到第 k 個月還沒見頂的波段，有多少比例在接下來這個月見頂。"""
    d = np.asarray(days)
    out = []
    for k in range(months):
        alive = d > k * MONTH
        out.append((int(alive.sum()), float(np.mean(d[alive] <= (k + 1) * MONTH)) if alive.any() else None))
    return out


def quart(x):
    if len(x) == 0:
        return None, None, None
    return tuple(float(v) for v in np.percentile(x, (25, 50, 75)))


def simulate(groups_ret, market, sims=SIMS, seed=SEED):
    """隨機重排日期後的波段長度（全部模擬合併），以及每次模擬的中位數、落在 2～4 個月的比例、滿兩個月後在第 3 個月見頂的比例。"""
    rng = np.random.default_rng(seed)
    pooled, medians, in3, third = [], [], [], []
    for _ in range(sims):
        order = rng.permutation(np.arange(1, groups_ret.shape[0]))
        order = np.concatenate([[0], order])
        idx = np.cumprod(1 + groups_ret[order], axis=0)
        bench = np.broadcast_to(np.cumprod(1 + market[order])[:, None], idx.shape)
        done, _ = select(idx, bench)
        d = durations(done)["total"]
        if len(d):
            pooled.append(d)
            medians.append(np.median(d))
            in3.append(near_three(d))
            third.append(hazard(d)[2][1])
    return np.concatenate(pooled) if pooled else np.array([]), np.array(medians), np.array(in3), third


def after_launch(index, bench, launch=LAUNCH, end=END):
    """發動確認日收盤起算的後續表現；包含後來失敗的波段，沒有用到未來資訊。"""
    w = find_waves(index, launch, end)
    _, ex = gains(index, bench, w, 2)
    w = w[ex >= CONF_EXCESS]
    n = index.shape[0]
    rows = []
    for k in FWD:
        s = w[w[:, 2] + k < n]
        c, a = s[:, 0], s[:, 2]
        g = index[a + k, c] / index[a, c] - 1
        e = g - (bench[a + k, c] / bench[a, c] - 1)
        rows.append({
            "k": k, "n": len(s),
            "gain": float(np.mean(g)) if len(s) else None,
            "excess": float(np.mean(e)) if len(s) else None,
            "median_excess": float(np.median(e)) if len(s) else None,
            "beat": float(np.mean(e > 0)) if len(s) else None,
        })  # fmt: skip
    done = w[w[:, 4] >= 0]
    g, x = gains(index, bench, done, 3)
    return rows, len(w), float(np.mean((g >= MIN_GAIN) & (x >= MIN_EXCESS))) if len(done) else None


def analyze(names, ret, market, dates, sims=SIMS):
    """一層（產業或題材）的全部統計。"""
    idx = np.cumprod(1 + ret, axis=0)
    mkt = np.cumprod(1 + market)
    bench = np.broadcast_to(mkt[:, None], idx.shape)
    done, live = select(idx, bench)
    sim_days, sim_med, sim_in3, sim_third = simulate(ret, market, sims)
    year = np.array([dates[i][:4] for i in done[:, 1]])

    sens = []
    for e in (0.08, 0.10, 0.15):
        for mg in (0.15, 0.20, 0.30):
            s, _ = select(idx, bench, end=e, min_gain=mg)
            sens.append((f"回檔 {e:.0%} 結束、漲幅 ≥ {mg:.0%}", durations(s)["total"]))
    # 相對大盤強弱線：贏大盤 10% 發動、從高點落後 10% 結束
    rel = idx / bench
    rw, _ = select(rel, np.ones_like(rel), min_excess=0)
    sens.append(("改看相對大盤的強弱線", durations(rw)["total"]))

    d = durations(done)
    # 第 3 個月見頂最集中的那一年；拿掉它看凸起還在不在
    in_third = shares_by(year, (d["total"] > 2 * MONTH) & (d["total"] <= 3 * MONTH))
    peak_year = max(in_third, key=in_third.get) if in_third else None
    last = len(dates) - 1
    return {
        "names": names, "n_waves": len(done), "durations": d, "waves": done,
        "gain": gains(idx, bench, done, 3)[0],
        "sim_days": sim_days, "sim_medians": sim_med, "sim_in3": sim_in3,
        "third": {"real": hazard(d["total"])[2][1], "sim": [v for v in sim_third if v is not None],
                  "peak_year": peak_year, "without": hazard(d["total"][year != peak_year])[2][1]},
        "year": {y: d["total"][year == y] for y in sorted(set(year.tolist()))},
        "group": {names[c]: (done[:, 0] == c) for c in sorted(set(done[:, 0].tolist()))},
        "sensitivity": sens, "after": after_launch(idx, bench),
        "live": [
            {"name": names[c], "start": dates[a], "peak": dates[p], "age": last - a,
             "gain": idx[p, c] / idx[a, c] - 1, "dd": idx[last, c] / idx[p, c] - 1}
            for c, a, _, p, _ in live.tolist()
        ],
    }  # fmt: skip


# --- 輸出成研究頁的通用格式 ---------------------------------------------------


def _r(v, nd=4):
    return None if v is None else round(float(v), nd)


def _mo(days):
    return None if days is None else round(days / MONTH, 1)


def _col(key, label, fmt="num", signed=False):
    c = {"key": key, "label": label, "fmt": fmt}
    return {**c, "signed": True} if signed else c


def quart_row(label, days):
    q1, q2, q3 = quart(days)
    return {"g": label, "n": len(days), "q1": _mo(q1), "q2": _mo(q2), "q3": _mo(q3), "in3": _r(near_three(days))}


def quart_cols(label):
    return [_col("g", label, "text"), _col("n", "波段數", "int"), _col("q1", "較短的 1/4（月）"),
            _col("q2", "中位數（月）"), _col("q3", "較長的 1/4（月）"), _col("in3", "落在 2～4 個月", "pct0")]  # fmt: skip


def _span(values, fn=lambda v: v):
    return tuple(fn(v) for v in np.percentile(values, (2.5, 97.5))) if len(values) else (None, None)


def third_note(name, res):
    t = res["third"]
    lo, hi = _span(t["sim"])
    if t["real"] is None or lo is None:
        return ""
    s = f"{name}走滿兩個月後，第 3 個月見頂的占 {t['real']:.0%}（隨機重排 95% 落在 {lo:.0%}～{hi:.0%}"
    if t["without"] is not None:
        s += f"；拿掉最集中的 {t['peak_year']} 年剩 {t['without']:.0%}"
    return s + "）。"


def layer_sections(name, res):
    real, sim = shares(res["durations"]["total"]), shares(res["sim_days"])
    med = _mo(quart(res["durations"]["total"])[1])
    lo, hi = _span(res["sim_medians"], _mo)
    plo, phi = _span(res["sim_in3"])
    note = ""
    if lo is not None and res["n_waves"]:
        note = (
            f"中位數 {med} 個月；隨機重排 95% 落在 {lo}～{hi} 個月。"
            f"落在 2～4 個月的占 {near_three(res['durations']['total']):.0%}；隨機重排 95% 落在 {plo:.0%}～{phi:.0%}。"
        )
    return {
        "title": f"{name}：低點到最高點的時間分布，和隨機對照比",
        "note": note,
        "chart": {
            "type": "bar", "fmt": "pct0", "signed": False, "labels": [b[2] for b in BUCKETS],
            "series": [{"name": f"真實{name}", "values": [_r(v) for v in real]},
                       {"name": "隨機對照", "values": [_r(v) for v in sim]}],
        },
    }  # fmt: skip


def build_report(layers, coverage):
    """layers：{"產業": analyze(...), "題材": analyze(...)}，順序就是頁面順序。"""
    stages = (("total", "低點 → 最高點"), ("after_conf", f"漲 {LAUNCH:.0%} 確認發動 → 最高點"),
              ("fade", f"最高點 → 回檔 {END:.0%} 結束"), ("life", "低點 → 結束（整波）"))  # fmt: skip
    hz = {n: (hazard(r["durations"]["total"]), hazard(r["sim_days"])) for n, r in layers.items()}
    n_months = len(next(iter(hz.values()))[0])

    kpis = []
    for n, r in layers.items():
        days = r["durations"]["total"]
        kpis += [
            {"label": f"{n}：低點到最高點，中位數（月）", "value": _mo(quart(days)[1]), "fmt": "num"},
            {"label": f"{n}：落在 2～4 個月", "value": _r(near_three(days)), "fmt": "pct0"},
        ]
    kpis.append({"label": "波段數（" + "＋".join(layers) + "）", "value": sum(r["n_waves"] for r in layers.values()), "fmt": "int"})

    after_sections = []
    for n, r in layers.items():
        after, n_launch, success = r["after"]
        after_sections.append({
            "title": f"{n}：確認發動後，還會贏大盤多久",
            "note": f"從漲 {LAUNCH:.0%} 確認發動、且已贏大盤 {CONF_EXCESS:.0%} 那天的收盤起算，共 {n_launch} 次，"
            + (f"包含後來沒走成的（{success:.0%} 走成符合條件的波段）。" if success is not None else "")
            + "未扣交易成本。",
            "table": {
                "columns": [_col("g", "發動後", "text"), _col("n", "樣本數", "int"),
                            _col("gain", "平均漲幅", "pct", True), _col("excess", "平均贏大盤", "pct", True),
                            _col("median_excess", "贏大盤中位數", "pct", True), _col("beat", "贏大盤的比例", "pct0")],
                "rows": [{"g": f"{x['k']} 天" if x["k"] < MONTH else f"{x['k'] // MONTH} 個月", "n": x["n"],
                          **{f: _r(x[f]) for f in ("gain", "excess", "median_excess", "beat")}} for x in after],
            },
        })  # fmt: skip

    industry = next(iter(layers.values()))
    groups = [
        {**quart_row(name, industry["durations"]["total"][m]), "gain": _r(np.median(industry["gain"][m]))}
        for name, m in industry["group"].items()
    ]
    groups.sort(key=lambda r: (-r["n"], r["g"]))
    counts = "、".join(f"{n} {len(r['names'])} 組" for n, r in layers.items())
    return {
        "slug": SLUG,
        "title": TITLE,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "data_range": coverage,
        "question": "一個類股從發動到最高點、再到行情結束，各要多久？通常是不是三個月？",
        "method": [
            (
                f"類股分兩層各算一次（{counts}）：產業是證交所／櫃買的產業別，至少 {MIN_MEMBERS} 檔；"
                f"題材是概念股細分族群，至少 {MIN_CONCEPT_MEMBERS} 檔，成分股重疊一半以上的只留一組。"
            ),
            "類股指數：上市＋上櫃普通股，每檔權重相同，價格已還原除權息。大盤也用全市場等權平均。",
            f"發動：類股指數從低點漲 {LAUNCH:.0%}。最高點：之後的最高收盤。結束：從最高點回檔 {END:.0%}。",
            f"只算有行情的波段：低點到最高點漲 {MIN_GAIN:.0%} 以上，而且比大盤多漲 {MIN_EXCESS:.0%} 以上。",
            f"一個月以 {MONTH} 個交易日計。資料截止時還沒結束的波段不列入統計，另外列在「目前進行中」。",
            f"隨機對照：把每天的漲跌打散重排 {SIMS} 次（同一天所有類股一起搬），再用同一套規則量。",
            (
                "限制：產業與題材名單是現在的版本往回套，題材名單偏向後來有紅的股票；"
                "類股常一起漲跌，波段彼此不獨立，實際有效樣本比波段數少。"
            ),
        ],
        "kpis": kpis,
        "sections": [
            {
                "title": "每一段各走多久",
                "note": f"「發動」要等漲了 {LAUNCH:.0%} 才看得出來，所以「確認發動 → 最高點」才是當下能用的時間。",
                "table": {
                    "columns": quart_cols("階段"),
                    "rows": [quart_row(f"{n}：{lab}", r["durations"][k]) for n, r in layers.items() for k, lab in stages],
                },
            },
            *[layer_sections(n, r) for n, r in layers.items()],
            {
                "title": "已經走了幾個月，接下來一個月見頂的機率",
                "note": "如果滿三個月特別容易結束，「2 個月」那一列（第 3 個月見頂）會明顯比前後高，也超出隨機範圍。"
                + "".join(third_note(n, r) for n, r in layers.items()),
                "table": {
                    "columns": [_col("g", "已經走了", "text")]
                    + [c for i, n in enumerate(layers) for c in (
                        _col(f"n{i}", f"{n}：還沒見頂", "int"), _col(f"p{i}", f"{n}：一個月內見頂", "pct0"),
                        _col(f"s{i}", "隨機對照", "pct0"))],
                    "rows": [
                        {"g": f"{k} 個月" if k else "剛起漲",
                         **{key: v for i, (h, s) in enumerate(hz.values())
                            for key, v in ((f"n{i}", h[k][0]), (f"p{i}", _r(h[k][1])), (f"s{i}", _r(s[k][1])))}}
                        for k in range(n_months)
                    ],
                },
            },
            *after_sections,
            {
                "title": "各產業（低點到最高點）",
                "note": "單一產業只有幾個波段，數字只能參考，不適合拿來比誰比較長。",
                "table": {"columns": quart_cols("產業") + [_col("gain", "漲幅中位數", "pct0", True)], "rows": groups},
            },
            {
                "title": "逐年（依起漲年份，低點到最高點）",
                "note": "最近一年起漲、走得比較久的波段可能還沒結束，沒算進來，所以會偏短。",
                "table": {
                    "columns": quart_cols("起漲年"),
                    "rows": [quart_row(f"{n} {y}", v) for n, r in layers.items() for y, v in r["year"].items()],
                },
            },
            {
                "title": "換一下定義，答案會不會變",
                "note": "容許的回檔越大、要求的漲幅越高，量出來的波段就越長。",
                "table": {
                    "columns": quart_cols("定義"),
                    "rows": [quart_row(f"{n}：{lab}", v) for n, r in layers.items() for lab, v in r["sensitivity"]],
                },
            },
            {
                "title": f"目前進行中（截至 {coverage['end']}）",
                "note": f"已符合條件、但還沒從最高點回檔 {END:.0%} 的類股。最高點可能再往後移。",
                "table": {
                    "columns": [_col("layer", "分類", "text"), _col("name", "類股", "text"),
                                _col("start", "低點日期", "text"), _col("age", "已走（月）"),
                                _col("peak", "目前最高點", "text"), _col("gain", "低點到最高點", "pct0", True),
                                _col("dd", "距最高點", "pct0", True)],
                    "rows": [{"layer": n, **x, "age": _mo(x["age"]), "gain": _r(x["gain"]), "dd": _r(x["dd"])}
                             for n, r in layers.items() for x in sorted(r["live"], key=lambda x: -x["age"])],
                },
            },
        ],
    }  # fmt: skip


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-dir", default=bi.default_data_dir())
    ap.add_argument("--out", default=default_out())
    a = ap.parse_args(argv)
    panel, adjusted = load_panel(a.data_dir)
    if not panel.dates:
        sys.exit("沒有日 K 資料")
    info = bi._load(os.path.join(a.data_dir, "stock_info.json"), {})
    concepts = bi._load(os.path.join(a.data_dir, "concept", "stock_concepts.json"), [])
    maps = build_rotation.group_maps(info, concepts)
    industry = {k: v for k, v in maps["industry"].items() if k not in SKIP_INDUSTRY}
    themes = drop_overlaps(maps["concept"], panel.ids)
    ret = daily_returns(panel.c)
    layers = {}
    for label, groups, least in (("產業", industry, MIN_MEMBERS), ("題材", themes, MIN_CONCEPT_MEMBERS)):
        names, gret, market = group_returns(ret, panel.ids, groups, least)
        if names:
            layers[label] = analyze(names, gret, market, panel.dates)
    if "產業" not in layers:
        sys.exit("沒有產業分類資料")
    coverage = {
        "start": panel.dates[0],
        "end": panel.dates[-1],
        "trading_days": len(panel.dates),
        "stocks": len(panel.ids),
        "adjusted": adjusted,
    }
    report = build_report(layers, coverage)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print(coverage)
    for k in report["kpis"]:
        print(f"  {k['label']}：{k['value']}")


if __name__ == "__main__":
    main()
