import { useEffect, useState } from "react";
import { api, download } from "./api";
import { fmtDate } from "./fmt";

type Row = { nmId: string; sku: string; name: string; warehouse: string; sold: number; perDay: number; wbStock: number; transit: number; cover: number | null; need: number; fromFf: number; fromOwn: number; deficit: number };
type Plan = { days: number; target: number; from: string; to: string; stockEstimated: boolean; salesEstimated?: boolean; rows: Row[]; totals: { need: number; fromFf: number; fromOwn: number; deficit: number; transit: number; sold?: number; wbStock?: number } };
const n = (v: number) => v.toLocaleString("ru-RU");

export function SupplyPlanPage() {
  const [days, setDays] = useState(30);
  const [target, setTarget] = useState(30);
  const [only, setOnly] = useState(true);
  const [q, setQ] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [msg, setMsg] = useState("");
  const qs = `?days=${days}&target=${target}`;
  const load = () => { setMsg("Загрузка…"); api<Plan>("/api/supply-plan" + qs).then((p) => { setPlan(p); setMsg(""); }).catch((e) => setMsg(e.message)); };
  useEffect(load, []);
  const rows = (plan?.rows ?? []).filter((r) => (!only || r.need > 0) && (!q || (r.sku + " " + r.name + " " + r.nmId + " " + r.warehouse).toLowerCase().includes(q.toLowerCase())));
  return (
    <div>
      <h1>Планирование поставок WB</h1>
      <p style={{ color: "#888" }}>Скорость продаж считается по продажам WB за выбранный период (минус возвраты) по каждому складу. Рекомендация = продаж в день × целевой запас − остаток WB − в пути.
        Товар берётся сначала с ФФ, затем с НВРСК; склады с наименьшим запасом получают товар первыми.</p>
      <p>
        <label>Период продаж: <select value={days} onChange={(e) => setDays(Number(e.target.value))}>{[7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>{d} дней</option>)}</select></label>{" "}
        <label>Целевой запас, дней: <input type="number" min={1} max={365} value={target} onChange={(e) => setTarget(Number(e.target.value) || 30)} style={{ width: 70 }} /></label>{" "}
        <button onClick={load}>Рассчитать</button>{" "}
        <button onClick={() => download("/api/supply-plan/xlsx" + qs, "План поставок.xlsx").catch((e) => setMsg(e.message))}>Выгрузить в Excel</button>{" "}
        <label><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> только где нужна поставка</label>{" "}
        <input placeholder="Поиск: товар, артикул, склад" value={q} onChange={(e) => setQ(e.target.value)} />
      </p>
      {msg && <p>{msg}</p>}
      {plan && <>
        <p>Продажи с {fmtDate(plan.from)} по {fmtDate(plan.to)}: {n(plan.totals.sold ?? 0)} шт, остаток WB {n(plan.totals.wbStock ?? 0)} шт. Рекомендуется к отгрузке: <b>{n(plan.totals.need)}</b> шт (с ФФ {n(plan.totals.fromFf)}, с НВРСК {n(plan.totals.fromOwn)}, не хватает {n(plan.totals.deficit)}); в пути на WB {n(plan.totals.transit)} шт.</p>
        {(plan.stockEstimated || plan.salesEstimated) && <p style={{ color: "#a60" }}>WB отдаёт {plan.salesEstimated ? "продажи по РФ одной строкой «Склад WB РФ» и " : ""}остаток без разбивки по складам — по складам они распределены пропорционально принятым поставкам за 180 дней. Итог по товару точный, по складу — оценка.</p>}
        <div className="table-wrap"><table>
          <thead><tr>{["Артикул", "Наименование", "Склад WB", "Продано", "В день", "Остаток WB", "В пути", "Запас, дн.", "Рекомендуется", "С ФФ", "С НВРСК", "Не хватает"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{rows.slice(0, 1000).map((r) => (
            <tr key={r.nmId + r.warehouse} style={r.cover !== null && r.cover < plan.target / 2 ? { background: "#fff3f0" } : undefined}>
              <td>{r.sku || r.nmId}</td><td>{r.name}</td><td>{r.warehouse}</td><td>{n(r.sold)}</td><td>{r.perDay}</td><td>{n(r.wbStock)}</td><td>{n(r.transit)}</td>
              <td>{r.cover === null ? "—" : n(r.cover)}</td><td><b>{n(r.need)}</b></td><td>{n(r.fromFf)}</td><td>{n(r.fromOwn)}</td><td style={r.deficit ? { color: "#c00" } : undefined}>{n(r.deficit)}</td>
            </tr>))}</tbody>
        </table></div>
        <p style={{ color: "#888" }}>Строк: {rows.length}</p>
      </>}
    </div>
  );
}
