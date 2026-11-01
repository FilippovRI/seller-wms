import { FormEvent, useState } from "react";
import { menuCatalog } from "../../src/menus.ts";
import { api, useData } from "./api";
import { matches, SearchField } from "./find";
import { printLabels } from "./print";
import { useSession } from "./session";

interface Employee {
  id: string;
  name: string;
  position: string;
  badgeCode: string;
  userId: string | null;
  login: string | null;
  menus: string[];
}

export function EmployeesPage() {
  const session = useSession();
  const admin = session?.role === "admin";
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [menus, setMenus] = useState<string[]>([]);
  const [userId, setUserId] = useState("");
  const { data, error, setError, reload } = useData<{ employees: Employee[] }>("/api/employees");
  const users = useData<{ users: Array<{ id: string; login: string; role: string }> }>(admin ? "/api/users" : null);
  const current = data?.employees.find((row) => row.id === selected);
  const rows = (data?.employees ?? []).filter((row) => matches(query, [row.name, row.position, row.badgeCode, row.login]));

  function open(row: Employee | null) {
    setSelected(row?.id ?? "");
    setMenus(row?.menus ?? []);
    setUserId(row?.userId ?? "");
    setError("");
  }

  function toggleMenu(path: string) {
    setMenus((currentMenus) => currentMenus.includes(path) ? currentMenus.filter((item) => item !== path) : [...currentMenus, path]);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    try {
      const saved = await api<Employee>(selected ? `/api/employees/${selected}` : "/api/employees", {
        method: selected ? "PATCH" : "POST",
        body: JSON.stringify({
          name: form.get("name"),
          position: form.get("position"),
          badgeCode: form.get("badgeCode"),
          userId,
          menus,
        }),
      });
      open(saved);
      await reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка");
    }
  }

  function printBadge(row: Employee) {
    const problem = printLabels([{ title: row.name, subtitle: row.position || "Сотрудник склада", code: row.badgeCode }], "qr");
    if (problem) setError(problem);
  }

  return (
    <section>
      <h2>Сотрудники склада</h2>
      <p className="lead">Если сотрудник связан с пользователем, в меню остаются только отмеченные пункты. Роль по-прежнему закрывает разделы, которые ей недоступны. QR-бейдж печатается по коду сотрудника.</p>
      {error ? <div className="error">{error}</div> : null}
      {admin ? (
        <form className="panel" key={current?.id ?? "new"} onSubmit={(event) => void save(event)}>
          <div className="row">
            <label>Имя<input name="name" required defaultValue={current?.name ?? ""} /></label>
            <label>Должность<input name="position" defaultValue={current?.position ?? ""} /></label>
            <label>Код бейджа<input name="badgeCode" defaultValue={current?.badgeCode ?? ""} placeholder="создастся сам" /></label>
            <label>Пользователь
              <select value={userId} onChange={(event) => setUserId(event.target.value)}>
                <option value="">Не связан</option>
                {(users.data?.users ?? []).map((user) => <option key={user.id} value={user.id}>{user.login}</option>)}
              </select>
            </label>
            <button>{selected ? "Записать" : "Добавить"}</button>
            {selected ? <button className="ghost" type="button" onClick={() => open(null)}>Новый</button> : null}
          </div>
          <h3>Доступность меню</h3>
          {menuCatalog.map(([path, label]) => (
            <label key={path} className="checkline">
              <input type="checkbox" checked={menus.includes(path)} onChange={() => toggleMenu(path)} />
              {label}
            </label>
          ))}
        </form>
      ) : null}
      <SearchField value={query} onChange={setQuery} />
      <table>
        <thead><tr><th>Имя</th><th>Должность</th><th>Код бейджа</th><th>Пользователь</th><th></th></tr></thead>
        <tbody>{rows.map((row) => (
          <tr key={row.id}>
            <td>{admin ? <button className={row.id === selected ? "" : "ghost"} type="button" onClick={() => open(row)}>{row.name}</button> : row.name}</td>
            <td>{row.position || "—"}</td>
            <td>{row.badgeCode}</td>
            <td>{row.login || "—"}</td>
            <td>
              <button className="ghost" type="button" onClick={() => printBadge(row)}>Печать бейджа</button>
              {admin ? <button className="ghost" type="button" onClick={() => {
                if (!window.confirm(`Удалить сотрудника ${row.name}?`)) return;
                void api(`/api/employees/${row.id}`, { method: "DELETE" }).then(() => { if (selected === row.id) open(null); return reload(); }).catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка"));
              }}>Удалить</button> : null}
            </td>
          </tr>
        ))}</tbody>
      </table>
    </section>
  );
}
