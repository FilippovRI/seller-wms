import { useState } from "react";
import { api, download, useData } from "./api";
import { fmtDate, isoDay } from "./fmt";

interface Tile { key: string; label: string; unit: "rub" | "pct" | "qty" | "days"; value: number | null; prev: number | null; delta: number | null; deltaPct: number | null; good: boolean | null; sub?: string; hint?: string; missing?: string }
interface Item { nmId: string; sku: string; name: string; itemId: string | null; costPrice: number | null; sold: number; returned: number; orders: number; ordersRub: number; sales: number; realization: number; payout: number; logistics: number; storage: number; commission: number; tax: number; cost: number | null; profit: number | null; margin: number | null; roi: number | null }
interface D {
  from: string; to: string; prevFrom: string; prevTo: string; taxRate: number; rrAt: string | null; rrTo: string | null; statTo: string | null;
  tiles: Tile[]; byDay: { date: string; sales: number; realization: number; profit: number | null; orders: number }[]; top: Item[]; items: Item[];
  totals: { estimatedRows: number }; costsCount: number; costs: { itemId: string; sku: string; name: string; cost: number | null }[];
}

const num = (v: number | null | undefined, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toLocaleString("ru-RU", { maximumFractionDigits: d, minimumFractionDigits: 0 }));
const fmtVal = (v: number | null, unit: Tile["unit"]) => v === null ? "—" : unit === "rub" ? num(v) + " ₽" : unit === "pct" ? num(v, 1) + " %" : unit === "days" ? num(v) + " дн." : num(v) + " шт";
const shift = (iso: string, days: number) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
function lastWeek() { const t = isoDay(new Date()); const dow = (new Date(t + "T00:00:00Z").getUTCDay() + 6) % 7; const to = shift(t, -dow - 1); return { from: shift(to, -6), to }; }
const R = { textAlign: "right" as const };

export function DashboardPage({ onLock }: { onLock: () => void }) {
  const [p, setP] = useState(lastWeek);
  const s = useData<D>(`/api/dashboard?from=${p.from}&to=${p.to}`);
  const [msg, setMsg] = useState("");
  const [showCosts, setShowCosts] = useState(false);
  const d = s.data;
  const preset = (days: number) => { const to = isoDay(new Date(Date.now() - 86400000)); setP({ from: shift(to, -(days - 1)), to }); };
  const exportXlsx = () => download(`/api/dashboard/xlsx?from=${p.from}&to=${p.to}`, "Дашборд.xlsx").catch((e) => setMsg(e instanceof Error ? e.message : "Ошибка"));
  const saveTax = async (v: string) => { setMsg(""); try { await api("/api/dashboard/settings", { method: "POST", body: JSON.stringify({ taxRate: Number(v.replace(",", ".")) }) }); s.reload(); } catch (e) { setMsg(e instanceof Error ? e.message : "Ошибка"); } };
  return (
    <section className="dash">
      <h1>Дашборд <button onClick={onLock} style={{ float: "right", fontSize: 14 }}>Заблокировать</button></h1>
      <div className="dash-bar">
        <label>с <input type="date" value={p.from} onChange={(e) => e.target.value && setP({ ...p, from: e.target.value })} /></label>{" "}
        <label>по <input type="date" value={p.to} onChange={(e) => e.target.value && setP({ ...p, to: e.target.value })} /></label>{" "}
        <button onClick={() => setP(lastWeek())}>Прошлая неделя</button> <button onClick={() => preset(7)}>7 дней</button> <button onClick={() => preset(30)}>30 дней</button>{" "}
        <button onClick={() => void exportXlsx()}>Выгрузить в Excel</button>{" "}
        <label title="Налог считается от реализации">Налог, %: <input key={d?.taxRate} style={{ width: 60 }} defaultValue={d?.taxRate ?? 6} onBlur={(e) => Number(e.target.value.replace(",", ".")) !== d?.taxRate && void saveTax(e.target.value)} /></label>
      </div>
      {d ? <p className="dash-note">Период {fmtDate(d.from)} — {fmtDate(d.to)}, сравнение с {fmtDate(d.prevFrom)} — {fmtDate(d.prevTo)}.
        {" "}Отчёт о реализации WB загружен по {d.rrTo ? fmtDate(d.rrTo) : "—"}{d.rrAt ? ` (обновлён ${fmtDate(d.rrAt)})` : ""}; продажи и заказы из статистики — по {d.statTo ? fmtDate(d.statTo) : "—"}.
        {d.totals.estimatedRows ? " Дни после отчёта о реализации посчитаны по статистике продаж: логистика, хранение, штрафы за них ещё неизвестны." : ""}
        {d.costsCount ? "" : " Себестоимость не заполнена — прибыль, ROI и маржа не считаются."}</p> : null}
      {s.error ? <p style={{ color: "#c00" }}>{s.error}</p> : null}
      {msg ? <p style={{ color: "#c00" }}>{msg}</p> : null}
      {s.loading && !d ? <p>Загрузка…</p> : null}
      {d ? <>
        <div className="dash-tiles">{d.tiles.map((t) => <TileBox key={t.key} t={t} />)}</div>
        <h2>Продажи и прибыль по дням</h2>
        <Chart rows={d.byDay} />
        <h2>Топ-5 по прибыли</h2>
        {d.top.length ? <ol>{d.top.map((x) => <li key={x.nmId}>{x.name} <small>({x.sku || x.nmId})</small> — <b>{num(x.profit)} ₽</b></li>)}</ol> : <p className="dash-note">нет себестоимости — топ по прибыли недоступен</p>}
        <h2>По артикулам</h2>
        <div className="table-wrap"><table>
          <thead><tr><th>Товар</th><th>Артикул</th><th style={R}>Заказы</th><th style={R}>Продано</th><th style={R}>Возвр.</th><th style={R}>Реализация</th><th style={R}>К перечисл.</th><th style={R}>Логистика</th><th style={R}>Себест.</th><th style={R}>Прибыль</th><th style={R}>Маржа</th><th style={R}>ROI</th></tr></thead>
          <tbody>{d.items.map((x) => <tr key={x.nmId || "-"}>
            <td>{x.name}</td><td>{x.sku || x.nmId}</td><td style={R}>{num(x.orders)}</td><td style={R}>{num(x.sold)}</td><td style={R}>{num(x.returned)}</td><td style={R}>{num(x.realization)}</td><td style={R}>{num(x.payout)}</td><td style={R}>{num(x.logistics)}</td>
            <td style={R}>{x.cost === null ? (x.nmId && x.sold ? <small>нет</small> : "—") : num(x.cost)}</td><td style={R}>{x.profit === null ? "—" : num(x.profit)}</td><td style={R}>{x.margin === null ? "—" : num(x.margin, 1) + " %"}</td><td style={R}>{x.roi === null ? "—" : num(x.roi, 1) + " %"}</td>
          </tr>)}</tbody>
        </table></div>
        <h2><button onClick={() => setShowCosts(!showCosts)}>{showCosts ? "Скрыть" : "Себестоимость товаров"}</button> <small>заполнено: {d.costsCount}</small></h2>
        {showCosts ? <Costs d={d} reload={s.reload} /> : null}
      </> : null}
    </section>
  );
}

function TileBox({ t }: { t: Tile }) {
  const cls = t.good === null ? "" : t.good ? " good" : " bad";
  const arrow = t.delta === null || t.delta === 0 ? "" : t.delta > 0 ? "▲" : "▼";
  return (
    <div className={"dash-tile" + cls} title={t.hint ?? ""}>
      <div className="dash-label">{t.label}{t.hint ? <span className="dash-hint"> ⓘ</span> : null}</div>
      <div className="dash-value">{t.value === null ? <span className="dash-missing">{t.missing ?? "нет данных"}</span> : fmtVal(t.value, t.unit)}</div>
      {t.delta !== null ? <div className="dash-delta">{arrow} {t.unit === "pct" ? num(t.delta, 1) + " п.п." : t.unit === "rub" ? num(t.delta) + " ₽" : num(t.delta)}{t.deltaPct !== null && t.unit !== "pct" ? ` (${t.deltaPct > 0 ? "+" : ""}${num(t.deltaPct, 1)} %)` : ""}</div> : null}
      {t.sub ? <div className="dash-sub">{t.sub}</div> : null}
      {t.hint ? <div className="dash-sub dash-hinttext">{t.hint}</div> : null}
    </div>
  );
}

function Chart({ rows }: { rows: D["byDay"] }) {
  if (!rows.length) return null;
  const W = 800, H = 220, P = 30;
  const vals = rows.flatMap((r) => [r.sales, r.profit ?? 0, 0]);
  const max = Math.max(...vals, 1), min = Math.min(...vals, 0);
  const x = (i: number) => P + (rows.length === 1 ? (W - 2 * P) / 2 : (i * (W - 2 * P)) / (rows.length - 1));
  const y = (v: number) => H - P - ((v - min) / (max - min)) * (H - 2 * P);
  const bw = Math.max(2, ((W - 2 * P) / rows.length) * 0.6);
  const hasProfit = rows.some((r) => r.profit !== null);
  const line = rows.map((r, i) => `${i ? "L" : "M"}${x(i)},${y(r.profit ?? 0)}`).join(" ");
  const step = Math.ceil(rows.length / 10);
  return (
    <div className="dash-chart">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" preserveAspectRatio="none" role="img" aria-label="График продаж и прибыли">
        <line x1={P} x2={W - P} y1={y(0)} y2={y(0)} stroke="#999" strokeWidth={0.5} />
        {rows.map((r, i) => <rect key={r.date} x={x(i) - bw / 2} y={Math.min(y(r.sales), y(0))} width={bw} height={Math.abs(y(0) - y(r.sales))} fill="#7aa7e0"><title>{fmtDate(r.date)}: продажи {num(r.sales)} ₽{r.profit !== null ? `, прибыль ${num(r.profit)} ₽` : ""}</title></rect>)}
        {hasProfit ? <path d={line} fill="none" stroke="#2a9d4b" strokeWidth={2} /> : null}
        {rows.map((r, i) => i % step === 0 ? <text key={r.date} x={x(i)} y={H - 8} fontSize={11} textAnchor="middle">{fmtDate(r.date).slice(0, 5)}</text> : null)}
        <text x={P} y={12} fontSize={11}>{num(max)} ₽</text>
      </svg>
      <small><span style={{ color: "#7aa7e0" }}>■</span> продажи, ₽ {hasProfit ? <><span style={{ color: "#2a9d4b" }}>━</span> прибыль, ₽</> : "· прибыль не показана: нет себестоимости"}</small>
    </div>
  );
}

function Costs({ d, reload }: { d: D; reload: () => void }) {
  const [msg, setMsg] = useState("");
  const [filter, setFilter] = useState("");
  const save = async (itemId: string, v: string) => {
    setMsg("");
    try { await api("/api/dashboard/cost", { method: "POST", body: JSON.stringify({ itemId, cost: v.trim() === "" ? null : Number(v.replace(",", ".")) }) }); reload(); } catch (e) { setMsg(e instanceof Error ? e.message : "Ошибка"); }
  };
  const upload = (f: File | undefined) => {
    if (!f) return;
    const r = new FileReader();
    r.onload = async () => {
      setMsg("Загрузка…");
      try {
        const res = await api<{ updated: number; notFoundCount: number; notFound: string[] }>("/api/dashboard/cost-import", { method: "POST", body: JSON.stringify({ file: String(r.result) }) });
        setMsg(`Обновлено: ${res.updated}` + (res.notFoundCount ? `. Не найдено ${res.notFoundCount}: ${res.notFound.slice(0, 10).join(", ")}` : ""));
        reload();
      } catch (e) { setMsg(e instanceof Error ? e.message : "Ошибка"); }
    };
    r.readAsDataURL(f);
  };
  const rows = d.costs.filter((c) => !filter || (c.name + " " + c.sku).toLowerCase().includes(filter.toLowerCase()));
  return (
    <div>
      <p className="dash-note">Импорт из Excel (.xlsx): первая строка — заголовки, нужна колонка «Артикул» (или «Баркод», «nmId») и колонка «Себестоимость».{" "}
        <input type="file" accept=".xlsx" onChange={(e) => upload(e.target.files?.[0])} /></p>
      {msg ? <p>{msg}</p> : null}
      <input placeholder="Поиск товара" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className="table-wrap"><table>
        <thead><tr><th>Товар</th><th>Артикул</th><th style={R}>Себестоимость, ₽</th></tr></thead>
        <tbody>{rows.slice(0, 300).map((c) => <tr key={c.itemId}><td>{c.name}</td><td>{c.sku}</td>
          <td style={R}><input key={String(c.cost)} style={{ width: 90, textAlign: "right" }} inputMode="decimal" defaultValue={c.cost ?? ""} onBlur={(e) => e.target.value !== String(c.cost ?? "") && void save(c.itemId, e.target.value)} /></td></tr>)}</tbody>
      </table></div>
      {rows.length > 300 ? <small>Показано 300 из {rows.length} — уточните поиск.</small> : null}
    </div>
  );
}
