import { useEffect, useState } from "react";
import { api, download } from "./api";
import { fmtDate } from "./fmt";

type Inv = { key: string; source: "api" | "excel"; number: string; date: string; status: string; comment: string; fileName?: string; lines: number; counted: number; diffFf: number };
type Line = { itemId: string | null; sku: string; barcode: string; name: string; expected: number | null; counted: number; diffFf: number | null; ours: number | null; diffOurs: number | null; oursNow: number | null };
type Detail = { inventory: Inv; rows: Line[] };
const n = (v: number | null) => (v === null ? "—" : v.toLocaleString("ru-RU"));
const d = (v: number | null) => v === null ? "—" : <b style={{ color: v === 0 ? "inherit" : v < 0 ? "#c62828" : "#2e7d32" }}>{v > 0 ? "+" : ""}{n(v)}</b>;

export function FfInventoryPage({ isAdmin }: { isAdmin: boolean }) {
  const [f, setF] = useState({ from: "", to: "", source: "", search: "" });
  const [data, setData] = useState<{ settings: { apiEnabled: boolean }; list: Inv[] } | null>(null);
  const [sel, setSel] = useState<Detail | null>(null);
  const [onlyDiff, setOnlyDiff] = useState(true);
  const [msg, setMsg] = useState("");
  const err = (e: { message?: string }) => setMsg(String(e.message ?? e));
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const load = () => api<{ settings: { apiEnabled: boolean }; list: Inv[] }>("/api/ff-inventory?" + qs).then(setData).catch(err);
  useEffect(() => { load(); }, [qs]);
  const open = (key: string) => api<Detail>("/api/ff-inventory/item?key=" + encodeURIComponent(key)).then(setSel).catch(err);
  const upload = async (file?: File) => {
    if (!file) return;
    const b64 = await new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsDataURL(file); });
    api<{ added: number; updated: number; lines: number }>("/api/ff-inventory/import", { method: "POST", body: JSON.stringify({ name: file.name, file: b64 }) })
      .then((r) => { setMsg(`Загружено строк: ${r.lines} (${r.added ? "новая" : "обновлена"})`); load(); }).catch(err);
  };
  const fromApi = () => api<{ fetched: number; added: number; updated: number }>("/api/ff-inventory/load", { method: "POST" })
    .then((r) => { setMsg(`Из Celicom: ${r.fetched}, новых ${r.added}, обновлено ${r.updated}`); load(); }).catch(err);
  const toggle = () => api("/api/ff-inventory/settings", { method: "POST", body: JSON.stringify({ apiEnabled: !data?.settings.apiEnabled }) }).then(load).catch(err);
  const draft = () => sel && confirm("Создать ЧЕРНОВИК корректировки остатка ФФ по этой инвентаризации? Он не проводится автоматически.") &&
    api<{ lines: number; created: boolean }>("/api/ff-inventory/draft", { method: "POST", body: JSON.stringify({ key: sel.inventory.key }) })
      .then((r) => setMsg(`Черновик ${r.created ? "создан" : "обновлён"}: строк ${r.lines}. Проверьте и проведите вручную в документах.`)).catch(err);
  const del = (key: string) => confirm("Удалить загруженную инвентаризацию из списка?") && api("/api/ff-inventory/delete", { method: "POST", body: JSON.stringify({ key }) }).then(() => { setSel(null); load(); }).catch(err);
  const rows = sel ? (onlyDiff ? sel.rows.filter((r) => r.diffFf || r.diffOurs || r.itemId === null) : sel.rows) : [];
  return (
    <div>
      <h2>Инвентаризации ФФ</h2>
      <p>
        Excel-файл инвентаризации ФФ (.xlsx: колонки «Артикул» или «Штрихкод», «Факт», при наличии — «Учёт»):{" "}
        <input type="file" accept=".xlsx" onChange={(e) => void upload(e.target.files?.[0])} />{" "}
        <button disabled={!data?.settings.apiEnabled} title={data?.settings.apiEnabled ? "" : "Выключено в настройках"} onClick={fromApi}>Загрузить из Celicom</button>{" "}
        {isAdmin && <label><input type="checkbox" checked={!!data?.settings.apiEnabled} onChange={toggle} /> разрешить загрузку из API</label>}
      </p>
      <p>
        С <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /> по <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />{" "}
        <select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}><option value="">Все источники</option><option value="api">API</option><option value="excel">Excel</option></select>{" "}
        <input placeholder="Номер, артикул, штрихкод" value={f.search} onChange={(e) => setF({ ...f, search: e.target.value })} />{" "}
        <button onClick={() => download("/api/ff-inventory/xlsx?" + qs, "Инвентаризации ФФ.xlsx").catch(err)}>Выгрузить в Excel</button>
      </p>
      {msg && <p>{msg}</p>}
      <table className="table">
        <thead><tr><th>Дата</th><th>Номер</th><th>Источник</th><th>Статус</th><th>Строк</th><th>Факт, шт</th><th>Разница ФФ</th><th>Комментарий</th><th></th></tr></thead>
        <tbody>{(data?.list ?? []).map((i) => (
          <tr key={i.key} style={sel?.inventory.key === i.key ? { background: "#e3f2fd" } : undefined}>
            <td>{i.date.length > 10 ? fmtDate(i.date) : i.date}</td><td>{i.number}</td><td>{i.source === "api" ? "API" : "Excel"}</td><td>{i.status}</td><td>{n(i.lines)}</td><td>{n(i.counted)}</td><td>{d(i.diffFf)}</td><td>{i.comment || i.fileName}</td>
            <td><button onClick={() => open(i.key)}>Открыть</button> <button onClick={() => del(i.key)}>×</button></td>
          </tr>))}
          {data && !data.list.length && <tr><td colSpan={9}>Инвентаризаций нет. Загрузите файл ФФ.</td></tr>}</tbody>
      </table>
      {sel && <>
        <h3>№{sel.inventory.number} от {sel.inventory.date.slice(0, 10)}</h3>
        <p>
          <label><input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} /> только расхождения</label>{" "}
          <button onClick={() => download("/api/ff-inventory/xlsx?key=" + encodeURIComponent(sel.inventory.key), "Инвентаризация ФФ.xlsx").catch(err)}>В Excel</button>{" "}
          <button onClick={draft}>Черновик корректировки</button>
        </p>
        <p>«Наш учёт на дату» — остаток склада ФФ в системе на конец дня инвентаризации. Черновик ставит остаток = наш текущий + (факт − наш на дату).</p>
        <table className="table">
          <thead><tr><th>Артикул</th><th>Штрихкод</th><th>Товар</th><th>Учёт ФФ</th><th>Факт</th><th>Разница ФФ</th><th>Наш учёт на дату</th><th>Факт − наш</th><th>Наш сейчас</th></tr></thead>
          <tbody>{rows.map((r, k) => (
            <tr key={k} style={r.itemId === null ? { background: "#fff8e1" } : undefined}>
              <td>{r.sku}</td><td>{r.barcode}</td><td>{r.name}</td><td>{n(r.expected)}</td><td>{n(r.counted)}</td><td>{d(r.diffFf)}</td><td>{r.itemId === null ? "нет в базе" : n(r.ours)}</td><td>{d(r.diffOurs)}</td><td>{n(r.oursNow)}</td>
            </tr>))}</tbody>
        </table>
      </>}
    </div>
  );
}
