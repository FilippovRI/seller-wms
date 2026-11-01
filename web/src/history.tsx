import { useEffect, useState } from "react";
import { api, useData } from "./api";

type Job = { running: boolean; progress: string; error: string; at: string };
type R = Record<string, string | number | undefined>;
interface H { jobs: Record<string, Job>; ff: { at?: string; rows: R[] }; supplies: { at?: string; rows: R[] }; weeks: { at?: string; rows: R[] } }
const n = (v: unknown) => Number(v || 0).toLocaleString("ru-RU", { maximumFractionDigits: 0 });
const d = (v: unknown) => String(v || "").slice(0, 10);

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div style={{ maxHeight: 420, overflow: "auto" }}>
      <table className="table"><thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} style={{ textAlign: typeof c === "number" ? "right" : undefined }}>{typeof c === "number" ? n(c) : c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function HistoryPage() {
  const h = useData<H>("/api/history");
  const [msg, setMsg] = useState("");
  const running = Object.values(h.data?.jobs ?? {}).some((j) => j.running);
  useEffect(() => { if (!running) return; const t = setInterval(() => h.reload(), 5000); return () => clearInterval(t); }, [running]);
  async function run(path: string) {
    setMsg("");
    try { await api(path, { method: "POST" }); h.reload(); } catch (e) { setMsg(e instanceof Error ? e.message : "Ошибка"); }
  }
  const job = (k: string) => { const j = h.data?.jobs[k]; return j ? (j.running ? "Идёт загрузка: " + j.progress : j.error ? "Ошибка: " + j.error : j.progress) : ""; };
  const data = h.data;
  return (
    <div>
      <h1>История отгрузок и отчёты WB</h1>
      <p style={{ color: "#888" }}>Загрузки идут в фоне и соблюдают лимиты WB, отчёты WB могут грузиться несколько минут. {msg}</p>

      <h2>Поставки WB</h2>
      <button onClick={() => run("/api/history/wb-supplies")}>Загрузить поставки WB</button> <small>{job("sup")}</small>
      <Table head={["Создана", "Поставка", "Склад WB", "Статус", "Источник", "Шт", "Принято", "Принята"]}
        rows={(data?.supplies.rows ?? []).map((r) => [d(r.createDate), String(r.supplyId || r.preorderId), String(r.warehouse), String(r.status), r.source === "ff" ? "Фулфилмент" : "Наш склад", Number(r.qty), Number(r.accepted), d(r.factDate)])} />

      <h2>Отгрузки фулфилмента</h2>
      <button onClick={() => run("/api/history/ff-shipments")}>Загрузить отгрузки фулфилмента</button> <small>{job("ff")}</small>
      <Table head={["Дата", "Отгружена", "Склад WB", "Поставка WB", "Статус", "Коробов", "Шт"]}
        rows={(data?.ff.rows ?? []).map((r) => [d(r.date), d(r.shipped), String(r.wbWarehouse), String(r.wbSupplyId), String(r.status), Number(r.boxes), Number(r.qty)])} />

      <h2>Отчёты о реализации</h2>
      <button onClick={() => run("/api/history/wb-realization")}>Загрузить отчёты WB о реализации</button> <small>{job("rr")}</small>
      <Table head={["Период", "Отчёт", "Продажи, шт", "Возвраты, шт", "К перечислению", "Логистика", "Хранение", "Штрафы", "Удержания", "Приёмка", "Итого"]}
        rows={(data?.weeks.rows ?? []).map((r) => [d(r.from) + " – " + d(r.to), String(r.report), Number(r.sales), Number(r.returns), Number(r.pay), Number(r.delivery), Number(r.storage), Number(r.penalty), Number(r.deduction), Number(r.acceptance), Number(r.total)])} />
    </div>
  );
}
