import { useEffect, useState } from "react";
import { api, useData } from "./api";

type O = { id: string; wbWh: string; createdAt: string; article: string; supplier: string; wb: string; stage: string; error?: string; docId?: string; reserveDocId?: string };
type S = { settings: { startDate: string; map: Record<string, string>; wbWarehouses: { id: string; name: string }[]; lastRun?: string; lastResult?: string; lastError?: string }; counts: Record<string, number>; errors: number; orders: O[]; job: { running: boolean; progress: string; error: string } | null };
const STAGE: Record<string, string> = { none: "\u2014", reserved: "\u0432 \u0440\u0435\u0437\u0435\u0440\u0432\u0435", written: "\u0441\u043f\u0438\u0441\u0430\u043d", canceled: "\u043e\u0442\u043c\u0435\u043d\u0451\u043d" };
const d = (s?: string) => (s ? new Date(s).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }) : "");

export function FbsBox() {
  const s = useData<S>("/api/marketplace/fbs");
  const w = useData<{ warehouses: { id: string; name: string; type: string }[] }>("/api/warehouses");
  const [m, setM] = useState("");
  const [open, setOpen] = useState(false);
  const running = Boolean(s.data?.job?.running);
  useEffect(() => { if (!running) return; const t = setInterval(() => s.reload(), 5000); return () => clearInterval(t); }, [running]);
  async function post(path: string, body: unknown) {
    setM("");
    try { await api(path, { method: "POST", body: JSON.stringify(body) }); s.reload(); } catch (e) { setM(e instanceof Error ? e.message : "\u041e\u0448\u0438\u0431\u043a\u0430"); }
  }
  const st = s.data?.settings;
  const ours = (w.data?.warehouses ?? []).filter((x) => x.type === "own" || x.type === "fulfillment");
  const [y, mo, dd] = (st?.startDate ?? "").split("-");
  return (
    <div style={{ margin: "8px 0", padding: 8, border: "1px solid #ddd", borderRadius: 6 }}>
      <b>{"\u0410\u0432\u0442\u043e\u0441\u043f\u0438\u0441\u0430\u043d\u0438\u0435 FBS WB"}</b>{" (\u043a\u0430\u0436\u0434\u044b\u0435 15 \u043c\u0438\u043d \u0438 \u0432 \u0435\u0436\u0435\u0434\u043d\u0435\u0432\u043d\u043e\u0439 \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0435): "}
      {running ? "\u0438\u0434\u0451\u0442: " + s.data?.job?.progress : st?.lastError ? "\u043e\u0448\u0438\u0431\u043a\u0430: " + st.lastError : st?.lastRun ? d(st.lastRun) + " \u2014 " + (st.lastResult ?? "") : "\u0435\u0449\u0451 \u043d\u0435 \u0437\u0430\u043f\u0443\u0441\u043a\u0430\u043b\u043e\u0441\u044c"}
      {" "}<button disabled={running} onClick={() => post("/api/marketplace/fbs/sync", {})}>{"\u0421\u0438\u043d\u0445\u0440\u043e\u043d\u0438\u0437\u0438\u0440\u043e\u0432\u0430\u0442\u044c \u0441\u0435\u0439\u0447\u0430\u0441"}</button>
      {" "}<button onClick={() => setOpen(!open)}>{open ? "\u0421\u043a\u0440\u044b\u0442\u044c" : "\u041d\u0430\u0441\u0442\u0440\u043e\u0439\u043a\u0438 \u0438 \u0437\u0430\u043a\u0430\u0437\u044b"}</button> <small>{m}</small>
      <div><small>{"\u0417\u0430\u043a\u0430\u0437\u043e\u0432: \u0432 \u0440\u0435\u0437\u0435\u0440\u0432\u0435 " + (s.data?.counts.reserved ?? 0) + ", \u0441\u043f\u0438\u0441\u0430\u043d\u043e " + (s.data?.counts.written ?? 0) + ", \u043e\u0442\u043c\u0435\u043d\u0435\u043d\u043e " + (s.data?.counts.canceled ?? 0) + ", \u0441 \u043e\u0448\u0438\u0431\u043a\u043e\u0439 " + (s.data?.errors ?? 0)}</small></div>
      {open && st && (
        <div style={{ marginTop: 8 }}>
          <label>{"\u0423\u0447\u0438\u0442\u044b\u0432\u0430\u0442\u044c \u0437\u0430\u043a\u0430\u0437\u044b \u0441 \u0434\u0430\u0442\u044b: "}
            <input type="date" defaultValue={st.startDate} onBlur={(e) => e.target.value && e.target.value !== st.startDate && post("/api/marketplace/fbs/settings", { startDate: e.target.value })} />
          </label>{" (" + [dd, mo, y].join(".") + ")"}
          <table><thead><tr><th>{"\u0421\u043a\u043b\u0430\u0434 \u043f\u0440\u043e\u0434\u0430\u0432\u0446\u0430 WB"}</th><th>{"\u041d\u0430\u0448 \u0441\u043a\u043b\u0430\u0434"}</th></tr></thead><tbody>
            {st.wbWarehouses.length === 0 && <tr><td colSpan={2}>{"\u0421\u043a\u043b\u0430\u0434\u044b WB \u043f\u043e\u044f\u0432\u044f\u0442\u0441\u044f \u043f\u043e\u0441\u043b\u0435 \u043f\u0435\u0440\u0432\u043e\u0439 \u0441\u0438\u043d\u0445\u0440\u043e\u043d\u0438\u0437\u0430\u0446\u0438\u0438"}</td></tr>}
            {st.wbWarehouses.map((x) => (
              <tr key={x.id}><td>{x.name + " (" + x.id + ")"}</td><td>
                <select value={st.map[x.id] ?? ""} onChange={(e) => post("/api/marketplace/fbs/settings", { map: { [x.id]: e.target.value } })}>
                  <option value="">{"\u2014 \u043d\u0435 \u0441\u043f\u0438\u0441\u044b\u0432\u0430\u0442\u044c \u2014"}</option>
                  {ours.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </select></td></tr>
            ))}
          </tbody></table>
          <table><thead><tr><th>{"\u0417\u0430\u043a\u0430\u0437"}</th><th>{"\u0421\u043e\u0437\u0434\u0430\u043d"}</th><th>{"\u0410\u0440\u0442\u0438\u043a\u0443\u043b"}</th><th>{"\u0421\u0442\u0430\u0442\u0443\u0441 WB"}</th><th>{"\u0423\u0447\u0451\u0442"}</th><th>{"\u041e\u0448\u0438\u0431\u043a\u0430"}</th></tr></thead><tbody>
            {s.data!.orders.map((o) => (
              <tr key={o.id}><td>{o.id}</td><td>{d(o.createdAt)}</td><td>{o.article}</td><td>{o.supplier + " / " + o.wb}</td><td>{STAGE[o.stage] ?? o.stage}</td><td style={{ color: "#c00" }}>{o.error ?? ""}</td></tr>
            ))}
          </tbody></table>
        </div>
      )}
    </div>
  );
}
