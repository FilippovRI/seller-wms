import { useEffect, useState } from "react";
import { api } from "./api";
import { fmtDateTime } from "./fmt";

interface Run { id: string; job: string; trigger: string; status: string; startedAt: string; finishedAt?: string | null; durationMs?: number | null; result?: string | null }
interface Entry { ts: string; level: string; event: string; [k: string]: unknown }
interface J { runs: Run[]; last: Record<string, Run>; entries: Entry[] }
const JOBS: Record<string, string> = { fbs: "FBS (сборочные задания)", daily: "Ежедневная загрузка WB", wb_daily: "Ежедневная загрузка WB", rr: "Отчёт реализации WB", backup: "Резервная копия", backup_verify: "Проверка резервной копии", monitor: "Мониторинг", celicom_stocks: "Остатки Селиком" };

export function JournalPage() {
  const [f, setF] = useState({ job: "", status: "", level: "", q: "", days: "1" });
  const [d, setD] = useState<J | null>(null);
  const [msg, setMsg] = useState("");
  const load = async () => {
    const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    try { setD(await api<J>("/api/admin/journal?" + p)); setMsg(""); } catch (e) { setMsg(e instanceof Error ? e.message : "Ошибка"); }
  };
  useEffect(() => { void load(); }, []);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <section>
      <h1>Журнал</h1>
      <p><small>Запуски фоновых задач и события из логов (logs/app-ГГГГ-ММ-ДД.log, хранятся 30 дней). Секреты в логах маскируются.</small></p>
      {msg ? <p>{msg}</p> : null}
      <h2>Последний запуск задач</h2>
      <table><thead><tr><th>Задача</th><th>Статус</th><th>Начало</th><th>Длит., с</th><th>Результат</th></tr></thead>
        <tbody>{Object.values(d?.last ?? {}).map((r) => <tr key={r.id}><td>{JOBS[r.job] ?? r.job}</td><td>{r.status === "error" ? <b>ошибка</b> : r.status === "running" ? "выполняется" : "ок"}</td><td>{fmtDateTime(r.startedAt)}</td><td>{r.durationMs != null ? (r.durationMs / 1000).toFixed(1) : ""}</td><td><small>{r.result}</small></td></tr>)}</tbody></table>
      <h2>Фильтр</h2>
      <p>
        <select value={f.job} onChange={set("job")}><option value="">Все задачи</option>{Object.entries(JOBS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>{" "}
        <select value={f.status} onChange={set("status")}><option value="">Любой статус</option><option value="ok">ок</option><option value="error">ошибка</option><option value="running">выполняется</option></select>{" "}
        <select value={f.level} onChange={set("level")}><option value="">warn и error</option><option value="info">все (info)</option><option value="warn">warn</option><option value="error">error</option></select>{" "}
        <select value={f.days} onChange={set("days")}><option value="1">Сегодня</option><option value="3">3 дня</option><option value="7">7 дней</option><option value="30">30 дней</option></select>{" "}
        <input placeholder="Поиск" value={f.q} onChange={set("q")} />{" "}
        <button onClick={() => void load()}>Показать</button>
      </p>
      <h2>Запуски</h2>
      <table><thead><tr><th>Задача</th><th>Запуск</th><th>Статус</th><th>Начало</th><th>Длит., с</th><th>Результат</th></tr></thead>
        <tbody>{(d?.runs ?? []).map((r) => <tr key={r.id}><td>{JOBS[r.job] ?? r.job}</td><td>{r.trigger === "schedule" ? "по расписанию" : "вручную"}</td><td>{r.status}</td><td>{fmtDateTime(r.startedAt)}</td><td>{r.durationMs != null ? (r.durationMs / 1000).toFixed(1) : ""}</td><td><small>{r.result}</small></td></tr>)}</tbody></table>
      <h2>События</h2>
      <table><thead><tr><th>Время</th><th>Уровень</th><th>Событие</th><th>Подробности</th></tr></thead>
        <tbody>{(d?.entries ?? []).map((e, i) => { const { ts, level, event, ...rest } = e; return <tr key={i}><td>{fmtDateTime(ts)}</td><td>{level === "error" ? <b>{level}</b> : level}</td><td>{event}</td><td><small>{JSON.stringify(rest)}</small></td></tr>; })}</tbody></table>
    </section>
  );
}
