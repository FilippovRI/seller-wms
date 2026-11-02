import { useEffect, useState } from "react";
import { api } from "./api";
import { fmtDate } from "./fmt";

type Line = { sku: string; column: string; city: string; date: string; qty: number; warehouse: string; reason?: string; supplyId?: string; wbDate?: string; wbWarehouse?: string; wbQty?: number; diff?: number; warehouseUnknown?: boolean };
type WbLine = { sku: string; supplyId: string; date: string; warehouse: string; qty: number };
type Data = { summary: Record<string, number | string>; cities: { city: string; warehouse: string; custom: boolean; count: number }[]; matched: Line[]; qtyDiff: Line[]; onlySheet: Line[]; onlyWb: WbLine[]; notWb: Line[] };
const n = (v: number | undefined) => (v ?? 0).toLocaleString("ru-RU");
const dt = (s: string | undefined) => (s ? fmtDate(s) : "-");

export function ShipReconcile() {
  const [data, setData] = useState<Data | null>(null);
  const [msg, setMsg] = useState("");
  const [tab, setTab] = useState<"qtyDiff" | "onlySheet" | "onlyWb" | "matched" | "map">("qtyDiff");
  const [map, setMap] = useState<Record<string, string>>({});
  const load = () => api<Data>("/api/ship-reconcile").then((d) => { setData(d); setMap(Object.fromEntries(d.cities.map((c) => [c.city, c.warehouse]))); }).catch((e) => setMsg(String(e.message ?? e)));
  useEffect(() => { load(); }, []);
  const saveMap = () => api("/api/ship-reconcile/map", { method: "PUT", body: JSON.stringify(map) }).then(load).then(() => setMsg("\u0421\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u043e")).catch((e) => setMsg(String(e.message ?? e)));
  const loadWh = () => api("/api/ship-reconcile/warehouses", { method: "POST" }).then(() => setMsg("\u0417\u0430\u0433\u0440\u0443\u0437\u043a\u0430 \u0441\u043a\u043b\u0430\u0434\u043e\u0432 \u0437\u0430\u043f\u0443\u0449\u0435\u043d\u0430 (\u0444\u043e\u043d\u043e\u043c, \u0434\u043e\u043b\u0433\u043e)")).catch((e) => setMsg(String(e.message ?? e)));
  if (!data) return <div>{msg || "\u0417\u0430\u0433\u0440\u0443\u0437\u043a\u0430..."}</div>;
  const s = data.summary;
  const tabs: [typeof tab, string][] = [["qtyDiff", `\u0420\u0430\u0441\u0445\u043e\u0434\u0438\u0442\u0441\u044f \u043a\u043e\u043b-\u0432\u043e (${s.qtyDiff})`], ["onlySheet", `\u0422\u043e\u043b\u044c\u043a\u043e \u0432 \u0442\u0430\u0431\u043b\u0438\u0446\u0435 (${s.onlySheet})`], ["onlyWb", `\u0422\u043e\u043b\u044c\u043a\u043e \u0432 WB (${s.onlyWb})`], ["matched", `\u0421\u043e\u0432\u043f\u0430\u043b\u043e (${s.matched})`], ["map", "\u0413\u043e\u0440\u043e\u0434 \u2192 \u0441\u043a\u043b\u0430\u0434 WB"]];
  return (
    <div>
      <h3>{"\u0420\u0443\u0447\u043d\u0430\u044f \u0442\u0430\u0431\u043b\u0438\u0446\u0430 \u043e\u0442\u0433\u0440\u0443\u0437\u043e\u043a \u2194 \u043f\u043e\u0441\u0442\u0430\u0432\u043a\u0438 WB"}</h3>
      <p>
        {"\u0421\u0442\u0440\u043e\u043a \u0432 \u0442\u0430\u0431\u043b\u0438\u0446\u0435: "}{n(s.sheetRows as number)} ({n(s.sheetQty as number)} {"\u0448\u0442., \u0438\u0437 \u043d\u0438\u0445 \u043d\u0435 WB (\u0424\u0411\u0421, \u041e\u0437\u043e\u043d, \u043f\u0435\u0440\u0435\u043c\u0435\u0449\u0435\u043d\u0438\u044f): "}{n(s.notWbRows as number)}).{" "}
        {"\u0421\u043a\u043b\u0430\u0434 \u0438\u0437\u0432\u0435\u0441\u0442\u0435\u043d \u0443 "}{s.suppliesWithWarehouse} {"\u0438\u0437 "}{s.supplies} {"\u043f\u043e\u0441\u0442\u0430\u0432\u043e\u043a WB; \u0431\u0435\u0437 \u0441\u043a\u043b\u0430\u0434\u0430 \u0441\u043e\u0432\u043f\u0430\u0434\u0435\u043d\u0438\u0435 \u0442\u043e\u043b\u044c\u043a\u043e \u043f\u043e \u0442\u043e\u0432\u0430\u0440\u0443 \u0438 \u0434\u0430\u0442\u0435 (\u00b15 \u0434\u043d\u0435\u0439): "}{s.warehouseUnknown}.{" "}
        <button onClick={loadWh}>{"\u0417\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044c \u0441\u043a\u043b\u0430\u0434\u044b \u043f\u043e\u0441\u0442\u0430\u0432\u043e\u043a"}</button> <button onClick={load}>{"\u041e\u0431\u043d\u043e\u0432\u0438\u0442\u044c"}</button> {msg}
      </p>
      <p>{tabs.map(([k, t]) => <button key={k} onClick={() => setTab(k)} style={{ marginRight: 6, fontWeight: tab === k ? 700 : 400 }}>{t}</button>)}</p>
      {tab === "map" ? (
        <div>
          <table className="table"><thead><tr><th>{"\u041a\u043e\u043b\u043e\u043d\u043a\u0430 (\u0433\u043e\u0440\u043e\u0434)"}</th><th>{"\u0421\u0442\u0440\u043e\u043a"}</th><th>{"\u0421\u043a\u043b\u0430\u0434 WB (\u043f\u0443\u0441\u0442\u043e = \u043d\u0435 WB)"}</th></tr></thead>
            <tbody>{data.cities.map((c) => <tr key={c.city}><td>{c.city}</td><td>{c.count}</td><td><input value={map[c.city] ?? ""} onChange={(e) => setMap({ ...map, [c.city]: e.target.value })} /></td></tr>)}</tbody></table>
          <button onClick={saveMap}>{"\u0421\u043e\u0445\u0440\u0430\u043d\u0438\u0442\u044c"}</button>
        </div>
      ) : tab === "onlyWb" ? (
        <table className="table"><thead><tr><th>{"\u0410\u0440\u0442\u0438\u043a\u0443\u043b"}</th><th>{"\u041f\u043e\u0441\u0442\u0430\u0432\u043a\u0430"}</th><th>{"\u0414\u0430\u0442\u0430"}</th><th>{"\u0421\u043a\u043b\u0430\u0434"}</th><th>{"\u041a\u043e\u043b-\u0432\u043e"}</th></tr></thead>
          <tbody>{data.onlyWb.map((w, i) => <tr key={i}><td>{w.sku}</td><td>{w.supplyId}</td><td>{dt(w.date)}</td><td>{w.warehouse || "-"}</td><td>{n(w.qty)}</td></tr>)}</tbody></table>
      ) : (
        <table className="table"><thead><tr><th>{"\u0410\u0440\u0442\u0438\u043a\u0443\u043b"}</th><th>{"\u041a\u043e\u043b\u043e\u043d\u043a\u0430"}</th><th>{"\u0414\u0430\u0442\u0430"}</th><th>{"\u0421\u043a\u043b\u0430\u0434"}</th><th>{"\u0428\u0442. (\u0442\u0430\u0431\u043b.)"}</th><th>{"\u041f\u043e\u0441\u0442\u0430\u0432\u043a\u0430 WB"}</th><th>{"\u0414\u0430\u0442\u0430 WB"}</th><th>{"\u0421\u043a\u043b\u0430\u0434 WB"}</th><th>{"\u0428\u0442. WB"}</th><th>{"\u0420\u0430\u0437\u043d\u0438\u0446\u0430"}</th></tr></thead>
          <tbody>{data[tab].map((l, i) => <tr key={i}><td>{l.sku}</td><td>{l.column}</td><td>{dt(l.date)}</td><td>{l.warehouse}</td><td>{n(l.qty)}</td><td>{l.supplyId ?? l.reason ?? ""}</td><td>{dt(l.wbDate)}</td><td>{l.wbWarehouse || (l.supplyId ? "?" : "")}</td><td>{l.wbQty === undefined ? "" : n(l.wbQty)}</td><td>{l.diff ? n(l.diff) : ""}</td></tr>)}</tbody></table>
      )}
    </div>
  );
}
