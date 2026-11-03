import { useEffect, useState } from "react";
import { api } from "./api";
import { fmtDateTime } from "./fmt";
import { CzPanel } from "./cz-panel";
import { useSession } from "./session";

type S = "in_stock" | "shipped" | "sold";
interface D {
  statuses: Record<S, string>;
  rows: { itemId: string; sku: string; name: string; requiresMarking: boolean; in_stock: number; shipped: number; sold: number }[];
  codes: { code: string; status: S; source: string; receiptDocId?: string; shipmentDocId?: string; changedAt?: string }[];
  items: { id: string; sku: string; name: string }[];
}
const R = { textAlign: "right" as const };

export function MarkingPage() {
  const [item, setItem] = useState("");
  const [d, setD] = useState<D | null>(null);
  const [text, setText] = useState("");
  const [doc, setDoc] = useState("");
  const [status, setStatus] = useState<S>("sold");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState("");
  const user = useSession();
  const load = async () => { try { setD(await api<D>("/api/marking" + (item ? "?itemId=" + item : ""))); } catch (e) { setMsg(e instanceof Error ? e.message : "Ошибка"); } };
  useEffect(() => { setSel(new Set()); void load(); }, [item]);
  const run = async (f: () => Promise<string>) => { try { setMsg(await f()); await load(); } catch (e) { setMsg(e instanceof Error ? e.message : "Ошибка"); } };
  const sum = (k: S) => (d?.rows ?? []).reduce((a, r) => a + r[k], 0);
  return (
    <section>
      <h1>Честный знак</h1>
      <p><small>Учёт кодов маркировки. Обмен с ГИС МТ — в блоке ниже (по умолчанию песочница). Коды из проведённых приёмок и отгрузок на ТСД учитываются автоматически; здесь можно загрузить коды списком/CSV и отметить отгрузку или продажу.</small></p>
      {msg ? <p>{msg}</p> : null}
      {d ? (
        <>
          <table><thead><tr><th>Товар</th><th>Артикул</th><th style={R}>{d.statuses.in_stock}</th><th style={R}>{d.statuses.shipped}</th><th style={R}>{d.statuses.sold}</th><th style={R}>Всего</th></tr></thead>
            <tbody>{d.rows.map((r) => <tr key={r.itemId} onClick={() => setItem(r.itemId)} style={{ cursor: "pointer", background: r.itemId === item ? "#eef4ff" : undefined }}><td>{r.name}{r.requiresMarking ? "" : <small style={{ color: "#888" }}> (маркировка не включена)</small>}</td><td>{r.sku}</td><td style={R}>{r.in_stock}</td><td style={R}>{r.shipped}</td><td style={R}>{r.sold}</td><td style={R}>{r.in_stock + r.shipped + r.sold}</td></tr>)}
              <tr style={{ fontWeight: 600 }}><td colSpan={2}>Итого</td><td style={R}>{sum("in_stock")}</td><td style={R}>{sum("shipped")}</td><td style={R}>{sum("sold")}</td><td style={R}>{sum("in_stock") + sum("shipped") + sum("sold")}</td></tr></tbody></table>
          <h2>Загрузка кодов</h2>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <select value={item} onChange={(e) => setItem(e.target.value)}><option value="">— товар —</option>{d.items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.sku})</option>)}</select>
            <input placeholder="ID документа (необязательно)" value={doc} onChange={(e) => setDoc(e.target.value)} style={{ minWidth: 300 }} />
            <input type="file" accept=".csv,.txt" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()); }} />
          </div>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} style={{ width: "100%", fontFamily: "monospace" }} placeholder="Коды: по одному в строке или CSV (первый столбец)" />
          <button disabled={!item || !text.trim()} onClick={() => void run(async () => { const r = await api<{ added: number; existing: number; conflicts: string[] }>("/api/marking/import", { method: "POST", body: JSON.stringify({ itemId: item, text, receiptDocId: doc }) }); setText(""); return `Добавлено ${r.added}, уже были ${r.existing}` + (r.conflicts.length ? `, привязаны к другому товару: ${r.conflicts.length}` : ""); })}>Загрузить как «на складе»</button>{" "}
          <select value={status} onChange={(e) => setStatus(e.target.value as S)}>{(Object.keys(d.statuses) as S[]).map((s) => <option key={s} value={s}>{d.statuses[s]}</option>)}</select>{" "}
          <button disabled={!text.trim() && !sel.size} onClick={() => void run(async () => { const r = await api<{ changed: number; missing: string[] }>("/api/marking/status", { method: "POST", body: JSON.stringify(sel.size ? { codes: [...sel], status, docId: doc } : { text, status, docId: doc }) }); setSel(new Set()); return `Изменено ${r.changed}` + (r.missing.length ? `, не найдено: ${r.missing.length}` : ""); })}>Сменить статус {sel.size ? `(выбрано ${sel.size})` : "(коды из поля)"}</button>
          {item ? (
            <>
              <h2>Коды товара: {d.codes.length}</h2>
              <table><thead><tr><th><input type="checkbox" checked={!!d.codes.length && sel.size === d.codes.length} onChange={(e) => setSel(e.target.checked ? new Set(d.codes.map((c) => c.code)) : new Set())} /></th><th>Код</th><th>Статус</th><th>Источник</th><th>Приёмка</th><th>Отгрузка</th><th>Изменён</th></tr></thead>
                <tbody>{d.codes.map((c) => <tr key={c.code}><td><input type="checkbox" checked={sel.has(c.code)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(c.code); else n.delete(c.code); setSel(n); }} /></td><td style={{ fontFamily: "monospace", fontSize: 12 }}>{c.code}</td><td>{d.statuses[c.status]}</td><td>{c.source}</td><td>{c.receiptDocId ? <a href={"/documents?id=" + c.receiptDocId}>документ</a> : ""}</td><td>{c.shipmentDocId ? <a href={"/documents?id=" + c.shipmentDocId}>документ</a> : ""}</td><td>{c.changedAt ? fmtDateTime(c.changedAt) : ""}</td></tr>)}</tbody></table>
            </>
          ) : null}
        </>
      ) : <p>Загрузка…</p>}
      <CzPanel admin={user?.role === "admin"} onChange={() => void load()} />
    </section>
  );
}
