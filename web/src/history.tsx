import { useEffect, useState } from "react";
import { api, useData } from "./api";
import { fmtDate, daysAgo, isoDay } from "./fmt";
import { inPeriod, PeriodPicker, type Period } from "./period";
import { FbsBox } from "./fbs";
import { useSession } from "./session";

type Job = { running: boolean; progress: string; error: string; at: string };
type R = Record<string, string | number | undefined>;
interface H { jobs: Record<string, Job>; ff: { at?: string; rows: R[] }; supplies: { at?: string; rows: R[] }; weeks: { at?: string; rows: R[] } }
const n = (v: unknown) => Number(v || 0).toLocaleString("ru-RU", { maximumFractionDigits: 0 });
const d = (v: unknown) => fmtDate(v);

function Table({ head, rows, total }: { head: string[]; rows: (string | number)[][]; total?: (string | number)[] }) {
  return (
    <div style={{ maxHeight: 420, overflow: "auto" }}>
      <table className="table"><thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} style={{ textAlign: typeof c === "number" ? "right" : undefined }}>{typeof c === "number" ? n(c) : c}</td>)}</tr>)}
          {total ? <tr style={{ fontWeight: 600 }}>{total.map((c, j) => <td key={j} style={{ textAlign: typeof c === "number" ? "right" : undefined }}>{typeof c === "number" ? n(c) : c}</td>)}</tr> : null}</tbody>
      </table>
    </div>
  );
}

function BackupBox() {
  const b = useData<{ last: { at: string; name: string; error: string } | null; list: string[] }>("/api/backup");
  const [busy, setBusy] = useState(false);
  const [m, setM] = useState("");
  async function go() {
    setBusy(true); setM("");
    try { await api("/api/backup", { method: "POST", body: "{}" }); setM("\u0413\u043e\u0442\u043e\u0432\u043e"); b.reload(); } catch (e) { setM(e instanceof Error ? e.message : "\u041e\u0448\u0438\u0431\u043a\u0430"); } finally { setBusy(false); }
  }
  const last = b.data?.last;
  return (
    <div style={{ margin: "8px 0", padding: 8, border: "1px solid #ddd", borderRadius: 6 }}>
      <b>{"\u0420\u0435\u0437\u0435\u0440\u0432\u043d\u0430\u044f \u043a\u043e\u043f\u0438\u044f"}</b>{" (\u0431\u0430\u0437\u0430 \u0438 data/*.json, \u0435\u0436\u0435\u0434\u043d\u0435\u0432\u043d\u043e \u0432 03:00 \u041c\u0421\u041a, \u0445\u0440\u0430\u043d\u0438\u0442\u0441\u044f 14 \u043a\u043e\u043f\u0438\u0439): "}
      {last ? (last.error ? "\u043e\u0448\u0438\u0431\u043a\u0430: " + last.error : "\u043f\u043e\u0441\u043b\u0435\u0434\u043d\u044f\u044f " + new Date(last.at).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })) : "\u0435\u0449\u0451 \u043d\u0435 \u0434\u0435\u043b\u0430\u043b\u0430\u0441\u044c"}
      {" \u00b7 \u043a\u043e\u043f\u0438\u0439: "}{b.data?.list.length ?? 0}{" "}
      <button disabled={busy} onClick={go}>{busy ? "\u041a\u043e\u043f\u0438\u0440\u0443\u044e\u2026" : "\u0421\u0434\u0435\u043b\u0430\u0442\u044c \u043a\u043e\u043f\u0438\u044e \u0441\u0435\u0439\u0447\u0430\u0441"}</button> <small>{m}</small>
    </div>
  );
}

export function HistoryPage() {
  const h = useData<H>("/api/history");
  const [msg, setMsg] = useState("");
  const running = Object.values(h.data?.jobs ?? {}).some((j) => j.running);
  useEffect(() => { if (!running) return; const t = setInterval(() => h.reload(), 5000); return () => clearInterval(t); }, [running]);
  async function run(path: string, body?: object) {
    setMsg("");
    try { await api(path, { method: "POST", body: body ? JSON.stringify(body) : undefined }); h.reload(); } catch (e) { setMsg(e instanceof Error ? e.message : "Ошибка"); }
  }
  const job = (k: string) => { const j = h.data?.jobs[k]; return j ? (j.running ? "Идёт загрузка: " + j.progress : j.error ? "Ошибка: " + j.error : j.progress) : ""; };
  const [p, setP] = useState<Period>({ from: daysAgo(91), to: isoDay(new Date()) });
  const data = h.data;
  const sup = (data?.supplies.rows ?? []).filter((r) => inPeriod(p, r.createDate));
  const ff = (data?.ff.rows ?? []).filter((r) => inPeriod(p, r.date));
  const weeks = (data?.weeks.rows ?? []).filter((r) => inPeriod(p, r.to));
  const isManager = useSession()?.role === "manager";
  const cut = <T,>(m: T[]): T[] => (isManager ? m.slice(0, 4) : m);
  const tot = (rows: R[], k: string) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  return (
    <div>
      <h1>История отгрузок и отчёты WB</h1>
      <p style={{ color: "#888" }}>Загрузки идут в фоне и соблюдают лимиты WB, отчёты WB могут грузиться несколько минут. {msg}</p>
      <PeriodPicker value={p} onChange={setP} />
      {!isManager && <BackupBox />}
      <FbsBox />

      <h2>Поставки WB</h2>
      <button onClick={() => run("/api/history/wb-supplies")}>Загрузить поставки WB</button> <small>{job("sup")}</small>
      <Table head={["Создана", "Поставка", "Склад WB", "Статус", "Источник", "Шт", "Принято", "Принята"]}
        total={["Итого", sup.length + " шт.", "", "", "", tot(sup, "qty"), tot(sup, "accepted"), ""]}
        rows={sup.map((r) => [d(r.createDate), String(r.supplyId || r.preorderId), String(r.warehouse || "—"), String(r.statusName ?? r.status), r.source === "ff" ? "Фулфилмент" : "Наш склад", Number(r.qty), Number(r.accepted), d(r.factDate)])} />

      <h2>Отгрузки фулфилмента</h2>
      <button onClick={() => run("/api/history/ff-shipments")}>Загрузить отгрузки фулфилмента</button> <small>{job("ff")}</small>
      <Table head={["Дата", "Отгружена", "Склад WB", "Поставка WB", "Статус", "Коробов", "Шт"]}
        total={["Итого", ff.length + " шт.", "", "", "", tot(ff, "boxes"), tot(ff, "qty")]}
        rows={ff.map((r) => [d(r.date), d(r.shipped), String(r.wbWarehouse || "—"), String(r.wbSupplyId), String(r.status), Number(r.boxes), Number(r.qty)])} />

      <h2>Отчёты о реализации</h2>
      <button onClick={() => run("/api/history/wb-daily")}>Заказы, продажи и остатки WB (ежедневно 06:00 МСК)</button> <small>{job("daily")}</small><br />
{!isManager && <><button onClick={() => run("/api/history/wb-realization")}>Загрузить отчёты WB о реализации</button> <small>{job("rr")}</small></>}
{!isManager && <> <button disabled={running} title="Догружает отчёты с начала прошлого месяца и добавляет к уже загруженным" onClick={() => run("/api/history/wb-realization", { recent: true })}>Догрузить последние отчёты</button></>}
      <Table head={cut(["Период", "Отчёт", "Продажи, шт", "Возвраты, шт", "К перечислению", "Логистика", "Хранение", "Штрафы", "Удержания", "Приёмка", "Итого"])}
        total={cut(["Итого", weeks.length + " отч.", ...["sales", "returns", "pay", "delivery", "storage", "penalty", "deduction", "acceptance", "total"].map((k) => tot(weeks, k))])}
        rows={weeks.map((r) => cut([d(r.from) + " – " + d(r.to), String(r.report), Number(r.sales), Number(r.returns), Number(r.pay), Number(r.delivery), Number(r.storage), Number(r.penalty), Number(r.deduction), Number(r.acceptance), Number(r.total)]))} />
    </div>
  );
}
