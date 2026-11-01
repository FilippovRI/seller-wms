import { daysAgo, fmtDate, isoDay } from "./fmt";

export interface Period { from: string; to: string }
const presets: [string, number][] = [["Неделя", 7], ["Месяц", 30], ["Квартал", 91], ["Год", 365], ["Всё время", 0]];

/** Выбор периода: даты в формате дд.мм.гггг, пустое значение = без ограничения. */
export function PeriodPicker({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  return (
    <div className="row" style={{ alignItems: "center", gap: 6, flexWrap: "wrap" }}>
      <label>С <input type="date" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} /></label>
      <label>По <input type="date" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} /></label>
      {presets.map(([l, d]) => <button key={l} type="button" onClick={() => onChange(d ? { from: daysAgo(d), to: isoDay(new Date()) } : { from: "", to: "" })}>{l}</button>)}
      <small style={{ color: "#888" }}>{value.from || value.to ? `Период: ${value.from ? fmtDate(value.from) : "…"} – ${value.to ? fmtDate(value.to) : "…"}` : "Период: всё время"}</small>
    </div>
  );
}
export const inPeriod = (p: Period, v: unknown) => { const d = isoDay(v); if (!d) return !p.from && !p.to; return (!p.from || d >= p.from) && (!p.to || d <= p.to); };
export const periodDays = (p: Period, minDate = "") => {
  const a = new Date(p.from || minDate || isoDay(new Date())), b = p.to ? new Date(p.to) : new Date();
  return Math.max(1, Math.round((b.getTime() - a.getTime()) / 86400000) + 1);
};
