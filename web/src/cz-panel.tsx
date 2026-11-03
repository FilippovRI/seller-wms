import { useEffect, useState } from "react";
import { api } from "./api";
import { fmtDateTime } from "./fmt";

interface Cz { inn: string; mode: "sandbox" | "prod"; allowProd: boolean; productGroup: string; signMode: "manual" | "cryptopro"; certThumbprint: string; cryptcpPath: string; hasToken: boolean; tokenExpires?: string; baseUrl: string }
interface Fbs { code: string; short: string; orderId: string; createdAt: string; sentAt: string | null }
const err = (e: unknown) => (e instanceof Error ? e.message : "Ошибка");

export function CzPanel({ admin, onChange }: { admin: boolean; onChange: () => void }) {
  const [s, setS] = useState<Cz | null>(null);
  const [msg, setMsg] = useState("");
  const [sig, setSig] = useState({ uuid: "", data: "", signature: "" });
  const [order, setOrder] = useState("");
  const [codes, setCodes] = useState("");
  const [fbs, setFbs] = useState<Fbs[]>([]);
  const loadFbs = async () => { try { setFbs(await api<Fbs[]>("/api/marking/fbs" + (order ? "?orderId=" + order : ""))); } catch (e) { setMsg(err(e)); } };
  useEffect(() => { if (admin) api<Cz>("/api/admin/cz").then(setS).catch((e) => setMsg(err(e))); void loadFbs(); }, []);
  const save = async (patch: Partial<Cz> & { token?: string }) => { try { setS(await api<Cz>("/api/admin/cz", { method: "POST", body: JSON.stringify(patch) })); setMsg("Сохранено"); } catch (e) { setMsg(err(e)); } };
  const upload = async (f: File) => {
    const file = await new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsDataURL(f); });
    try { const r = await api<{ added: number; existing: number; conflicts: string[]; unmatched: string[]; total: number }>("/api/marking/import-file", { method: "POST", body: JSON.stringify({ name: f.name, file }) });
      setMsg(`Кодов в файле: ${r.total}, добавлено: ${r.added}, уже были: ${r.existing}, конфликтов: ${r.conflicts.length}, без товара (GTIN не совпал со штрихкодом): ${r.unmatched.length}`); onChange();
    } catch (e) { setMsg(err(e)); }
  };
  const bind = async () => {
    try { const r = await api<{ added: number; errors: string[] }>("/api/marking/fbs/" + order.trim(), { method: "POST", body: JSON.stringify({ text: codes }) });
      setMsg(`Привязано: ${r.added}` + (r.errors.length ? ". Ошибки: " + r.errors.join("; ") : "")); setCodes(""); await loadFbs(); onChange();
    } catch (e) { setMsg(err(e)); }
  };
  return (
    <div>
      <h2>ГИС МТ (True API)</h2>
      {msg ? <p>{msg}</p> : null}
      {admin && s ? (
        <fieldset>
          <legend>Подключение {s.mode === "sandbox" ? "(песочница)" : <b>(БОЕВОЙ контур)</b>}</legend>
          <p><label>ИНН ИП <input defaultValue={s.inn} onBlur={(e) => e.target.value !== s.inn && void save({ inn: e.target.value })} /></label>{" "}
            <label>Товарная группа <select value={s.productGroup} onChange={(e) => void save({ productGroup: e.target.value })}><option value="chemistry">Бытовая химия (chemistry)</option><option value="cosmetics">Косметика (perfumery/cosmetics)</option><option value="sanitary">Санитарно-гигиенические (бумажные)</option></select></label></p>
          <p><label>Режим <select value={s.mode} onChange={(e) => void save({ mode: e.target.value as Cz["mode"] })}><option value="sandbox">Песочница</option><option value="prod">Боевой</option></select></label>{" "}
            <label><input type="checkbox" checked={s.allowProd} onChange={(e) => void save({ allowProd: e.target.checked, ...(e.target.checked ? {} : { mode: "sandbox" as const }) })} /> Разрешить боевой контур</label></p>
          <p>Подпись: <select value={s.signMode} onChange={(e) => void save({ signMode: e.target.value as Cz["signMode"] })}><option value="manual">Вручную (вставить подпись)</option><option value="cryptopro">КриптоПро на сервере (cryptcp)</option></select>{" "}
            {s.signMode === "cryptopro" ? <><input placeholder="Путь к cryptcp.exe" defaultValue={s.cryptcpPath} onBlur={(e) => void save({ cryptcpPath: e.target.value })} /> <input placeholder="Отпечаток сертификата" defaultValue={s.certThumbprint} onBlur={(e) => void save({ certThumbprint: e.target.value })} /></> : null}</p>
          <p>Токен: {s.hasToken ? `действует до ${fmtDateTime(s.tokenExpires ?? "")}` : "нет"}{" "}
            <button onClick={async () => { try { const k = await api<{ uuid: string; data: string }>("/api/admin/cz/auth-key", { method: "POST" }); setSig({ ...sig, uuid: k.uuid, data: k.data }); } catch (e) { setMsg(err(e)); } }}>Получить данные для подписи</button>{" "}
            {s.signMode === "cryptopro" ? <button onClick={async () => { try { setS(await api<Cz>("/api/admin/cz/signin", { method: "POST", body: "{}" })); setMsg("Вход выполнен"); } catch (e) { setMsg(err(e)); } }}>Войти по УКЭП</button> : null}</p>
          {sig.uuid && s.signMode === "manual" ? <p><small>Подпишите строку присоединённой подписью (CAdES) и вставьте base64: <code>{sig.data}</code></small><br />
            <textarea rows={3} cols={80} value={sig.signature} onChange={(e) => setSig({ ...sig, signature: e.target.value })} /><br />
            <button onClick={async () => { try { setS(await api<Cz>("/api/admin/cz/signin", { method: "POST", body: JSON.stringify({ uuid: sig.uuid, signature: sig.signature }) })); setSig({ uuid: "", data: "", signature: "" }); setMsg("Вход выполнен"); } catch (e) { setMsg(err(e)); } }}>Отправить подпись</button></p> : null}
        </fieldset>
      ) : null}
      <fieldset>
        <legend>Загрузка КИЗ из файла (CSV, TXT, Excel)</legend>
        <p><input type="file" accept=".csv,.txt,.xlsx" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} /><br />
          <small>Коды раскладываются по товарам по GTIN (совпадение со штрихкодом товара). Файл из личного кабинета ЧЗ или от производителя.</small></p>
      </fieldset>
      <fieldset>
        <legend>КИЗ для сборочных заданий FBS</legend>
        <p><label>№ задания WB <input value={order} onChange={(e) => setOrder(e.target.value)} /></label> <button onClick={() => void loadFbs()}>Показать</button></p>
        <p><textarea rows={3} cols={80} placeholder="Коды (по одному в строке, можно сканером)" value={codes} onChange={(e) => setCodes(e.target.value)} /><br />
          <button disabled={!order || !codes.trim()} onClick={() => void bind()}>Привязать к заданию</button>{" "}
          <small>Передача кодов в WB (meta/sgtin) пока не выполняется — только учёт.</small></p>
        <table><thead><tr><th>Задание</th><th>Код</th><th>Привязан</th><th>Передан в WB</th><th></th></tr></thead>
          <tbody>{fbs.map((c) => <tr key={c.code}><td>{c.orderId}</td><td><small>{c.short}</small></td><td>{fmtDateTime(c.createdAt)}</td><td>{c.sentAt ? fmtDateTime(c.sentAt) : "нет"}</td>
            <td>{c.sentAt ? null : <button onClick={async () => { try { await api("/api/marking/fbs-code?code=" + encodeURIComponent(c.code), { method: "DELETE" }); await loadFbs(); onChange(); } catch (e) { setMsg(err(e)); } }}>Отвязать</button>}</td></tr>)}</tbody></table>
      </fieldset>
    </div>
  );
}
