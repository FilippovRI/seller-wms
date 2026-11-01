import { useEffect, useState } from "react";
import { api } from "./api";
import { fmtDate } from "./fmt";

type R = { itemId: string; sku: string; name: string; sentDocs: number; sentManual: number; ffAccepted: number; ffPlan: number; ffShipped: number; wbAccepted: number; diffAccept: number; diffWb: number; note: string; ffTransfers: number; ffReturns: number; pickup: number; ffStock: number; realReceipts: number; identity: number; manualMonths: Record<string, number>; ffMonths: Record<string, number> };
type S = { ffId: number; date: string; wbSupplyId: string; wbWarehouse: string; ffStatus: string; found: boolean; wbStatus: string; ffQty: number; wbQty: number; diff: number; lines: { sku: string; barcode: string; ff: number; wb: number }[] };
const n = (v: number) => (Number.isFinite(v) ? v.toLocaleString("ru-RU") : "—");
const d = (v: number) => <b style={{ color: v === 0 ? "inherit" : v < 0 ? "#c62828" : "#2e7d32" }}>{v > 0 ? "+" : ""}{n(v)}</b>;

export function FfReconcilePage() {
  const [data, setData] = useState<{ incomesAt: string; rows: R[]; supplies: S[] } | null>(null);
  const [err, setErr] = useState("");
  const [onlyDiff, setOnlyDiff] = useState(true);
  const load = () => api<{ incomesAt: string; rows: R[]; supplies: S[] }>("/api/ff-reconcile").then(setData).catch((e) => setErr(String(e.message ?? e)));
  useEffect(() => { load(); }, []);
  const refresh = () => api("/api/history/ff-incomes", { method: "POST" }).then(() => setErr("Загрузка приёмок ФФ запущена — обновите страницу через минуту")).catch((e) => setErr(String(e.message ?? e)));
  if (!data) return <div>{err || "Загрузка…"}</div>;
  const sup = onlyDiff ? data.supplies.filter((s) => s.diff !== 0 || !s.found) : data.supplies;
  return (
    <div>
      <h2>Сверка с фулфилментом</h2>
      <p>Приёмки ФФ загружены: {data.incomesAt ? fmtDate(data.incomesAt) : "нет"} <button onClick={refresh}>Загрузить приёмки ФФ</button> {err}</p>
      <h3>Мы отправили на ФФ ↔ ФФ принял</h3>
      <table className="table">
        <thead><tr><th>Артикул</th><th>Наименование</th><th>Отправлено (документы)</th><th>Отправлено (ручной учёт)</th><th>ФФ план</th><th>ФФ принял</th><th>Расхождение</th><th>ФФ отгрузил на WB</th><th>WB принял</th><th>Расхождение</th><th></th></tr></thead>
        <tbody>{data.rows.map((r) => (
          <tr key={r.itemId} style={r.note ? { background: "#fff8e1" } : undefined}>
            <td>{r.sku}</td><td>{r.name}</td><td>{n(r.sentDocs)}</td><td>{n(r.sentManual)}</td><td>{n(r.ffPlan)}</td><td>{n(r.ffAccepted)}</td><td>{d(r.diffAccept)}</td>
            <td>{n(r.ffShipped)}</td><td>{n(r.wbAccepted)}</td><td>{d(r.diffWb)}</td><td>{r.note}</td>
          </tr>))}</tbody>
      </table>
      <h3>Баланс ФФ по товарам</h3>
      <p>Приёмки ФФ включают повторное оприходование при внутренних перемещениях ФБО→ФБС, поэтому «реально принято» = принято − перемещения. Невязка = принято − перемещения − возвраты − отгружено на WB − самовывоз − остаток ФФ сейчас (должна быть около 0).</p>
      <table className="table">
        <thead><tr><th>Артикул</th><th>Ручной учёт: поступления</th><th>ФФ принял</th><th>Перемещения ФФ</th><th>Реально принято</th><th>Разница с ручным</th><th>На WB</th><th>Самовывоз</th><th>Возвраты</th><th>Остаток ФФ</th><th>Невязка</th><th>По месяцам: ручной / ФФ</th></tr></thead>
        <tbody>{data.rows.filter((r) => r.sentManual || r.ffAccepted).map((r) => {
          const months = [...new Set([...Object.keys(r.ffMonths)])].sort();
          return (
          <tr key={r.itemId}>
            <td>{r.sku}</td><td>{n(r.sentManual)}</td><td>{n(r.ffAccepted)}</td><td>{n(r.ffTransfers)}</td><td>{n(r.realReceipts)}</td><td>{d(r.realReceipts - r.sentManual)}</td>
            <td>{n(r.ffShipped)}</td><td>{n(r.pickup)}</td><td>{n(r.ffReturns)}</td><td>{n(r.ffStock)}</td><td>{d(r.identity)}</td>
            <td style={{ fontSize: 12 }}>{Object.entries(r.manualMonths).map(([k, v]) => <div key={k}>ручн. {k}: {n(v)}</div>)}{months.map((k) => <div key={k}>ФФ {k.slice(5)}.{k.slice(0, 4)}: {n(r.ffMonths[k])}</div>)}</td>
          </tr>); })}</tbody>
      </table>
      <h3>ФФ отгрузил на WB ↔ WB принял (по поставкам)</h3>
      <label><input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} /> только с расхождениями</label>
      <table className="table">
        <thead><tr><th>Дата</th><th>Отгрузка ФФ</th><th>Поставка WB</th><th>Склад WB</th><th>Отгружено ФФ</th><th>Принято WB</th><th>Расхождение</th><th>Детали</th></tr></thead>
        <tbody>{sup.map((s) => (
          <tr key={s.ffId}>
            <td>{fmtDate(s.date)}</td><td>{s.ffId}</td><td>{s.wbSupplyId}{s.found ? "" : " (не найдена в WB)"}</td><td>{s.wbWarehouse}</td><td>{n(s.ffQty)}</td><td>{n(s.wbQty)}</td><td>{d(s.diff)}</td>
            <td>{s.lines.map((l) => <div key={l.barcode}>{l.sku}: ФФ {n(l.ff)} / WB {n(l.wb)}</div>)}</td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}
