import { Fragment, useEffect, useState } from "react";
import { api, download } from "./api";
import { fmtDate } from "./fmt";

type Line = { barcode: string; sku: string; nmId: string; shipped: number; accepted: number; diff: number };
type Row = { supplyId: string; date: string; warehouse: string; status: string; channel: "ff" | "own"; basis: string; done: boolean; noData?: boolean; shipped: number; accepted: number; diff: number; lines: Line[] };
type Data = { rows: Row[]; items: { barcode: string; sku: string; shipped: number; accepted: number; diff: number; supplies: number }[];
  totals: { supplies: number; done: number; shipped: number; accepted: number; shortSupplies: number; shortQty: number; overQty: number; noData?: number } };
const BASIS: Record<string, string> = { ff: "документы ФФ", sheet: "таблица «Отгрузки»", plan: "план WB" };
const iso = (d: Date) => d.toISOString().slice(0, 10);
const red = { color: "#c62828", fontWeight: 600 } as const;

export function AcceptancePage() {
  const [from, setFrom] = useState(iso(new Date(Date.now() - 90 * 864e5)));
  const [to, setTo] = useState(iso(new Date()));
  const [channel, setChannel] = useState("");
  const [onlyShort, setOnlyShort] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const qs = `from=${from}&to=${to}&channel=${channel}`;
  const load = () => { setErr(""); api<Data>(`/api/acceptance?${qs}`).then(setData).catch((e) => setErr(e.message)); };
  useEffect(load, []);
  const rows = (data?.rows ?? []).filter((r) => !onlyShort || (r.done && r.diff < 0));
  const t = data?.totals;
  return (
    <div className="page">
      <h2>Приёмка WB</h2>
      <p style={{ color: "#666" }}>Сравнение отгруженного (документы ФФ для поставок с фулфилмента, таблица «Отгрузки» для своих) с принятым WB. Данные из последней загрузки поставок — новых запросов к WB не делается.</p>
      <div className="filters">
        <label>С <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>{" "}
        <label>по <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>{" "}
        <select value={channel} onChange={(e) => setChannel(e.target.value)}><option value="">Все каналы</option><option value="own">Свои (НВРСК)</option><option value="ff">ФФ</option></select>{" "}
        <button onClick={load}>Показать</button>{" "}
        <button onClick={() => download(`/api/acceptance/xlsx?${qs}`, "Приёмка WB.xlsx").catch((e) => setErr(e.message))}>Выгрузить в Excel</button>{" "}
        <label><input type="checkbox" checked={onlyShort} onChange={(e) => setOnlyShort(e.target.checked)} /> только недостачи</label>
      </div>
      {err && <p style={red}>{err}</p>}
      {t && <p>Поставок: {t.supplies} (принято {t.done}) · отгружено {t.shipped} шт · принято WB {t.accepted} шт · <span style={red}>недостача {t.shortQty} шт в {t.shortSupplies} поставках</span> · излишек {t.overQty} шт{t.noData ? ` · без данных приёмки от WB: ${t.noData} поставок (не считаются недостачей)` : ""}</p>}
      <div className="table-wrap"><table className="table"><thead><tr><th>Поставка</th><th>Дата</th><th>Склад WB</th><th>Канал</th><th>Отгружено по</th><th>Отгружено</th><th>Принято</th><th>Расхождение</th><th>Статус</th></tr></thead>
        <tbody>{rows.map((r) => (
          <Fragment key={r.supplyId}>
            <tr onClick={() => setOpen(open === r.supplyId ? null : r.supplyId)} style={{ cursor: "pointer", background: r.done && r.diff < 0 ? "#ffebee" : undefined }}>
              <td data-label="Поставка">{open === r.supplyId ? "▾" : "▸"} {r.supplyId}</td><td data-label="Дата">{fmtDate(r.date)}</td><td data-label="Склад WB">{r.warehouse || "—"}</td>
              <td data-label="Канал">{r.channel === "ff" ? "ФФ" : "Свои"}</td><td data-label="Отгружено по">{BASIS[r.basis]}</td><td data-label="Отгружено">{r.shipped}</td><td data-label="Принято">{r.accepted}</td>
              <td data-label="Расхождение" style={r.diff < 0 ? red : undefined}>{r.diff > 0 ? "+" : ""}{r.diff}</td><td data-label="Статус">{r.noData ? "WB не дал данных приёмки" : r.done ? "принята" : "в процессе"}</td></tr>
            {open === r.supplyId && r.lines.map((l) => (
              <tr key={l.barcode} style={{ background: "#fafafa" }}><td colSpan={3} data-label="Товар">&nbsp;&nbsp;{l.sku || "—"} <small style={{ color: "#888" }}>{l.barcode}</small></td><td colSpan={2}></td>
                <td data-label="Отгружено">{l.shipped}</td><td data-label="Принято">{l.accepted}</td><td data-label="Расхождение" style={l.diff < 0 ? red : undefined}>{l.diff > 0 ? "+" : ""}{l.diff}</td><td></td></tr>))}
          </Fragment>))}</tbody></table></div>
      {!!data?.items.length && <>
        <h3>Недостачи по товарам (принятые поставки за период)</h3>
        <div className="table-wrap"><table className="table"><thead><tr><th>Артикул</th><th>Штрихкод</th><th>Отгружено</th><th>Принято</th><th>Недостача</th><th>Поставок с недостачей</th></tr></thead>
          <tbody>{data.items.map((i) => <tr key={i.barcode}><td data-label="Артикул">{i.sku || "—"}</td><td data-label="Штрихкод">{i.barcode}</td><td data-label="Отгружено">{i.shipped}</td><td data-label="Принято">{i.accepted}</td><td data-label="Недостача" style={red}>{i.diff}</td><td data-label="Поставок">{i.supplies}</td></tr>)}</tbody></table></div>
      </>}
    </div>
  );
}
