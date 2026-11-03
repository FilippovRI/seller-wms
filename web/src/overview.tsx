import { Fragment, useEffect, useMemo, useState } from "react";
import { api, useData } from "./api";
import { daysAgo, fmtDate, fmtDateTime, isoDay } from "./fmt";
import { PeriodPicker, periodDays, type Period } from "./period";

interface Row { nmId?: string; sold?: number; ffShare?: number | null; soldFf?: number | null; soldOwn?: number | null; cover?: number | null; itemId: string | null; sku: string; name: string; own: number; fulfillment: number; transit: number; fboBook: number; ffApi: number; reserved: number; wb: number; toClient: number; fromClient: number; total: number; nvrsk?: number; manual?: number | null; manualDiff?: number | null; flags: string[]; byWarehouse: { name: string; type: string; qty: number }[]; byWb: { name: string; qty: number }[]; card?: { nmId: string; photo: string; photoBig: string; brand: string; subject: string; title: string; vendorCode: string; dimensions: { length?: number; width?: number; height?: number; weight?: number } | null; sizes: string[]; characteristics: { name: string; value: string }[] } }
interface Limit { category: string; label: string; blockedUntil: string | null; nextAt: string | null; lastStatus: number | null; lastError: string | null }

const cols: [keyof Row, string, string][] = [
  ["wb", "На WB", "Остаток на складах Wildberries (WB, отчёт «Остатки на складах»). Загружается кнопкой «Обновить остатки WB» и каждое утро."],
  ["toClient", "Едет к клиенту", "WB: товар в пути к покупателю."],
  ["fromClient", "Возврат от клиента", "WB: товар в пути от покупателя обратно на склад WB."],
  ["ffApi", "ФФ — по программе ФФ", "Остаток на складе фулфилмента по выгрузке из программы ФФ (Селиком). Кнопка «Обновить остатки фулфилмента». Именно эта цифра идёт в «Итого»."],
  ["fulfillment", "ФФ — по нашим документам", "Остаток склада фулфилмента по документам в нашей программе (поступления, перемещения на ФФ, отгрузки с ФФ). Нужен для сверки: должен совпадать с «ФФ — по программе ФФ»."],
  ["fboBook", "FBO по документам", "Остаток на складах WB по нашим документам. Если документы по FBO не ведутся — всегда 0, не сравнивается."],
  ["transit", "В пути", "Товар в пути между складами по нашим документам (перемещение отправлено, но не принято)."],
  ["own", "Наши склады (всего)", "Остаток на наших складах по документам. Включает НВРСК."],
  ["nvrsk", "из них НВРСК", "Часть «Наших складов», которая лежит на НВРСК. В «Итого» отдельно не прибавляется — уже входит в «Наши склады»."],
  ["reserved", "Резерв", "Зарезервировано под заказы (FBS) на наших складах. Входит в остаток, не прибавляется."],
  ["total", "Итого (все места)", "Наши склады + ФФ по программе ФФ (если выгрузки ФФ нет — по нашим документам) + в пути + на WB + едет к клиенту + возврат от клиента."],
  ["manual", "Ручной учёт ФФ", "Остаток ФФ из ручной таблицы (лист «Остатки»: пришло на ФФ − ушло с ФФ). Только ФФ, без НВРСК."],
  ["manualDiff", "ФФ − ручной учёт", "«ФФ — по программе ФФ» минус «Ручной учёт ФФ». 0 — совпадает; плюс — в программе ФФ больше, чем в ручной таблице; минус — меньше."],
];
const time = (v: string) => fmtDateTime(v);
const coverText = (c: number | null | undefined) => c === null || c === undefined ? "—" : c > 999 ? "999+" : String(Math.round(c));

export function OverviewPage() {
  const { data, error, reload } = useData<{ wbAt: string | null; rows: Row[]; sales?: Record<string, Record<string, number>>; salesTo?: string | null }>("/api/overview");
  const [p, setP] = useState<Period>({ from: daysAgo(29), to: isoDay(new Date()) });
  const limits = useData<{ categories: Limit[] }>("/api/wb/limits");
  const [q, setQ] = useState("");
  const [onlyFlags, setOnlyFlags] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  useEffect(() => { if (!photo) return; const k = (e: KeyboardEvent) => { if (e.key === "Escape") setPhoto(null); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [photo]);
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    const days = periodDays(p, "2024-01-01");
    return (data?.rows ?? []).filter((r) => (!onlyFlags || r.flags.length) && (!s || (r.name + " " + r.sku).toLowerCase().includes(s))).map((r) => {
      const byDay = (r.nmId && data?.sales?.[r.nmId]) || {};
      let sold = 0;
      for (const [d, v] of Object.entries(byDay)) if ((!p.from || d >= p.from) && (!p.to || d <= p.to)) sold += v;
      const soldFf = r.ffShare === null || r.ffShare === undefined ? null : Math.round(sold * r.ffShare);
      return { ...r, sold, soldFf, soldOwn: soldFf === null ? null : sold - soldFf, cover: sold > 0 ? r.total / (sold / days) : null };
    });
  }, [data, q, onlyFlags, p]);
  const fmtN = (v: unknown) => { const n = typeof v === "number" ? v : v === null || v === undefined || v === "" ? NaN : Number(v); return Number.isFinite(n) ? n.toLocaleString("ru-RU") : "\u2014"; };
const csvN = (v: unknown) => { const n = Number(v); return v === null || v === undefined || !Number.isFinite(n) ? "" : String(n); };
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
    const head = ["Товар", "Артикул", ...cols.map((c) => c[1]), "Продано за период", "Дней хватит", "Расхождения"];
    const lines = [head, ...rows.map((r) => [r.name, r.sku, ...cols.map(([k]) => csvN(r[k])), csvN(r.sold ?? 0), coverText(r.cover), r.flags.join("; ")])];
    const csv = "\ufeff" + lines.map((l) => l.map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(";")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = "gde-i-skolko.csv"; a.click();
  }
  const blocked = (limits.data?.categories ?? []).filter((c) => c.blockedUntil || c.nextAt || (c.lastStatus && c.lastStatus >= 400));

  return (
    <section>
      <h2>Где и сколько</h2>
      <p className="lead">Остатки WB: {data?.wbAt ? time(data.wbAt) : "ещё не загружены"}. Строки с расхождениями подсвечены, по клику — разбивка по складам. Наведите курсор на заголовок колонки — появится пояснение, откуда цифра. Продажи — по отчётам WB о реализации{data?.salesTo ? " (данные до " + fmtDate(data.salesTo) + ")" : ""}; «Дней хватит» = текущий итог ÷ средние продажи в день за период.</p>
      <PeriodPicker value={p} onChange={setP} />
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
          <thead><tr><th>Товар</th><th>Артикул</th>{cols.map(([, l, t]) => <th key={l} title={t} style={{ textAlign: "right", cursor: "help" }}>{l}</th>)}<th style={{ textAlign: "right" }} title="Продажи минус возвраты по отчётам WB о реализации за выбранный период.">Продано за период</th><th style={{ textAlign: "right" }} title={"\u041e\u0446\u0435\u043d\u043a\u0430 \u043f\u0440\u043e\u043f\u043e\u0440\u0446\u0438\u043e\u043d\u0430\u043b\u044c\u043d\u043e \u043f\u0440\u0438\u0451\u043c\u043a\u0435 WB \u0438\u0437 \u0441\u0432\u043e\u0438\u0445 \u043f\u043e\u0441\u0442\u0430\u0432\u043e\u043a \u0438 \u0438\u0437 \u043f\u043e\u0441\u0442\u0430\u0432\u043e\u043a \u0424\u0424"}>{"\u0418\u0437 \u043d\u0438\u0445 \u0441\u0432\u043e\u0438"}</th><th style={{ textAlign: "right" }}>{"\u0418\u0437 \u043d\u0438\u0445 \u0447\u0435\u0440\u0435\u0437 \u0424\u0424"}</th><th style={{ textAlign: "right" }} title="Итого ÷ средние продажи в день за выбранный период.">Дней хватит</th><th title="Что не сходится по строке: «ФФ: программа ФФ − наш учёт» (ФФ по программе ФФ − ФФ по нашим документам), «ФФ − ручной учёт», «WB − учёт FBO» (только если FBO ведётся в документах), «нет в номенклатуре».">Расхождения</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <Fragment key={i}>
                <tr onClick={() => setOpen(open === i ? null : i)} style={{ cursor: "pointer", background: r.flags.length ? "#fff7e0" : undefined }}>
                  <td style={{ display: "flex", gap: 8, alignItems: "center" }}>{r.card?.photo ? <img src={r.card.photo} alt="" loading="lazy" onClick={(e) => { e.stopPropagation(); setPhoto(r.card?.photoBig || r.card?.photo || null); }} style={{ cursor: "zoom-in",  width: 36, height: 48, objectFit: "cover", borderRadius: 4 }} /> : null}<span>{r.name}{r.card ? <><br /><small style={{ color: "#888" }}>{[r.card.brand, r.card.subject, "nm " + r.card.nmId].filter(Boolean).join(" · ")}</small></> : null}</span></td><td>{r.sku}</td>
                  {cols.map(([k]) => <td key={k} style={{ textAlign: "right", fontWeight: k === "total" ? 600 : undefined }}>{fmtN(r[k])}</td>)}
                  <td style={{ textAlign: "right" }}>{fmtN(r.sold ?? 0)}</td><td style={{ textAlign: "right" }}>{r.soldOwn === null || r.soldOwn === undefined ? "\u2014" : fmtN(r.soldOwn)}</td><td style={{ textAlign: "right" }} title={r.ffShare === null || r.ffShare === undefined ? "" : "\u0434\u043e\u043b\u044f \u0424\u0424 " + Math.round(r.ffShare * 100) + "%"}>{r.soldFf === null || r.soldFf === undefined ? "\u2014" : fmtN(r.soldFf)}</td>
                  <td style={{ textAlign: "right", color: r.cover !== null && r.cover !== undefined && r.cover < 14 ? "#c00" : undefined }}>{coverText(r.cover)}</td>
                  <td>{r.flags.join("; ")}</td>
                </tr>
                {open === i ? (
                  <tr><td colSpan={cols.length + 7} style={{ fontSize: 12 }}>
                    {r.card ? (
                      <div style={{ display: "flex", gap: 12, marginBottom: 6 }}>
                        {r.card.photo ? <img src={r.card.photo} alt="" onClick={() => setPhoto(r.card?.photoBig || r.card?.photo || null)} style={{ width: 90, borderRadius: 6, cursor: "zoom-in" }} /> : null}
                        <div>
                          <div><b>{r.card.title}</b> · <a href={"https://www.wildberries.ru/catalog/" + r.card.nmId + "/detail.aspx"} target="_blank" rel="noreferrer">открыть на WB</a></div>
                          <div>Артикул продавца: {r.card.vendorCode} · Размеры: {r.card.sizes.join(", ") || "—"}</div>
                          {r.card.dimensions ? <div>Габариты: {r.card.dimensions.length}×{r.card.dimensions.width}×{r.card.dimensions.height} см, вес {r.card.dimensions.weight ?? "—"} кг</div> : null}
                          {r.card.characteristics.length ? <div>{r.card.characteristics.map((c) => c.name + ": " + c.value).join(" · ")}</div> : null}
                        </div>
                      </div>
                    ) : null}
                    {r.byWarehouse.length ? <div>Учёт: {r.byWarehouse.map((w) => w.name + ": " + w.qty).join(", ")}</div> : null}
                    {r.byWb.length ? <details open={r.byWb.length <= 6} style={{ marginTop: 4 }}><summary>Склады WB: {r.byWb.length}, всего {fmtN(r.byWb.reduce((a, w) => a + (Number(w.qty) || 0), 0))} шт.</summary><table style={{ width: "auto", fontSize: 12 }}><tbody>{[...r.byWb].sort((a, b) => b.qty - a.qty).map((w) => <tr key={w.name}><td>{w.name}</td><td style={{ textAlign: "right" }}>{fmtN(w.qty)}</td></tr>)}</tbody></table></details> : null}
                  </td></tr>
                ) : null}
              </Fragment>
            ))}
            <tr style={{ fontWeight: 600 }}><td>Итого</td><td>{rows.length} поз.</td>{cols.map(([k]) => <td key={k} style={{ textAlign: "right" }}>{fmtN(sum(k))}</td>)}<td style={{ textAlign: "right" }}>{fmtN(sum("sold"))}</td><td style={{ textAlign: "right" }}>{fmtN(sum("soldOwn"))}</td><td style={{ textAlign: "right" }}>{fmtN(sum("soldFf"))}</td><td /><td /></tr>
          </tbody>
        </table>
      </div>
      {photo ? (
        <div className="lightbox" onClick={() => setPhoto(null)}>
          <img src={photo} alt="" onClick={(e) => e.stopPropagation()} className="lightbox-img" />
          <button type="button" aria-label="Закрыть" className="lightbox-close" onClick={() => setPhoto(null)}>×</button>
        </div>
      ) : null}
    </section>
  );
}
