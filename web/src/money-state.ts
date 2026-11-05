// Мгновенное обновление списка расходов в «Деньгах» после добавления (до повторной загрузки с сервера).
export type ExpenseRow = { id: string; date: string; category: string; amount: number; comment: string };
type State = { expenses: ExpenseRow[]; expByCat: Partial<Record<string, number>>; expTotal: number; totals: Record<string, number> };
const r2 = (v: number) => Math.round(v * 100) / 100;

export function withExpense<T extends State>(m: T | null, e: ExpenseRow, from: string, to: string): T | null {
  if (!m || m.expenses.some((x) => x.id === e.id)) return m;
  if ((from && e.date < from) || (to && e.date > to)) return m;
  const expenses = [e, ...m.expenses].sort((a, b) => b.date.localeCompare(a.date));
  const expByCat = { ...m.expByCat, [e.category]: r2((m.expByCat[e.category] ?? 0) + e.amount) };
  const net = e.category === "purchase" ? m.totals.net : r2((m.totals.net ?? 0) - e.amount);
  return { ...m, expenses, expByCat, expTotal: r2(m.expTotal + e.amount), totals: { ...m.totals, net } };
}
