import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, download } from "./api";
import { fmtDate } from "./fmt";

type Row = { nmId: string; sku: string; name: string; warehouse: string; sold: number; perDay: number; wbStock: number; transit: number; cover: number | null; need: number; fromFf: number; fromOwn: number; deficit: number; oosDays?: number };
type PItem = { nmId: string; itemId?: string | null; sku: string; name: string; own: number; ff: number; need: number; sold?: number; oosDays?: number };
type Plan = { days: number; target: number; from: string; to: string; stockEstimated: boolean; salesEstimated?: boolean; oosItems?: number; rows: Row[]; items: PItem[]; totals: { need: number; fromFf: number; fromOwn: number; deficit: number; transit: number; sold?: number; wbStock?: number } };
type Suggest = { v30: number; v60: number; v90: number; trend: number; oosShare: number; days: number; from: string; to: string; reason: string; seasonality: string };
type ORow = { nmId: string; itemId: string | null; sku: string; name: string; months: { month: string; sold: number }[]; avg: number; trend: number | null; wb: number; transit: number; ff: number; own: number; stock: number; coverMonths: number | null; need: number };
type Order = { months: number; cover: number; periods: { month: string; used: boolean }[]; rows: ORow[]; totals: { avg: number; stock: number; need: number; wb: number; transit: number; ff: number; own: number } };
type DraftLine = { itemId: string; sku: string; name: string; qty: number };
type Ref = { id: string; name: string; type?: string };
const n = (v: number) => v.toLocaleString("ru-RU");
const iso = (d: Date) => d.toISOString().slice(0, 10);
const MONTHS = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const monthRu = (m: string) => MONTHS[Number(m.slice(5, 7)) - 1] + " " + m.slice(0, 4);
function prevMonth() { const t = new Date(); const a = new Date(Date.UTC(t.getFullYear(), t.getMonth() - 1, 1)), b = new Date(Date.UTC(t.getFullYear(), t.getMonth(), 0)); return [iso(a), iso(b)]; }

export function SupplyPlanPage() {
  const [mode, setMode] = useState<"wb" | "order">("wb");
  return (
    <div>
      <h1>Планирование поставок</h1>
      <p>
        <button className={mode === "wb" ? "primary" : ""} onClick={() => setMode("wb")} style={mode === "wb" ? { fontWeight: 700 } : undefined}>Отгрузка на WB</button>{" "}
        <button className={mode === "order" ? "primary" : ""} onClick={() => setMode("order")} style={mode === "order" ? { fontWeight: 700 } : undefined}>Заказ у поставщика</button>
      </p>
      {mode === "wb" ? <ShipmentMode /> : <OrderMode />}
    </div>
  );
}

/** Редактор черновика: строки с количеством, склады, организация ИП; создаёт непроведённый документ. */
function DraftEditor({ type, title, initial, onClose, kind }: { type: "purchase_order" | "transfer_order"; title: string; initial: DraftLine[]; onClose: () => void; kind: "order" | "ff" | "own" }) {
  const [lines, setLines] = useState(initial);
  const [whs, setWhs] = useState<Ref[]>([]);
  const [sups, setSups] = useState<Ref[]>([]);
  const [companyId, setCompanyId] = useState("");
  const [companies, setCompanies] = useState<Ref[]>([]);
  const [wh, setWh] = useState(""); const [from, setFrom] = useState(""); const [to, setTo] = useState(""); const [sup, setSup] = useState("");
  const [msg, setMsg] = useState(""); const [made, setMade] = useState<{ id: string; number: number } | null>(null);
  useEffect(() => {
    api<{ warehouses: Ref[] }>("/api/warehouses").then((r) => { setWhs(r.warehouses);
      const own = r.warehouses.find((w) => w.type === "own" && /нврск/i.test(w.name)) ?? r.warehouses.find((w) => w.type === "own");
      setWh(own?.id ?? ""); setFrom((kind === "ff" ? r.warehouses.find((w) => w.type === "fulfillment")?.id : own?.id) ?? "");
      setTo(r.warehouses.find((w) => w.type === "marketplace_fbo" && /wildberries|wb/i.test(w.name))?.id ?? ""); }).catch((e) => setMsg(e.message));
    api<{ companies: Ref[] }>("/api/companies").then((r) => { setCompanies(r.companies); setCompanyId((r.companies.find((c) => /^ип\b/i.test(c.name)) ?? r.companies[0])?.id ?? ""); }).catch(() => undefined);
    if (type === "purchase_order") api<{ suppliers: Ref[] }>("/api/suppliers").then((r) => setSups(r.suppliers)).catch(() => undefined);
  }, []);
  const save = async () => {
    const ls = lines.filter((l) => l.qty > 0).map((l) => ({ itemId: l.itemId, qty: Math.round(l.qty) }));
    if (!ls.length) return setMsg("Нет строк с количеством");
    setMsg("Создаю черновик…");
    try {
      const body = type === "purchase_order" ? { type, companyId, warehouseId: wh, supplierId: sup || undefined, lines: ls } : { type, companyId, fromWarehouseId: from, toWarehouseId: to, lines: ls };
      const d = await api<{ id: string; number: number }>("/api/documents", { method: "POST", body: JSON.stringify(body) });
      setMade(d); setMsg("");
    } catch (e) { setMsg((e as Error).message); }
  };
  const total = lines.reduce((a, l) => a + (l.qty > 0 ? l.qty : 0), 0);
  return (
    <div style={{ border: "1px solid #ccc", padding: 12, margin: "12px 0", background: "#fafafa" }}>
      <h3>{title} — черновик (не проводится)</h3>
      {made ? <p>Создан черновик № {made.number}. <Link to={`/documents?journal=${type}&doc=${made.id}`}>Открыть документ</Link> (проверьте и проведите вручную). <button onClick={onClose}>Закрыть</button></p> : <>
        <p>
          <label>Организация: <select value={companyId} onChange={(e) => setCompanyId(e.target.value)}>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>{" "}
          {type === "purchase_order" ? <>
            <label>Склад поступления: <select value={wh} onChange={(e) => setWh(e.target.value)}>{whs.filter((w) => w.type === "own").map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>{" "}
            <label>Поставщик: <select value={sup} onChange={(e) => setSup(e.target.value)}><option value="">— выбрать позже —</option>{sups.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          </> : <>
            <label>Откуда: <select value={from} onChange={(e) => setFrom(e.target.value)}>{whs.filter((w) => w.type === "own" || w.type === "fulfillment").map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>{" "}
            <label>Куда: <select value={to} onChange={(e) => setTo(e.target.value)}>{whs.filter((w) => w.type === "marketplace_fbo").map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
          </>}
        </p>
        <div className="table-wrap" style={{ maxHeight: 400, overflow: "auto" }}><table>
          <thead><tr><th>Артикул</th><th>Наименование</th><th>Количество, шт</th><th></th></tr></thead>
          <tbody>{lines.map((l, k) => <tr key={l.itemId}><td>{l.sku}</td><td>{l.name}</td>
            <td><input type="number" min={0} value={l.qty} style={{ width: 90 }} onChange={(e) => setLines(lines.map((x, j) => (j === k ? { ...x, qty: Math.max(0, Number(e.target.value) || 0) } : x)))} /></td>
            <td><button onClick={() => setLines(lines.filter((_, j) => j !== k))}>✕</button></td></tr>)}</tbody>
        </table></div>
        <p>Позиций: {lines.filter((l) => l.qty > 0).length}, всего {n(total)} шт.{" "}
          <button onClick={save} style={{ fontWeight: 700 }}>Создать черновик</button> <button onClick={onClose}>Отмена</button></p>
      </>}
      {msg && <p>{msg}</p>}
    </div>
  );
}

function ShipmentMode() {
  const [pm] = useState(prevMonth);
  const [from, setFrom] = useState(pm[0]); const [to, setTo] = useState(pm[1]);
  const [preset, setPreset] = useState<"30" | "45" | "custom">("30");
  const [custom, setCustom] = useState(60);
  const [oos, setOos] = useState(true);
  const [only, setOnly] = useState(true);
  const [view, setView] = useState<"wh" | "item">("item");
  const [q, setQ] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [sg, setSg] = useState<Suggest | null>(null);
  const [msg, setMsg] = useState("");
  const [draft, setDraft] = useState<"ff" | "own" | null>(null);
  const target = preset === "custom" ? custom : Number(preset);
  const qs = `?from=${from}&to=${to}&target=${target}&oos=${oos ? 1 : 0}`;
  const load = (f = from, t = to) => { setMsg("Загрузка…"); api<Plan>(`/api/supply-plan?from=${f}&to=${t}&target=${target}&oos=${oos ? 1 : 0}`).then((p) => { setPlan(p); setMsg(""); }).catch((e) => setMsg(e.message)); };
  useEffect(() => { load(); api<Suggest>("/api/supply-plan/suggest").then(setSg).catch(() => undefined); }, []);
  const match = (s: string) => !q || s.toLowerCase().includes(q.toLowerCase());
  const rows = (plan?.rows ?? []).filter((r) => (!only || r.need > 0) && match(r.sku + " " + r.name + " " + r.nmId + " " + r.warehouse));
  const byItem = new Map<string, { sku: string; name: string; nmId: string; sold: number; oos: number; wb: number; transit: number; need: number; ff: number; own: number; deficit: number; perDay: number }>();
  for (const r of plan?.rows ?? []) { const x = byItem.get(r.nmId) ?? { sku: r.sku, name: r.name, nmId: r.nmId, sold: 0, oos: r.oosDays ?? 0, wb: 0, transit: 0, need: 0, ff: 0, own: 0, deficit: 0, perDay: 0 };
    x.sold += r.sold; x.wb += r.wbStock; x.transit += r.transit; x.need += r.need; x.ff += r.fromFf; x.own += r.fromOwn; x.deficit += r.deficit; x.perDay = Math.round((x.perDay + r.perDay) * 100) / 100; byItem.set(r.nmId, x); }
  const items = [...byItem.values()].filter((x) => (!only || x.need > 0) && match(x.sku + " " + x.name + " " + x.nmId)).sort((a, b) => b.need - a.need);
  const draftLines = (src: "ff" | "own"): DraftLine[] => { const ids = new Map((plan?.items ?? []).map((i) => [i.nmId, i]));
    return [...byItem.values()].map((x) => ({ itemId: String(ids.get(x.nmId)?.itemId ?? ""), sku: x.sku, name: x.name, qty: src === "ff" ? x.ff : x.own })).filter((l) => l.itemId && l.qty > 0); };
  return (
    <div>
      <p style={{ color: "#888" }}>Скорость продаж = продажи WB за выбранный период (минус возвраты) ÷ дни, когда товар был в наличии. Рекомендация = продаж в день × целевой запас − остаток WB − в пути. Товар берётся сначала с ФФ, затем с НВРСК.</p>
      {sg && <div style={{ border: "1px solid #cde", background: "#f4f9ff", padding: 8, marginBottom: 8 }}>
        <b>Подсказка периода:</b> продажи в день — 30 дн.: {sg.v30}, 60 дн.: {sg.v60}, 90 дн.: {sg.v90}; дней без товара за 60 дн.: {String(sg.oosShare).replace(".", ",")}%.<br />
        Рекомендуем период <b>{sg.days} дней ({fmtDate(sg.from)}–{fmtDate(sg.to)})</b>: {sg.reason}.{sg.seasonality && <> {sg.seasonality[0].toUpperCase() + sg.seasonality.slice(1)}.</>}{" "}
        <button onClick={() => { setFrom(sg.from); setTo(sg.to); load(sg.from, sg.to); }}>Применить</button>
      </div>}
      <p>
        <label>Продажи с <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>{" "}
        <label>по <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>{" "}
        <button onClick={() => { setFrom(pm[0]); setTo(pm[1]); }}>Прошлый месяц</button>{" "}
        <label>Целевой запас: <select value={preset} onChange={(e) => setPreset(e.target.value as "30")}><option value="30">30 дней</option><option value="45">45 дней</option><option value="custom">свой</option></select></label>{" "}
        {preset === "custom" && <input type="number" min={1} max={365} value={custom} onChange={(e) => setCustom(Number(e.target.value) || 30)} style={{ width: 70 }} />}{" "}
        <label><input type="checkbox" checked={oos} onChange={(e) => setOos(e.target.checked)} /> не учитывать дни без товара</label>{" "}
        <button onClick={() => load()}>Рассчитать</button>{" "}
        <button onClick={() => download("/api/supply-plan/xlsx" + qs, "План поставок.xlsx").catch((e) => setMsg(e.message))}>Выгрузить в Excel</button>
      </p>
      <p>
        <label><input type="radio" checked={view === "item"} onChange={() => setView("item")} /> по товарам</label>{" "}
        <label><input type="radio" checked={view === "wh"} onChange={() => setView("wh")} /> по складам WB</label>{" "}
        <label><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> только где нужна поставка</label>{" "}
        <input placeholder="Поиск: товар, артикул, склад" value={q} onChange={(e) => setQ(e.target.value)} />
      </p>
      {msg && <p>{msg}</p>}
      {plan && <>
        <p>Продажи с {fmtDate(plan.from)} по {fmtDate(plan.to)} ({plan.days} дн.): {n(plan.totals.sold ?? 0)} шт, остаток WB {n(plan.totals.wbStock ?? 0)} шт{plan.oosItems ? `, у ${plan.oosItems} товаров исключены дни без товара` : ""}. Рекомендуется к отгрузке на {plan.target} дн.: <b>{n(plan.totals.need)}</b> шт (с ФФ {n(plan.totals.fromFf)}, с НВРСК {n(plan.totals.fromOwn)}, не хватает {n(plan.totals.deficit)}); в пути на WB {n(plan.totals.transit)} шт.</p>
        <p>
          <button disabled={!plan.totals.fromFf} onClick={() => setDraft("ff")}>Черновик заказа на перемещение с ФФ</button>{" "}
          <button disabled={!plan.totals.fromOwn} onClick={() => setDraft("own")}>Черновик заказа на перемещение с НВРСК</button>
        </p>
        {draft && <DraftEditor key={draft} kind={draft} type="transfer_order" title={`Заказ на перемещение на WB (${draft === "ff" ? "с ФФ" : "с НВРСК"})`}
          initial={draftLines(draft)} onClose={() => setDraft(null)} />}
        {(plan.stockEstimated || plan.salesEstimated) && <p style={{ color: "#a60" }}>WB отдаёт {plan.salesEstimated ? "продажи по РФ одной строкой «Склад WB РФ» и " : ""}остаток без разбивки по складам — по складам они распределены пропорционально принятым поставкам за 180 дней. Итог по товару точный, по складу — оценка.</p>}
        {view === "item" ? <div className="table-wrap"><table>
          <thead><tr>{["Артикул", "Наименование", "Продано", "Дней без товара", "В день", "Остаток WB", "В пути", "Рекомендуется", "С ФФ", "С НВРСК", "Не хватает"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{items.slice(0, 1000).map((x) => <tr key={x.nmId}><td>{x.sku || x.nmId}</td><td>{x.name}</td><td>{n(x.sold)}</td><td>{x.oos || ""}</td><td>{x.perDay}</td><td>{n(x.wb)}</td><td>{n(x.transit)}</td>
            <td><b>{n(x.need)}</b></td><td>{n(x.ff)}</td><td>{n(x.own)}</td><td style={x.deficit ? { color: "#c00" } : undefined}>{n(x.deficit)}</td></tr>)}</tbody>
        </table></div> : <div className="table-wrap"><table>
          <thead><tr>{["Артикул", "Наименование", "Склад WB", "Продано", "В день", "Остаток WB", "В пути", "Запас, дн.", "Рекомендуется", "С ФФ", "С НВРСК", "Не хватает"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{rows.slice(0, 1000).map((r) => (
            <tr key={r.nmId + r.warehouse} style={r.cover !== null && r.cover < plan.target / 2 ? { background: "#fff3f0" } : undefined}>
              <td>{r.sku || r.nmId}</td><td>{r.name}</td><td>{r.warehouse}</td><td>{n(r.sold)}</td><td>{r.perDay}</td><td>{n(r.wbStock)}</td><td>{n(r.transit)}</td>
              <td>{r.cover === null ? "—" : n(r.cover)}</td><td><b>{n(r.need)}</b></td><td>{n(r.fromFf)}</td><td>{n(r.fromOwn)}</td><td style={r.deficit ? { color: "#c00" } : undefined}>{n(r.deficit)}</td>
            </tr>))}</tbody>
        </table></div>}
        <p style={{ color: "#888" }}>Строк: {view === "item" ? items.length : rows.length}</p>
      </>}
    </div>
  );
}

function OrderMode() {
  const [months, setMonths] = useState(3);
  const [cover, setCover] = useState("1,5");
  const [only, setOnly] = useState(true);
  const [q, setQ] = useState("");
  const [o, setO] = useState<Order | null>(null);
  const [msg, setMsg] = useState("");
  const [draft, setDraft] = useState(false);
  const qs = `?months=${months}&cover=${encodeURIComponent(cover.replace(",", "."))}`;
  const load = () => { setMsg("Загрузка…"); api<Order>("/api/order-plan" + qs).then((p) => { setO(p); setMsg(""); }).catch((e) => setMsg(e.message)); };
  useEffect(load, []);
  const rows = (o?.rows ?? []).filter((r) => (!only || r.need > 0) && (!q || (r.sku + " " + r.name + " " + r.nmId).toLowerCase().includes(q.toLowerCase())));
  return (
    <div>
      <p style={{ color: "#888" }}>Средние продажи в месяц за последние полные месяцы (месяц, по которому продаж в системе меньше 80% дней, не учитывается). Весь остаток = WB + в пути на WB + ФФ + НВРСК. Заказать = средн./мес × запас в месяцах − весь остаток.</p>
      <p>
        <label>Месяцев для среднего: <select value={months} onChange={(e) => setMonths(Number(e.target.value))}>{[3, 4, 5, 6].map((m) => <option key={m} value={m}>{m}</option>)}</select></label>{" "}
        <label>Целевой запас, мес.: <input value={cover} onChange={(e) => setCover(e.target.value)} style={{ width: 60 }} /></label>{" "}
        <button onClick={load}>Рассчитать</button>{" "}
        <button onClick={() => download("/api/order-plan/xlsx" + qs, "Заказ поставщику.xlsx").catch((e) => setMsg(e.message))}>Выгрузить в Excel</button>{" "}
        <label><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> только что нужно заказать</label>{" "}
        <input placeholder="Поиск: товар, артикул" value={q} onChange={(e) => setQ(e.target.value)} />
      </p>
      {msg && <p>{msg}</p>}
      {o && <>
        <p>Месяцы: {o.periods.map((m) => monthRu(m.month) + (m.used ? "" : " (не учтён — неполные данные)")).join(", ")}. Продажи в среднем {n(o.totals.avg)} шт/мес, весь остаток {n(o.totals.stock)} шт (WB {n(o.totals.wb)}, в пути {n(o.totals.transit)}, ФФ {n(o.totals.ff)}, НВРСК {n(o.totals.own)}). Заказать на {String(o.cover).replace(".", ",")} мес.: <b>{n(o.totals.need)}</b> шт.</p>
        <p><button disabled={!o.totals.need} onClick={() => setDraft(true)}>Создать черновик «Заказ поставщику»</button></p>
        {draft && <DraftEditor kind="order" type="purchase_order" title="Заказ поставщику" onClose={() => setDraft(false)}
          initial={o.rows.filter((r) => r.need > 0 && r.itemId).map((r) => ({ itemId: r.itemId!, sku: r.sku, name: r.name, qty: r.need }))} />}
        <div className="table-wrap"><table>
          <thead><tr>{["Артикул", "Наименование", ...o.periods.map((m) => monthRu(m.month)), "Средн./мес", "Тренд", "WB", "В пути", "ФФ", "НВРСК", "Всего", "Запас, мес", "Заказать"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{rows.slice(0, 1000).map((r) => <tr key={r.nmId}>
            <td>{r.sku || r.nmId}</td><td>{r.name}</td>{r.months.map((m) => <td key={m.month}>{n(m.sold)}</td>)}<td>{String(r.avg).replace(".", ",")}</td>
            <td style={{ color: r.trend === null ? undefined : r.trend > 15 ? "#080" : r.trend < -15 ? "#c00" : undefined }}>{r.trend === null ? "—" : (r.trend > 0 ? "↑ +" : r.trend < 0 ? "↓ " : "") + r.trend + "%"}</td>
            <td>{n(r.wb)}</td><td>{n(r.transit)}</td><td>{n(r.ff)}</td><td>{n(r.own)}</td><td>{n(r.stock)}</td><td>{r.coverMonths === null ? "—" : String(r.coverMonths).replace(".", ",")}</td><td><b>{n(r.need)}</b></td>
          </tr>)}</tbody>
        </table></div>
        <p style={{ color: "#888" }}>Строк: {rows.length}. Тренд — последний месяц к среднему.</p>
      </>}
    </div>
  );
}
