import { useEffect, useState } from "react";
import { api } from "./api";
import { fmtDate } from "./fmt";
import { FfActButtons } from "./ff-act";

type Row = { itemId: string; sku: string; name: string; system: number; api: number; diff: number; shortage: number };
type Draft = { id: string; sku: string; system: number; api: number; createdAt: string };
type Claim = { id: string; itemId: string; sku: string; qty: number; reason: string; status: string; comment: string; createdAt: string; shortage: number };
type Data = { warehouse: { name: string }; rows: Row[]; drafts: Draft[]; claims: Claim[] };
const n = (v: number) => v.toLocaleString("ru-RU");
const ST: Record<string, string> = { open: "\u041e\u0442\u043a\u0440\u044b\u0442\u0430", sent: "\u041e\u0442\u043f\u0440\u0430\u0432\u043b\u0435\u043d\u0430", accepted: "\u041f\u0440\u0438\u0437\u043d\u0430\u043d\u0430", rejected: "\u041e\u0442\u043a\u043b\u043e\u043d\u0435\u043d\u0430", closed: "\u0417\u0430\u043a\u0440\u044b\u0442\u0430" };

export function FfAdjust() {
  const [data, setData] = useState<Data | null>(null);
  const [msg, setMsg] = useState("");
  const err = (e: { message?: string }) => setMsg(String(e.message ?? e));
  const load = () => api<Data>("/api/ff-adjust").then(setData).catch(err);
  useEffect(() => { load(); }, []);
  const drafts = () => api<{ created: number; total: number }>("/api/ff-adjust/drafts", { method: "POST" }).then((r) => { setMsg(`\u0427\u0435\u0440\u043d\u043e\u0432\u0438\u043a\u043e\u0432: ${r.total} (\u043d\u043e\u0432\u044b\u0445 ${r.created})`); load(); }).catch(err);
  const post = () => { if (confirm("\u041f\u0440\u043e\u0432\u0435\u0441\u0442\u0438 \u043a\u043e\u0440\u0440\u0435\u043a\u0442\u0438\u0440\u043e\u0432\u043a\u0443? \u041e\u0441\u0442\u0430\u0442\u043e\u043a \u0424\u0424 \u0432 \u0441\u0438\u0441\u0442\u0435\u043c\u0435 \u0441\u0442\u0430\u043d\u0435\u0442 \u0440\u0430\u0432\u0435\u043d \u043e\u0441\u0442\u0430\u0442\u043a\u0443 Celicom.")) api<{ posted: number }>("/api/ff-adjust/post", { method: "POST", body: "{}" }).then((r) => { setMsg(`\u041f\u0440\u043e\u0432\u0435\u0434\u0435\u043d\u043e: ${r.posted}`); load(); }).catch(err); };
  const prefill = () => api<{ added: number }>("/api/ff-claims/prefill", { method: "POST" }).then((r) => { setMsg(`\u0414\u043e\u0431\u0430\u0432\u043b\u0435\u043d\u043e \u043f\u0440\u0435\u0442\u0435\u043d\u0437\u0438\u0439: ${r.added}`); load(); }).catch(err);
  const upd = (id: string, patch: Partial<Claim>) => api(`/api/ff-claims/${id}`, { method: "PUT", body: JSON.stringify(patch) }).then(load).catch(err);
  if (!data) return <div>{msg}</div>;
  const diffs = data.rows.filter((r) => r.diff !== 0);
  return (
    <div>
      <h3>{"\u041a\u043e\u0440\u0440\u0435\u043a\u0442\u0438\u0440\u043e\u0432\u043a\u0430 \u043e\u0441\u0442\u0430\u0442\u043a\u0430 \u0424\u0424 \u043f\u043e Celicom ("}{data.warehouse.name})</h3>
      <p>
        <button onClick={drafts}>{"\u0421\u043e\u0437\u0434\u0430\u0442\u044c/\u043e\u0431\u043d\u043e\u0432\u0438\u0442\u044c \u0447\u0435\u0440\u043d\u043e\u0432\u0438\u043a\u0438"}</button>{" "}
        <button onClick={post} disabled={!data.drafts.length}>{"\u041f\u0440\u043e\u0432\u0435\u0441\u0442\u0438 \u043a\u043e\u0440\u0440\u0435\u043a\u0442\u0438\u0440\u043e\u0432\u043a\u0443"} ({data.drafts.length})</button> {msg}
      </p>
      <table className="table"><thead><tr><th>{"\u0410\u0440\u0442\u0438\u043a\u0443\u043b"}</th><th>{"\u0412 \u0441\u0438\u0441\u0442\u0435\u043c\u0435"}</th><th>Celicom</th><th>{"\u041a\u043e\u0440\u0440\u0435\u043a\u0442\u0438\u0440\u043e\u0432\u043a\u0430"}</th><th>{"\u0427\u0435\u0440\u043d\u043e\u0432\u0438\u043a"}</th></tr></thead>
        <tbody>{diffs.map((r) => <tr key={r.itemId}><td>{r.sku}</td><td>{n(r.system)}</td><td>{n(r.api)}</td><td><b style={{ color: r.diff < 0 ? "#c62828" : "#2e7d32" }}>{r.diff > 0 ? "+" : ""}{n(r.diff)}</b></td><td>{data.drafts.some((d) => d.sku === r.sku) ? "\u0434\u0430" : ""}</td></tr>)}</tbody></table>
      <h3>{"\u041f\u0440\u0435\u0442\u0435\u043d\u0437\u0438\u0438 \u043a \u0424\u0424"}</h3>
      <FfActButtons />
      <p><button onClick={prefill}>{"\u0417\u0430\u043f\u043e\u043b\u043d\u0438\u0442\u044c \u043f\u043e \u043d\u0435\u0434\u043e\u0441\u0442\u0430\u0447\u0430\u043c"}</button></p>
      <table className="table"><thead><tr><th>{"\u0422\u043e\u0432\u0430\u0440"}</th><th>{"\u041a\u043e\u043b-\u0432\u043e"}</th><th>{"\u041d\u0435\u0434\u043e\u0441\u0442\u0430\u0447\u0430 \u0441\u0435\u0439\u0447\u0430\u0441"}</th><th>{"\u041f\u0440\u0438\u0447\u0438\u043d\u0430"}</th><th>{"\u0421\u0442\u0430\u0442\u0443\u0441"}</th><th>{"\u041a\u043e\u043c\u043c\u0435\u043d\u0442\u0430\u0440\u0438\u0439"}</th><th>{"\u0421\u043e\u0437\u0434\u0430\u043d\u0430"}</th></tr></thead>
        <tbody>{data.claims.map((c) => (
          <tr key={c.id}><td>{c.sku}</td><td><input type="number" style={{ width: 80 }} defaultValue={c.qty} onBlur={(e) => Number(e.target.value) !== c.qty && upd(c.id, { qty: Number(e.target.value) })} /></td><td>{n(c.shortage)}</td>
            <td><input defaultValue={c.reason} onBlur={(e) => e.target.value !== c.reason && upd(c.id, { reason: e.target.value })} /></td>
            <td><select value={c.status} onChange={(e) => upd(c.id, { status: e.target.value })}>{Object.entries(ST).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
            <td><input defaultValue={c.comment} onBlur={(e) => e.target.value !== c.comment && upd(c.id, { comment: e.target.value })} /></td><td>{fmtDate(c.createdAt)}</td></tr>))}</tbody></table>
    </div>
  );
}
