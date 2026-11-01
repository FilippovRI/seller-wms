import { Fragment, useMemo, useState } from "react";
import { api, useData } from "./api";

interface Row { itemId: string | null; sku: string; name: string; own: number; fulfillment: number; transit: number; fboBook: number; ffApi: number; reserved: number; wb: number; toClient: number; fromClient: number; total: number; flags: string[]; byWarehouse: { name: string; type: string; qty: number }[]; byWb: { name: string; qty: number }[]; card?: { nmId: string; photo: string; photoBig: string; brand: string; subject: string; title: string; vendorCode: string; dimensions: { length?: number; width?: number; height?: number; weight?: number } | null; sizes: string[]; characteristics: { name: string; value: string }[] } }
interface Limit { category: string; label: string; blockedUntil: string | null; nextAt: string | null; lastStatus: number | null; lastError: string | null }

const cols: [keyof Row, string][] = [
  ["wb", "На WB"], ["toClient", "Едет к клиенту"], ["fromClient", "Возврат от клиента"], ["ffApi", "\u0424\u0443\u043b\u0444\u0438\u043b\u043c\u0435\u043d\u0442 (API)"], ["fboBook", "FBO по учёту"],
  ["transit", "В пути"], ["fulfillment", "У фулфилмента"], ["own", "Наши склады"], ["reserved", "Резерв"], ["total", "Итого"],
];
const time = (v: string) => new Date(v).toLocaleString("ru-RU");

export function OverviewPage() {
  const { data, error, reload } = useData<{ wbAt: string | null; rows: Row[] }>("/api/overview");
  const limits = useData<{ categories: Limit[] }>("/api/wb/limits");
  const [q, setQ] = useState("");
  const [onlyFlags, setOnlyFlags] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data?.rows ?? []).filter((r) => (!onlyFlags || r.flags.length) && (!s || (r.name + " " + r.sku).toLowerCase().includes(s)));
  }, [data, q, onlyFlags]);
  const sum = (k: keyof Row) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);

  async function sync() {
    setBusy(true); setMsg("");
    try {
      const r = await api<{ rows: number; raw?: string }>("/api/wb/stocks/sync", { method: "POST" });
      setMsg("Загружено строк: " + r.rows + (r.raw ? ". Ответ WB: " + r.raw : ""));
      await reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : "Ошибка"); }
    finally { setBusy(false); limits.reload(); }
  }
  const [ffUrl, setFfUrl] = useState("");
  const [ffToken, setFfToken] = useState("");
  const ffCfg = useData<{ url: string; tokenMask: string }>("/api/ff/config");
  async function saveFf() {
    await api("/api/ff/config", { method: "POST", body: JSON.stringify({ url: ffUrl || ffCfg.data?.url, token: ffToken }) });
    setFfToken(""); setMsg("\u0421\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u043e"); ffCfg.reload();
  }
  async function syncFf() {
    setBusy(true); setMsg("");
    try {
      const r = await api<{ rows: number; total: number }>("/api/ff/stocks/sync", { method: "POST" });
      setMsg("\u0422\u043e\u0432\u0430\u0440\u043e\u0432 \u0424\u0424: " + r.rows + ", \u0448\u0442: " + r.total);
      await reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : "Error"); }
    finally { setBusy(false); }
  }
  async function syncCards() {
    setBusy(true); setMsg("");
    try {
      const r = await api<{ cards: number; created: number; linked: number }>("/api/wb/cards/sync", { method: "POST" });
      setMsg("Карточек WB: " + r.cards + ", создано товаров: " + r.created + ", связано: " + r.linked);
      await reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : "Ошибка"); }
    finally { setBusy(false); limits.reload(); }
  }
  function exportCsv() {
    const head = ["Товар", "Артикул", ...cols.map((c) => c[1]), "Расхождения"];
    const lines = [head, ...rows.map((r) => [r.name, r.sku, ...cols.map(([k]) => String(r[k])), r.flags.join("; ")])];
    const csv = "\ufeff" + lines.map((l) => l.map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(";")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = "gde-i-skolko.csv"; a.click();
  }
  const blocked = (limits.data?.categories ?? []).filter((c) => c.blockedUntil || c.nextAt || (c.lastStatus && c.lastStatus >= 400));

  return (
    <section>
      <h2>Где и сколько</h2>
      <p className="lead">Остатки WB: {data?.wbAt ? time(data.wbAt) : "ещё не загружены"}. Строки с расхождениями подсвечены, по клику — разбивка по складам.</p>
      {error ? <div className="error">{error}</div> : null}
      {msg ? <div className="error">{msg}</div> : null}
      <div className="row">
        <input placeholder="Поиск: товар, артикул" value={q} onChange={(e) => setQ(e.target.value)} />
        <label><input type="checkbox" checked={onlyFlags} onChange={(e) => setOnlyFlags(e.target.checked)} /> только расхождения</label>
        <button disabled={busy} onClick={sync}>{busy ? "Загрузка…" : "Обновить остатки WB"}</button>
        <button disabled={busy} onClick={syncCards}>Обновить карточки WB</button>
        <button disabled={busy} onClick={syncFf}>{"\u041e\u0431\u043d\u043e\u0432\u0438\u0442\u044c \u043e\u0441\u0442\u0430\u0442\u043a\u0438 \u0444\u0443\u043b\u0444\u0438\u043b\u043c\u0435\u043d\u0442\u0430"}</button>
        <details style={{ display: "inline-block" }}><summary>{"\u0424\u0424 API"}</summary>
          <input placeholder={"\u0410\u0434\u0440\u0435\u0441 \u0444\u0443\u043b\u0444\u0438\u043b\u043c\u0435\u043d\u0442\u0430"} defaultValue={ffCfg.data?.url} onChange={(e) => setFfUrl(e.target.value)} />
          <input type="password" autoComplete="off" placeholder={ffCfg.data?.tokenMask || "\u0422\u043e\u043a\u0435\u043d \u0444\u0443\u043b\u0444\u0438\u043b\u043c\u0435\u043d\u0442\u0430"} value={ffToken} onChange={(e) => setFfToken(e.target.value)} />
          <button onClick={saveFf}>{"\u0421\u043e\u0445\u0440\u0430\u043d\u0438\u0442\u044c"}</button>
        </details>
        <button onClick={exportCsv}>Excel (CSV)</button>
      </div>
      {blocked.length ? (
        <p className="lead">Лимиты WB: {blocked.map((c) => c.label + ": " + (c.blockedUntil ? "пауза до " + time(c.blockedUntil) : c.nextAt ? "след. запрос " + time(c.nextAt) : "ответ " + c.lastStatus)).join(" · ")}</p>
      ) : null}
      <div style={{ overflowX: "auto" }}>
        <table>
          <thead><tr><th>Товар</th><th>Артикул</th>{cols.map(([, l]) => <th key={l} style={{ textAlign: "right" }}>{l}</th>)}<th>Расхождения</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <Fragment key={i}>
                <tr onClick={() => setOpen(open === i ? null : i)} style={{ cursor: "pointer", background: r.flags.length ? "#fff7e0" : undefined }}>
                  <td style={{ display: "flex", gap: 8, alignItems: "center" }}>{r.card?.photo ? <img src={r.card.photo} alt="" loading="lazy" style={{ width: 36, height: 48, objectFit: "cover", borderRadius: 4 }} /> : null}<span>{r.name}{r.card ? <><br /><small style={{ color: "#888" }}>{[r.card.brand, r.card.subject, "nm " + r.card.nmId].filter(Boolean).join(" · ")}</small></> : null}</span></td><td>{r.sku}</td>
                  {cols.map(([k]) => <td key={k} style={{ textAlign: "right", fontWeight: k === "total" ? 600 : undefined }}>{Number(r[k]).toLocaleString("ru-RU")}</td>)}
                  <td>{r.flags.join("; ")}</td>
                </tr>
                {open === i ? (
                  <tr><td colSpan={cols.length + 3} style={{ fontSize: 12 }}>
                    {r.card ? (
                      <div style={{ display: "flex", gap: 12, marginBottom: 6 }}>
                        {r.card.photoBig ? <a href={r.card.photoBig} target="_blank" rel="noreferrer"><img src={r.card.photo} alt="" style={{ width: 90, borderRadius: 6 }} /></a> : null}
                        <div>
                          <div><b>{r.card.title}</b> · <a href={"https://www.wildberries.ru/catalog/" + r.card.nmId + "/detail.aspx"} target="_blank" rel="noreferrer">открыть на WB</a></div>
                          <div>Артикул продавца: {r.card.vendorCode} · Размеры: {r.card.sizes.join(", ") || "—"}</div>
                          {r.card.dimensions ? <div>Габариты: {r.card.dimensions.length}×{r.card.dimensions.width}×{r.card.dimensions.height} см, вес {r.card.dimensions.weight ?? "—"} кг</div> : null}
                          {r.card.characteristics.length ? <div>{r.card.characteristics.map((c) => c.name + ": " + c.value).join(" · ")}</div> : null}
                        </div>
                      </div>
                    ) : null}
                    {r.byWarehouse.length ? <div>Учёт: {r.byWarehouse.map((w) => w.name + ": " + w.qty).join(", ")}</div> : null}
                    {r.byWb.length ? <div>Склады WB: {r.byWb.map((w) => w.name + ": " + w.qty).join(", ")}</div> : null}
                  </td></tr>
                ) : null}
              </Fragment>
            ))}
            <tr style={{ fontWeight: 600 }}><td>Итого</td><td>{rows.length} поз.</td>{cols.map(([k]) => <td key={k} style={{ textAlign: "right" }}>{sum(k).toLocaleString("ru-RU")}</td>)}<td /></tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
