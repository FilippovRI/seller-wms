import { useEffect, useState, type ReactNode } from "react";
import { api, useData } from "./api";
import { daysAgo, fmtDate, isoDay } from "./fmt";
import { withExpense, type ExpenseRow } from "./money-state";

type Cat = "fulfillment" | "logistics" | "purchase" | "other";
interface Item { itemId: string | null; nmId: string; sku: string; name: string; sold: number; returned: number; revenue: number; pay: number; fees: number; logistics: number; storage: number; other: number; costPrice: number | null; cost: number; profit: number; ffShare: number | null; soldOwn: number | null; soldFf: number | null; revenueOwn: number | null; revenueFf: number | null }
interface M {
  rrAt: string | null; categories: Record<Cat, string>;
  payouts: { report: number; from: string; to: string; sales: number; returns: number; pay: number; delivery: number; storage: number; penalty: number; deduction: number; acceptance: number; total: number }[];
  payoutTotal: number; expenses: { id: string; date: string; category: Cat; amount: number; comment: string }[]; expByCat: Partial<Record<Cat, number>>; expTotal: number;
  channels?: { ownQty: number; ffQty: number; unknownQty: number; ownRevenue: number; ffRevenue: number; unknownRevenue: number }; items: Item[]; totals: Record<string, number>; costs: { itemId: string; sku: string; name: string; cost: number | null }[];
}
const n = (v: unknown) => { const x = Number(v); return v === null || v === undefined || !Number.isFinite(x) ? "—" : x.toLocaleString("ru-RU", { maximumFractionDigits: 2 }); };
const R = { textAlign: "right" as const };

function MoneyData({ onLock }: { onLock: () => void }) {
  const [from, setFrom] = useState(daysAgo(30));
  const [to, setTo] = useState(isoDay(new Date()));
  const [m, setM] = useState<M | null>(null);
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<"profit" | "payouts" | "expenses" | "cost">("profit");
  const [e, setE] = useState({ date: isoDay(new Date()), category: "fulfillment" as Cat, amount: "", comment: "" });
  const [cost, setCost] = useState<Record<string, string>>({});
  const load = async () => { try { setErr(""); setM(await api<M>(`/api/money?from=${from}&to=${to}`)); } catch (x) { setErr(x instanceof Error ? x.message : "Ошибка"); } };
  useEffect(() => { void load(); }, [from, to]);
  const act = async (f: () => Promise<unknown>) => { try { await f(); await load(); } catch (x) { setErr(x instanceof Error ? x.message : "Ошибка"); } };
  return (
    <section>
      <h1>Деньги</h1>
      <button onClick={onLock} style={{ float: "right" }}>{"\u0417\u0430\u0431\u043b\u043e\u043a\u0438\u0440\u043e\u0432\u0430\u0442\u044c"}</button>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        Период: <input type="date" value={from} onChange={(x) => setFrom(x.target.value)} /> — <input type="date" value={to} onChange={(x) => setTo(x.target.value)} />
        {(["profit", "payouts", "expenses", "cost"] as const).map((t) => <button key={t} onClick={() => setTab(t)} style={{ fontWeight: tab === t ? 700 : 400 }}>{{ profit: "Прибыль по товарам", payouts: "Выплаты WB", expenses: "Расходы", cost: "Себестоимость" }[t]}</button>)}
      </div>
      {err ? <p style={{ color: "#c00" }}>{err}</p> : null}
      {m ? (
        <>
          <p>
            Выручка: <b>{n(m.totals.revenue)}</b> ₽ · К выплате WB: <b>{n(m.totals.pay)}</b> · Комиссия WB: {n(m.totals.fees)} · Логистика: {n(m.totals.logistics)} · Хранение: {n(m.totals.storage)} · Прочие удержания: {n(m.totals.other)} · Себестоимость: {n(m.totals.cost)} · <b>Прибыль по товарам: {n(m.totals.profit)}</b> · Расходы: {n(m.expTotal)} · <b>Итого после расходов (без закупки): {n(m.totals.net)}</b>
            <br /><small>Отчёт реализации загружен: {m.rrAt ? fmtDate(m.rrAt) : "нет"}. Прибыль = к выплате − логистика − хранение − удержания − себестоимость × (продано − возвраты).</small>
          </p>
          {m.channels ? <p>{"\u041f\u0440\u043e\u0434\u0430\u0436\u0438 \u043f\u043e \u043a\u0430\u043d\u0430\u043b\u0430\u043c (\u043d\u0435\u0442\u0442\u043e, \u0448\u0442 / \u0432\u044b\u0440\u0443\u0447\u043a\u0430 \u20bd): \u0441\u0432\u043e\u0438 \u043f\u043e\u0441\u0442\u0430\u0432\u043a\u0438 \u2014 "}<b>{n(Math.round(m.channels.ownQty))}</b>{" / "}{n(m.channels.ownRevenue)}{" \u00b7 \u0447\u0435\u0440\u0435\u0437 \u0444\u0443\u043b\u0444\u0438\u043b\u043c\u0435\u043d\u0442 \u2014 "}<b>{n(Math.round(m.channels.ffQty))}</b>{" / "}{n(m.channels.ffRevenue)}{m.channels.unknownQty ? " \u00b7 \u043a\u0430\u043d\u0430\u043b \u043d\u0435 \u043e\u043f\u0440\u0435\u0434\u0435\u043b\u0451\u043d \u2014 " + n(m.channels.unknownQty) + " / " + n(m.channels.unknownRevenue) : ""}<br /><small>{"\u041e\u0446\u0435\u043d\u043a\u0430: \u043f\u0440\u043e\u0434\u0430\u0436\u0438 \u0442\u043e\u0432\u0430\u0440\u0430 \u0434\u0435\u043b\u044f\u0442\u0441\u044f \u043f\u0440\u043e\u043f\u043e\u0440\u0446\u0438\u043e\u043d\u0430\u043b\u044c\u043d\u043e \u0442\u043e\u043c\u0443, \u0441\u043a\u043e\u043b\u044c\u043a\u043e WB \u043f\u0440\u0438\u043d\u044f\u043b \u0438\u0437 \u043f\u043e\u0441\u0442\u0430\u0432\u043e\u043a \u0424\u0424 \u0438 \u0438\u0437 \u0441\u0432\u043e\u0438\u0445 \u043f\u043e\u0441\u0442\u0430\u0432\u043e\u043a (\u043f\u043e\u0441\u0442\u0430\u0432\u043a\u0430 \u0424\u0424 \u2014 \u043d\u043e\u043c\u0435\u0440 \u0435\u0441\u0442\u044c \u0432 \u043e\u0442\u0433\u0440\u0443\u0437\u043a\u0430\u0445 \u0444\u0443\u043b\u0444\u0438\u043b\u043c\u0435\u043d\u0442\u0430). \u041f\u0435\u0440\u0435\u0441\u0447\u0438\u0442\u044b\u0432\u0430\u0435\u0442\u0441\u044f \u043f\u043e\u0441\u043b\u0435 \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0438 \u043f\u043e\u0441\u0442\u0430\u0432\u043e\u043a."}</small></p> : null}
          {tab === "profit" ? (
            <table><thead><tr><th>Товар</th><th>Артикул</th><th style={R}>Продано</th><th style={R}>Возвраты</th><th style={R}>Выручка</th><th style={R}>К выплате</th><th style={R}>Комиссия</th><th style={R}>Логистика</th><th style={R}>Хранение</th><th style={R}>Удержания</th><th style={R}>Себест. ед.</th><th style={R}>Себестоимость</th><th style={R}>Прибыль</th><th style={R}>{"\u0421\u0432\u043e\u0438, \u0448\u0442"}</th><th style={R}>{"\u0427\u0435\u0440\u0435\u0437 \u0424\u0424, \u0448\u0442"}</th><th style={R}>{"\u0412\u044b\u0440\u0443\u0447\u043a\u0430 \u0441\u0432\u043e\u0438"}</th><th style={R}>{"\u0412\u044b\u0440\u0443\u0447\u043a\u0430 \u0424\u0424"}</th></tr></thead>
              <tbody>{m.items.map((r) => <tr key={(r.itemId ?? "") + r.nmId}><td>{r.name}</td><td>{r.sku}</td><td style={R}>{n(r.sold)}</td><td style={R}>{n(r.returned)}</td><td style={R}>{n(r.revenue)}</td><td style={R}>{n(r.pay)}</td><td style={R}>{n(r.fees)}</td><td style={R}>{n(r.logistics)}</td><td style={R}>{n(r.storage)}</td><td style={R}>{n(r.other)}</td><td style={{ ...R, color: r.itemId && r.costPrice === null ? "#c00" : undefined }}>{r.itemId && r.costPrice === null ? "не задана" : n(r.costPrice)}</td><td style={R}>{n(r.cost)}</td><td style={{ ...R, fontWeight: 600, color: r.profit < 0 ? "#c00" : undefined }}>{n(r.profit)}</td><td style={R}>{n(r.soldOwn)}</td><td style={R} title={r.ffShare === null ? "" : "\u0434\u043e\u043b\u044f \u0424\u0424 " + Math.round(r.ffShare * 100) + "%"}>{n(r.soldFf)}</td><td style={R}>{n(r.revenueOwn)}</td><td style={R}>{n(r.revenueFf)}</td></tr>)}</tbody></table>
          ) : null}
          {tab === "payouts" ? (
            <table><thead><tr><th>Отчёт</th><th>Период</th><th style={R}>Продажи, шт</th><th style={R}>Возвраты, шт</th><th style={R}>К выплате</th><th style={R}>Логистика</th><th style={R}>Хранение</th><th style={R}>Штрафы</th><th style={R}>Удержания</th><th style={R}>Приёмка</th><th style={R}>Итого</th></tr></thead>
              <tbody>{m.payouts.map((w) => <tr key={w.report}><td>{w.report}</td><td>{fmtDate(w.from)} — {fmtDate(w.to)}</td><td style={R}>{n(w.sales)}</td><td style={R}>{n(w.returns)}</td><td style={R}>{n(w.pay)}</td><td style={R}>{n(w.delivery)}</td><td style={R}>{n(w.storage)}</td><td style={R}>{n(w.penalty)}</td><td style={R}>{n(w.deduction)}</td><td style={R}>{n(w.acceptance)}</td><td style={{ ...R, fontWeight: 600 }}>{n(w.total)}</td></tr>)}
                <tr style={{ fontWeight: 600 }}><td colSpan={10}>Итого за период</td><td style={R}>{n(m.payoutTotal)}</td></tr></tbody></table>
          ) : null}
          {tab === "expenses" ? (
            <>
              <form onSubmit={(x) => { x.preventDefault(); void act(async () => { const created = await api<ExpenseRow>("/api/money/expenses", { method: "POST", body: JSON.stringify({ ...e, amount: Number(e.amount.replace(",", ".")) }) }); setM((prev) => withExpense(prev, created, from, to)); setE({ ...e, amount: "", comment: "" }); }); }} style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0" }}>
                <input type="date" value={e.date} onChange={(x) => setE({ ...e, date: x.target.value })} />
                <select value={e.category} onChange={(x) => setE({ ...e, category: x.target.value as Cat })}>{(Object.keys(m.categories) as Cat[]).map((c) => <option key={c} value={c}>{m.categories[c]}</option>)}</select>
                <input placeholder="Сумма, ₽" value={e.amount} onChange={(x) => setE({ ...e, amount: x.target.value })} style={{ width: 110 }} />
                <input placeholder="Комментарий" value={e.comment} onChange={(x) => setE({ ...e, comment: x.target.value })} style={{ minWidth: 240 }} />
                <button type="submit">Добавить расход</button>
              </form>
              <p>{(Object.keys(m.categories) as Cat[]).map((c) => `${m.categories[c]}: ${n(m.expByCat[c] ?? 0)}`).join(" · ")} · <b>Всего: {n(m.expTotal)}</b></p>
              <table><thead><tr><th>Дата</th><th>Категория</th><th style={R}>Сумма</th><th>Комментарий</th><th /></tr></thead>
                <tbody>{m.expenses.map((x) => <tr key={x.id}><td>{fmtDate(x.date)}</td><td>{m.categories[x.category]}</td><td style={R}>{n(x.amount)}</td><td>{x.comment}</td><td><button onClick={() => { if (confirm("Удалить расход?")) void act(() => api(`/api/money/expenses/${x.id}/delete`, { method: "POST" })); }}>Удалить</button></td></tr>)}</tbody></table>
            </>
          ) : null}
          {tab === "cost" ? (
            <table><thead><tr><th>Товар</th><th>Артикул</th><th style={R}>Себестоимость, ₽/шт</th><th /></tr></thead>
              <tbody>{m.costs.map((c) => <tr key={c.itemId}><td>{c.name}</td><td>{c.sku}</td><td style={R}><input style={{ width: 100, textAlign: "right" }} value={cost[c.itemId] ?? (c.cost === null ? "" : String(c.cost))} onChange={(x) => setCost({ ...cost, [c.itemId]: x.target.value })} /></td>
                <td><button disabled={cost[c.itemId] === undefined} onClick={() => void act(async () => { await api("/api/money/cost", { method: "POST", body: JSON.stringify({ itemId: c.itemId, cost: Number((cost[c.itemId] ?? "").replace(",", ".")) }) }); const next = { ...cost }; delete next[c.itemId]; setCost(next); })}>Сохранить</button></td></tr>)}</tbody></table>
          ) : null}
        </>
      ) : <p>Загрузка…</p>}
    </section>
  );
}


interface Lock { configured: boolean; unlocked: boolean; canSet: boolean; lockedUntil: string | null; idleMinutes: number }
export function MoneyPage({ render }: { render?: (onLock: () => void) => ReactNode } = {}) {
  const s = useData<Lock>("/api/money-lock");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [old, setOld] = useState("");
  const [msg, setMsg] = useState("");
  const post = async (url: string, body: Record<string, string>) => {
    setMsg("");
    try { await api(url, { method: "POST", body: JSON.stringify(body) }); setPw(""); setPw2(""); setOld(""); s.reload(); return true; }
    catch (e) { setMsg(e instanceof Error ? e.message : "\u041e\u0448\u0438\u0431\u043a\u0430"); return false; }
  };
  const lock = () => void post("/api/money-lock/lock", {});
  const d = s.data;
  if (!d) return <section><h1>{"\u0414\u0435\u043d\u044c\u0433\u0438"}</h1>{s.error ? <p style={{ color: "#c00" }}>{s.error}</p> : null}</section>;
  if (d.unlocked) return (
    <>
      {render ? render(lock) : <MoneyData onLock={lock} />}
      {d.canSet ? (
        <details style={{ marginTop: 16 }}><summary>{"\u0421\u043c\u0435\u043d\u0438\u0442\u044c \u043f\u0430\u0440\u043e\u043b\u044c \u0440\u0430\u0437\u0434\u0435\u043b\u0430 \u00ab\u0414\u0435\u043d\u044c\u0433\u0438\u00bb"}</summary>
          <form onSubmit={(e) => { e.preventDefault(); if (pw !== pw2) { setMsg("\u041f\u0430\u0440\u043e\u043b\u0438 \u043d\u0435 \u0441\u043e\u0432\u043f\u0430\u0434\u0430\u044e\u0442"); return; } void post("/api/money-lock/password", { oldPassword: old, password: pw }); }}>
            <input type="password" autoComplete="current-password" placeholder={"\u0421\u0442\u0430\u0440\u044b\u0439 \u043f\u0430\u0440\u043e\u043b\u044c"} value={old} onChange={(e) => setOld(e.target.value)} />{" "}
            <input type="password" autoComplete="new-password" placeholder={"\u041d\u043e\u0432\u044b\u0439 \u043f\u0430\u0440\u043e\u043b\u044c (\u043e\u0442 6 \u0441\u0438\u043c\u0432\u043e\u043b\u043e\u0432)"} value={pw} onChange={(e) => setPw(e.target.value)} />{" "}
            <input type="password" autoComplete="new-password" placeholder={"\u041f\u043e\u0432\u0442\u043e\u0440\u0438\u0442\u0435"} value={pw2} onChange={(e) => setPw2(e.target.value)} />{" "}
            <button>{"\u0421\u043c\u0435\u043d\u0438\u0442\u044c"}</button> <small style={{ color: "#c00" }}>{msg}</small>
          </form>
        </details>
      ) : null}
    </>
  );
  return (
    <section>
      <h1>{"\u0414\u0435\u043d\u044c\u0433\u0438"}</h1>
      {!d.configured ? (
        d.canSet ? (
          <form onSubmit={(e) => { e.preventDefault(); if (pw !== pw2) { setMsg("\u041f\u0430\u0440\u043e\u043b\u0438 \u043d\u0435 \u0441\u043e\u0432\u043f\u0430\u0434\u0430\u044e\u0442"); return; } void post("/api/money-lock/password", { password: pw }); }}>
            <p>{"\u0420\u0430\u0437\u0434\u0435\u043b \u0437\u0430\u043a\u0440\u044b\u0442 \u043e\u0442\u0434\u0435\u043b\u044c\u043d\u044b\u043c \u043f\u0430\u0440\u043e\u043b\u0435\u043c. \u0417\u0430\u0434\u0430\u0439\u0442\u0435 \u043f\u0430\u0440\u043e\u043b\u044c (\u043e\u0442 6 \u0441\u0438\u043c\u0432\u043e\u043b\u043e\u0432) \u2014 \u0435\u0433\u043e \u0431\u0443\u0434\u0443\u0442 \u0441\u043f\u0440\u0430\u0448\u0438\u0432\u0430\u0442\u044c \u043f\u0440\u0438 \u043a\u0430\u0436\u0434\u043e\u043c \u0432\u0445\u043e\u0434\u0435 \u0432 \u00ab\u0414\u0435\u043d\u044c\u0433\u0438\u00bb."}</p>
            <input type="password" autoComplete="new-password" placeholder={"\u041d\u043e\u0432\u044b\u0439 \u043f\u0430\u0440\u043e\u043b\u044c"} value={pw} onChange={(e) => setPw(e.target.value)} />{" "}
            <input type="password" autoComplete="new-password" placeholder={"\u041f\u043e\u0432\u0442\u043e\u0440\u0438\u0442\u0435"} value={pw2} onChange={(e) => setPw2(e.target.value)} />{" "}
            <button>{"\u0417\u0430\u0434\u0430\u0442\u044c \u043f\u0430\u0440\u043e\u043b\u044c"}</button>
          </form>
        ) : <p>{"\u0420\u0430\u0437\u0434\u0435\u043b \u0437\u0430\u043a\u0440\u044b\u0442. \u041f\u0430\u0440\u043e\u043b\u044c \u0435\u0449\u0451 \u043d\u0435 \u0437\u0430\u0434\u0430\u043d \u2014 \u043e\u0431\u0440\u0430\u0442\u0438\u0442\u0435\u0441\u044c \u043a \u0430\u0434\u043c\u0438\u043d\u0438\u0441\u0442\u0440\u0430\u0442\u043e\u0440\u0443."}</p>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void post("/api/money-lock/unlock", { password: pw }); }}>
          <p>{"\u0420\u0430\u0437\u0434\u0435\u043b \u0437\u0430\u0449\u0438\u0449\u0451\u043d \u043f\u0430\u0440\u043e\u043b\u0435\u043c. \u041f\u043e\u0441\u043b\u0435 \u0432\u0445\u043e\u0434\u0430 \u043e\u043d \u0437\u0430\u043a\u0440\u043e\u0435\u0442\u0441\u044f \u0447\u0435\u0440\u0435\u0437 " + d.idleMinutes + " \u043c\u0438\u043d \u0431\u0435\u0437 \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0439."}</p>
          <input type="password" autoFocus autoComplete="current-password" placeholder={"\u041f\u0430\u0440\u043e\u043b\u044c \u0440\u0430\u0437\u0434\u0435\u043b\u0430 \u00ab\u0414\u0435\u043d\u044c\u0433\u0438\u00bb"} value={pw} onChange={(e) => setPw(e.target.value)} />{" "}
          <button disabled={!!d.lockedUntil}>{"\u041e\u0442\u043a\u0440\u044b\u0442\u044c"}</button>
          {d.lockedUntil ? <p style={{ color: "#c00" }}>{"\u0421\u043b\u0438\u0448\u043a\u043e\u043c \u043c\u043d\u043e\u0433\u043e \u043d\u0435\u0432\u0435\u0440\u043d\u044b\u0445 \u043f\u043e\u043f\u044b\u0442\u043e\u043a, \u0432\u0445\u043e\u0434 \u0437\u0430\u043a\u0440\u044b\u0442 \u0434\u043e " + new Date(d.lockedUntil).toLocaleTimeString("ru-RU")}</p> : null}
        </form>
      )}
      {msg ? <p style={{ color: "#c00" }}>{msg}</p> : null}
    </section>
  );
}
