import { FormEvent, useState } from "react";
import { api, useData } from "./api";
import { matches, SearchField, useFind } from "./find";
import { useSession } from "./session";
import { fmtDate } from "./fmt";

type TokenView = {
  configured: boolean;
  mask: string;
  type: string;
  expiresAt: string;
  categories: string[];
  warning: string;
};

type Company = {
  id: string;
  name: string;
  kind: "legal" | "person";
  inn: string;
  kpp: string;
  isPrimary: boolean;
  wbWarehouseId: string;
  marketplace: TokenView | null;
  finance: TokenView | null;
};

const kindLabel: Record<Company["kind"], string> = {
  legal: "Юридическое лицо",
  person: "Физическое лицо",
};

function tokenLine(token: TokenView | null) {
  if (!token) return "не задан";
  const until = fmtDate(token.expiresAt);
  return `${token.mask} · ${token.type} · до ${until}${token.warning ? ` · ${token.warning}` : ""}`;
}

export function CompaniesPage() {
  const session = useSession();
  const admin = session?.role === "admin";
  const { data, error, setError, reload } = useData<{ companies: Company[] }>("/api/companies");
  const { query, setQuery } = useFind();
  const [kind, setKind] = useState<Company["kind"]>("legal");
  const [selected, setSelected] = useState("");
  const [info, setInfo] = useState("");
  const current = data?.companies.find((company) => company.id === selected);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const body = {
      name: form.get("name"),
      kind: form.get("kind"),
      inn: form.get("inn"),
      kpp: form.get("kpp"),
      wbWarehouseId: form.get("wbWarehouseId"),
      wbToken: form.get("wbToken"),
      wbFinanceToken: form.get("wbFinanceToken"),
    };
    try {
      const saved = await api<Company>(selected ? `/api/companies/${selected}` : "/api/companies", {
        method: selected ? "PATCH" : "POST",
        body: JSON.stringify(body),
      });
      setSelected(saved.id);
      setError("");
      setInfo("Организация записана. Токен на экране остаётся маской.");
      formEl.reset();
      await reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка");
    }
  }

  async function ping(slot: "marketplace" | "finance") {
    if (!current) return;
    try {
      await api(`/api/companies/${current.id}/ping`, { method: "POST", body: JSON.stringify({ slot }) });
      setError("");
      setInfo(slot === "finance" ? "Финансовый токен принят Wildberries." : "Токен маркетплейса принят Wildberries.");
    } catch (reason) {
      setInfo("");
      setError(reason instanceof Error ? reason.message : "Ошибка");
    }
  }

  const rows = (data?.companies ?? []).filter((company) => matches(query, [company.name, company.inn, company.kpp, kindLabel[company.kind]]));

  return (
    <section>
      <h2>Организации</h2>
      <p className="lead">Своя организация: юридическое лицо с ИНН и КПП или физическое лицо с ИНН. Основная подставляется в новые документы. У каждой организации два токена Wildberries: для склада без финансов и отдельно для финансов.</p>
      {error ? <div className="error">{error}</div> : null}
      {info ? <p className="lead">{info}</p> : null}
      {admin ? (
        <form className="panel" key={current?.id ?? "new"} onSubmit={(event) => void save(event)}>
          <div className="row">
            <label>Название<input name="name" required defaultValue={current?.name ?? ""} /></label>
            <label>Лицо
              <select name="kind" aria-label="Юридическое или физическое лицо" value={kind} onChange={(event) => setKind(event.target.value as Company["kind"])}>
                <option value="legal">Юридическое лицо</option>
                <option value="person">Физическое лицо</option>
              </select>
            </label>
            <label>ИНН<input name="inn" required defaultValue={current?.inn ?? ""} inputMode="numeric" /></label>
            {kind === "legal" ? <label>КПП<input name="kpp" required defaultValue={current?.kpp ?? ""} inputMode="numeric" /></label> : null}
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <label>Склад WB<input name="wbWarehouseId" defaultValue={current?.wbWarehouseId ?? ""} placeholder="id склада продавца" /></label>
            <label>Токен без финансов<input name="wbToken" type="password" autoComplete="off" placeholder={current?.marketplace?.mask || "Маркетплейс, чтение и запись"} /></label>
            <label>Токен с финансами<input name="wbFinanceToken" type="password" autoComplete="off" placeholder={current?.finance?.mask || "Категория Финансы"} /></label>
            <button>{selected ? "Записать" : "Добавить"}</button>
            {selected ? <button className="ghost" type="button" onClick={() => { setSelected(""); setKind("legal"); }}>Новая</button> : null}
          </div>
        </form>
      ) : null}
      <SearchField value={query} onChange={setQuery} />
      <table>
        <thead><tr><th>Название</th><th>Лицо</th><th>ИНН</th><th>КПП</th><th>Основная</th><th>Токен склада</th><th>Токен финансов</th></tr></thead>
        <tbody>
          {rows.map((company) => (
            <tr key={company.id}>
              <td><button className={company.id === selected ? "" : "ghost"} type="button" onClick={() => { setSelected(company.id); setKind(company.kind); }}>{company.name}</button></td>
              <td>{kindLabel[company.kind]}</td>
              <td>{company.inn}</td>
              <td>{company.kpp || "—"}</td>
              <td>{company.isPrimary ? "Да" : "—"}</td>
              <td>{tokenLine(company.marketplace)}</td>
              <td>{tokenLine(company.finance)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {admin && current ? (
        <div className="row" style={{ marginTop: 12 }}>
          <button type="button" disabled={current.isPrimary} onClick={() => {
            void api(`/api/companies/${current.id}/primary`, { method: "POST", body: "{}" }).then(() => { setInfo(`${current.name} назначена основной.`); return reload(); }).catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка"));
          }}>Назначить основной</button>
          <button className="ghost" type="button" onClick={() => void ping("marketplace")} disabled={!current.marketplace}>Проверить токен склада</button>
          <button className="ghost" type="button" onClick={() => void ping("finance")} disabled={!current.finance}>Проверить токен финансов</button>
          <button className="ghost" type="button" onClick={() => {
            if (!current || !window.confirm(`Удалить организацию ${current.name}?`)) return;
            void api(`/api/companies/${current.id}`, { method: "DELETE" }).then(() => { setSelected(""); return reload(); }).catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка"));
          }}>Удалить</button>
        </div>
      ) : null}
    </section>
  );
}
