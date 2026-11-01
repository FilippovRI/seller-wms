import { useEffect, useState } from "react";
import { api } from "./api";
import { daysAgo, fmtDate, isoDay } from "./fmt";

type Cat = "fulfillment" | "logistics" | "purchase" | "other";
interface Item { itemId: string | null; nmId: string; sku: string; name: string; sold: number; returned: number; revenue: number; pay: number; fees: number; logistics: number; storage: number; other: number; costPrice: number | null; cost: number; profit: number }
interface M {
  rrAt: string | null; categories: Record<Cat, string>;
  payouts: { report: number; from: string; to: string; sales: number; returns: number; pay: number; delivery: number; storage: number; penalty: number; deduction: number; acceptance: number; total: number }[];
  payoutTotal: number; expenses: { id: string; date: string; category: Cat; amount: number; comment: string }[]; expByCat: Partial<Record<Cat, number>>; expTotal: number;
  items: Item[]; totals: Record<string, number>; costs: { itemId: string; sku: string; name: string; cost: number | null }[];
}
const n = (v: unknown) => { const x = Number(v); return v === null || v === undefined || !Number.isFinite(x) ? "—" : x.toLocaleString("ru-RU", { maximumFractionDigits: 2 }); };
const R = { textAlign: "right" as const };

export function MoneyPage() {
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
          {tab === "profit" ? (
            <table><thead><tr><th>Товар</th><th>Артикул</th><th style={R}>Продано</th><th style={R}>Возвраты</th><th style={R}>Выручка</th><th style={R}>К выплате</th><th style={R}>Комиссия</th><th style={R}>Логистика</th><th style={R}>Хранение</th><th style={R}>Удержания</th><th style={R}>Себест. ед.</th><th style={R}>Себестоимость</th><th style={R}>Прибыль</th></tr></thead>
              <tbody>{m.items.map((r) => <tr key={(r.itemId ?? "") + r.nmId}><td>{r.name}</td><td>{r.sku}</td><td style={R}>{n(r.sold)}</td><td style={R}>{n(r.returned)}</td><td style={R}>{n(r.revenue)}</td><td style={R}>{n(r.pay)}</td><td style={R}>{n(r.fees)}</td><td style={R}>{n(r.logistics)}</td><td style={R}>{n(r.storage)}</td><td style={R}>{n(r.other)}</td><td style={{ ...R, color: r.itemId && r.costPrice === null ? "#c00" : undefined }}>{r.itemId && r.costPrice === null ? "не задана" : n(r.costPrice)}</td><td style={R}>{n(r.cost)}</td><td style={{ ...R, fontWeight: 600, color: r.profit < 0 ? "#c00" : undefined }}>{n(r.profit)}</td></tr>)}</tbody></table>
          ) : null}
          {tab === "payouts" ? (
            <table><thead><tr><th>Отчёт</th><th>Период</th><th style={R}>Продажи, шт</th><th style={R}>Возвраты, шт</th><th style={R}>К выплате</th><th style={R}>Логистика</th><th style={R}>Хранение</th><th style={R}>Штрафы</th><th style={R}>Удержания</th><th style={R}>Приёмка</th><th style={R}>Итого</th></tr></thead>
              <tbody>{m.payouts.map((w) => <tr key={w.report}><td>{w.report}</td><td>{fmtDate(w.from)} — {fmtDate(w.to)}</td><td style={R}>{n(w.sales)}</td><td style={R}>{n(w.returns)}</td><td style={R}>{n(w.pay)}</td><td style={R}>{n(w.delivery)}</td><td style={R}>{n(w.storage)}</td><td style={R}>{n(w.penalty)}</td><td style={R}>{n(w.deduction)}</td><td style={R}>{n(w.acceptance)}</td><td style={{ ...R, fontWeight: 600 }}>{n(w.total)}</td></tr>)}
                <tr style={{ fontWeight: 600 }}><td colSpan={10}>Итого за период</td><td style={R}>{n(m.payoutTotal)}</td></tr></tbody></table>
          ) : null}
          {tab === "expenses" ? (
            <>
              <form onSubmit={(x) => { x.preventDefault(); void act(async () => { await api("/api/money/expenses", { method: "POST", body: JSON.stringify({ ...e, amount: Number(e.amount.replace(",", ".")) }) }); setE({ ...e, amount: "", comment: "" }); }); }} style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0" }}>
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
