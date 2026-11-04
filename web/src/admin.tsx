import { FormEvent, useState } from "react";
import { api, useData } from "./api";
import { matches, SearchField } from "./find";

function Note({ text }: { text: string }) {
  if (!text) return null;
  return <div className="error">{text}</div>;
}

export function UsersPage() {
  const [userQuery, setUserQuery] = useState("");
  const { data, error, setError, reload } = useData<{ users: Array<{ id: string; login: string; role: string; warehouse_id: string | null }> }>("/api/users");
  const warehouses = useData<{ warehouses: Array<{ id: string; name: string; type: string }> }>("/api/warehouses");
  const fulfillment = warehouses.data?.warehouses.filter((warehouse) => warehouse.type === "fulfillment") ?? [];
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    try {
      await api("/api/users", {
        method: "POST",
        body: JSON.stringify({
          login: form.get("login"),
          password: form.get("password"),
          role: form.get("role"),
          warehouseId: form.get("warehouseId") || null,
        }),
      });
      formEl.reset();
      setError("");
      await reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Ошибка"); }
  }
  const roleName: Record<string, string> = { admin: "Администратор", warehouse: "Кладовщик", fulfillment: "Фулфилмент" };
  return (
    <section>
      <h2>Пользователи и роли</h2>
      <p className="lead">Пароль хранится только в виде хеша. После создания его нельзя прочитать.</p>
      <Note text={error} />
      <SearchField value={userQuery} onChange={setUserQuery} />
      <form className="panel row" onSubmit={create}>
        <label>Логин<input name="login" required /></label>
        <label>Пароль<input name="password" type="password" required /></label>
        <label>Роль
          <select name="role">
            <option value="manager">{"\u041c\u0435\u043d\u0435\u0434\u0436\u0435\u0440"}</option>
<option value="warehouse">Кладовщик</option>
            <option value="fulfillment">Пользователь фулфилмента</option>
            <option value="admin">Администратор</option>
          </select>
        </label>
        <label>Склад фулфилмента
          <select name="warehouseId">
            <option value="">Не нужен</option>
            {fulfillment.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}
          </select>
        </label>
        <button>Создать</button>
      </form>
      <table>
        <thead><tr><th>Логин</th><th>Роль</th></tr></thead>
        <tbody>{data?.users.filter((user) => matches(userQuery, [user.login, roleName[user.role], user.role])).map((user) => <tr key={user.id}><td>{user.login}</td><td>{roleName[user.role] ?? user.role}</td></tr>)}</tbody>
      </table>
    </section>
  );
}

const fields: Record<string, Array<[string, string]>> = {
  ozon: [["clientId", "Client-Id"], ["apiKey", "Api-Key"], ["warehouseId", "Склад Ozon"]],
  wildberries: [["token", "Токен"], ["warehouseId", "Склад WB"]],
  yandex_market: [["apiKey", "Api-Key"], ["campaignId", "Кампания"]],
};

export function TokensPage() {
  const [tokenQuery, setTokenQuery] = useState("");
  const accounts = useData<{ accounts: Array<{ id: string; platform: string; name: string; credentials: Record<string, string> }> }>("/api/marketplace/accounts");
  const tokens = useData<{ warehouses: Array<{ id: string; name: string; configured: boolean; tokenMask: string }> }>("/api/admin/fulfillment-tokens");
  const [error, setError] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  async function saveAccount(id: string, platform: string) {
    const credentials: Record<string, string> = {};
    for (const [key] of fields[platform] ?? []) {
      const value = drafts[`${id}:${key}`];
      if (value) credentials[key] = value;
    }
    try {
      await api(`/api/marketplace/accounts/${id}`, { method: "PATCH", body: JSON.stringify({ credentials }) });
      setDrafts({});
      setError("");
      await accounts.reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Ошибка"); }
  }

  async function saveFulfillment(id: string) {
    try {
      await api(`/api/admin/fulfillment-tokens/${id}`, { method: "PATCH", body: JSON.stringify({ apiToken: drafts[`ff:${id}`] }) });
      setError("");
      await tokens.reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Ошибка"); }
  }

  return (
    <section>
      <h2>Токены кабинетов</h2>
      <p className="lead">Секрет сохраняется в организации и дальше показывается маской. Живой обмен маркетплейса и приём файла фулфилмента берут его отсюда.</p>
      <Note text={error || accounts.error || tokens.error} />
      <SearchField value={tokenQuery} onChange={setTokenQuery} />
      {accounts.data?.accounts.filter((account) => matches(tokenQuery, [account.name, account.platform, ...Object.keys(account.credentials)])).map((account) => (
        <form key={account.id} className="panel" onSubmit={(event) => { event.preventDefault(); void saveAccount(account.id, account.platform); }}>
          <strong>{account.name}</strong>
          <div className="row" style={{ marginTop: 8 }}>
            {(fields[account.platform] ?? []).map(([key, label]) => (
              <label key={key}>{label}
                <input
                  aria-label={`${account.name} ${label}`}
                  placeholder={account.credentials[key] || "не задан"}
                  value={drafts[`${account.id}:${key}`] ?? ""}
                  onChange={(event) => setDrafts({ ...drafts, [`${account.id}:${key}`]: event.target.value })}
                />
              </label>
            ))}
            <button>Сохранить</button>
          </div>
          {Object.entries(account.credentials).length ? <p>Сейчас: {Object.entries(account.credentials).map(([key, value]) => `${key} ${value}`).join(", ")}</p> : null}
        </form>
      ))}
      <h2>API фулфилмента</h2>
      {tokens.data?.warehouses.filter((warehouse) => matches(tokenQuery, [warehouse.name, warehouse.tokenMask])).map((warehouse) => (
        <form key={warehouse.id} className="panel row" onSubmit={(event) => { event.preventDefault(); void saveFulfillment(warehouse.id); }}>
          <strong>{warehouse.name}</strong>
          <label>Токен
            <input aria-label={`Токен ${warehouse.name}`} placeholder={warehouse.tokenMask || "не задан"} value={drafts[`ff:${warehouse.id}`] ?? ""} onChange={(event) => setDrafts({ ...drafts, [`ff:${warehouse.id}`]: event.target.value })} />
          </label>
          <button>Сохранить</button>
        </form>
      ))}
    </section>
  );
}

export function FulfillmentDesk() {
  const [deskQuery, setDeskQuery] = useState("");
  const [text, setText] = useState("WATER,1");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const sessionWarehouses = useData<{ warehouses: Array<{ id: string; name: string; type: string }> }>("/api/warehouses");
  const docs = useData<{ documents: Array<{ id: string; number: number; status: string; payload: { toWarehouseId?: string | null } }> }>("/api/documents?type=transfer");
  const balances = useData<{ rows: Array<{ sku: string; onHand: number; warehouseName: string }> }>("/api/balances");

  async function upload(body: string) {
    const warehouse = sessionWarehouses.data?.warehouses.find((item) => item.type === "fulfillment");
    if (!warehouse) throw new Error("Склад фулфилмента не найден");
    await api(`/api/fulfillment/${warehouse.id}/upload`, { method: "POST", body: JSON.stringify({ text: body }) });
    setInfo(`Остаток проведён для склада «${warehouse.name}».`);
    await balances.reload();
  }

  return (
    <section>
      <h2>Фулфилмент</h2>
      <p className="lead">Ручной ввод или файл из строк «SKU, количество». Проводится только ваш склад. Приёмка снимает товар с пути.</p>
      <Note text={error} />
      <SearchField value={deskQuery} onChange={setDeskQuery} />
      {info ? <p>{info}</p> : null}
      <form className="panel" onSubmit={(event) => { event.preventDefault(); void upload(text).catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка")); }}>
        <label>Строки остатка
          <textarea aria-label="Файл остатка" value={text} onChange={(event) => setText(event.target.value)} />
        </label>
        <div className="row" style={{ marginTop: 8 }}>
          <label>Файл
            <input aria-label="Загрузить файл остатка" type="file" accept=".csv,.txt" onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              setText(await file.text());
            }} />
          </label>
          <button>Провести остаток</button>
        </div>
      </form>
      <table>
        <thead><tr><th>SKU</th><th>В наличии</th><th>Склад</th></tr></thead>
        <tbody>{balances.data?.rows.filter((row) => matches(deskQuery, [row.sku, row.warehouseName])).map((row, index) => <tr key={index}><td>{row.sku}</td><td>{row.onHand}</td><td>{row.warehouseName}</td></tr>)}</tbody>
      </table>
      <h2>Приёмка из пути</h2>
      <table>
        <thead><tr><th>№</th><th>Статус</th><th></th></tr></thead>
        <tbody>
          {docs.data?.documents.filter((doc) => doc.status === "in_transit" && matches(deskQuery, [doc.number, doc.status])).map((doc) => (
            <tr key={doc.id}>
              <td>№ {doc.number}</td>
              <td>В пути</td>
              <td><button onClick={() => void api(`/api/documents/${doc.id}/receive`, { method: "POST" }).then(() => docs.reload()).catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка"))}>Подтвердить приёмку</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

interface TelegramChat {
  id: string;
  chatId: string;
  title: string;
  kind: string;
  enabled: boolean;
}

interface NotifySettings {
  telegram: { enabled: boolean; chatId: string; mask: string; chats: TelegramChat[] };
  max: { enabled: boolean; chatId: string; mask: string };
  events: string[];
  catalog: Array<{ key: string; label: string }>;
}

const fallbackCatalog = [
  { key: "receipt", label: "Поступление проведено" },
  { key: "sale", label: "Реализация и отгрузка" },
  { key: "supplier_return", label: "Возврат поставщику" },
  { key: "customer_return", label: "Возврат клиента" },
  { key: "transfer", label: "Перемещение" },
  { key: "inventory", label: "Инвентаризация" },
  { key: "marketplace_order", label: "Новый заказ площадки и отказ в резерве" },
  { key: "purchase_order", label: "Заказ поставщику проведён" },
  { key: "customer_order", label: "Заказ клиента проведён" },
];

export function NotificationsPage() {
  const { data, error, setError, reload } = useData<NotifySettings>("/api/admin/notifications");
  const [telegram, setTelegram] = useState({ enabled: false, token: "" });
  const [max, setMax] = useState({ enabled: false, token: "", chatId: "" });
  const [events, setEvents] = useState<string[]>(fallbackCatalog.filter((item) => item.key !== "purchase_order" && item.key !== "customer_order").map((item) => item.key));
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [draftChat, setDraftChat] = useState({ chatId: "", title: "" });
  const [loaded, setLoaded] = useState("");
  const [note, setNote] = useState("");

  if (data && loaded !== JSON.stringify(data)) {
    setLoaded(JSON.stringify(data));
    setTelegram({ enabled: data.telegram.enabled, token: "" });
    setMax({ enabled: data.max.enabled, token: "", chatId: data.max.chatId });
    setEvents(data.events);
    setTitles(Object.fromEntries(data.telegram.chats.map((chat) => [chat.id, chat.title])));
  }

  async function persist() {
    await api("/api/admin/notifications", {
      method: "POST",
      body: JSON.stringify({
        telegram: { enabled: telegram.enabled, token: telegram.token },
        max: { enabled: max.enabled, token: max.token, chatId: max.chatId },
        events,
      }),
    });
    setTelegram((current) => ({ ...current, token: "" }));
    setMax((current) => ({ ...current, token: "" }));
    await reload();
  }

  async function save() {
    setNote("");
    await persist();
    setNote("Сохранено");
  }

  async function test(channel: "telegram" | "max") {
    setNote("");
    await persist();
    await api("/api/admin/notifications/test", { method: "POST", body: JSON.stringify({ channel }) });
    setNote(channel === "telegram" ? "Сообщение ушло во все включённые чаты Telegram" : "Сообщение ушло в MAX");
  }

  async function syncChats() {
    setNote("");
    await persist();
    await api("/api/admin/notifications/telegram/sync", { method: "POST" });
    setNote("Список чатов обновлён");
    await reload();
  }

  async function addChat() {
    setNote("");
    await api("/api/admin/notifications/telegram/chats", { method: "POST", body: JSON.stringify(draftChat) });
    setDraftChat({ chatId: "", title: "" });
    await reload();
  }

  async function changeChat(id: string, patch: { title?: string; enabled?: boolean }) {
    setNote("");
    await api(`/api/admin/notifications/telegram/chats/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
    await reload();
  }

  function toggle(key: string) {
    setEvents((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key]);
  }

  const chats = data?.telegram.chats ?? [];

  return (
    <section>
      <h2>Уведомления</h2>
      <p className="lead">После проведения сообщение уходит во все включённые чаты: номер документа, организация, ответственный и строки. Черновики молчат. Если мессенджер недоступен, документ всё равно проводится.</p>
      <p className="lead">Сбои (ежедневная загрузка WB после всех повторов, ошибки фоновых заданий, нет успешной загрузки WB или резервной копии больше 26 ч, недоступна БД) приходят в те же каналы, если включено событие «Сбои». Предупреждения также видны в «Журнале».</p>
      <Note text={error} />
      {note ? <p>{note}</p> : null}
      <div className="panel">
        <h3>Telegram</h3>
        <label className="checkline"><input type="checkbox" checked={telegram.enabled} onChange={(event) => setTelegram({ ...telegram, enabled: event.target.checked })} /> Включено</label>
        <label>Токен бота<input type="password" value={telegram.token} placeholder={data?.telegram.mask || "123456:ABC"} onChange={(event) => setTelegram({ ...telegram, token: event.target.value })} /></label>
        <p className="lead">Добавьте бота в группы или напишите ему в личке, затем нажмите «Получить чаты». ID можно поправить, выключить или удалить. Сообщение уходит в каждый включённый чат.</p>
        <div className="row">
          <button type="button" onClick={() => void syncChats().catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка"))}>Получить чаты</button>
          <button type="button" onClick={() => void test("telegram").catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка"))}>Проверить Telegram</button>
        </div>
        <table>
          <thead><tr><th>Название</th><th>ID</th><th>Тип</th><th>Включён</th><th></th></tr></thead>
          <tbody>
            {chats.map((chat) => (
              <tr key={chat.id}>
                <td><input value={titles[chat.id] ?? chat.title} onChange={(event) => setTitles({ ...titles, [chat.id]: event.target.value })} onBlur={() => {
                  if ((titles[chat.id] ?? chat.title) === chat.title) return;
                  void changeChat(chat.id, { title: titles[chat.id] ?? "" }).catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка"));
                }} /></td>
                <td>{chat.chatId}</td>
                <td>{chat.kind === "private" ? "Личный" : "Группа"}</td>
                <td><input type="checkbox" checked={chat.enabled} aria-label={`Чат ${chat.chatId}`} onChange={(event) => void changeChat(chat.id, { enabled: event.target.checked }).catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка"))} /></td>
                <td><button className="ghost" type="button" onClick={() => {
                  if (!window.confirm(`Удалить чат ${chat.chatId}?`)) return;
                  void api(`/api/admin/notifications/telegram/chats/${chat.id}`, { method: "DELETE" }).then(() => reload()).catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка"));
                }}>Удалить</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row">
          <label>ID чата<input value={draftChat.chatId} placeholder="-100…" onChange={(event) => setDraftChat({ ...draftChat, chatId: event.target.value })} /></label>
          <label>Название<input value={draftChat.title} onChange={(event) => setDraftChat({ ...draftChat, title: event.target.value })} /></label>
          <button type="button" onClick={() => void addChat().catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка"))}>Добавить чат</button>
        </div>
      </div>
      <div className="panel">
        <h3>MAX</h3>
        <label className="checkline"><input type="checkbox" checked={max.enabled} onChange={(event) => setMax({ ...max, enabled: event.target.checked })} /> Включено</label>
        <label>Токен бота<input type="password" value={max.token} placeholder={data?.max.mask || "токен"} onChange={(event) => setMax({ ...max, token: event.target.value })} /></label>
        <label>Чат<input value={max.chatId} onChange={(event) => setMax({ ...max, chatId: event.target.value })} /></label>
        <button type="button" onClick={() => void test("max").catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка"))}>Проверить MAX</button>
      </div>
      <div className="panel">
        <h3>О каких операциях писать</h3>
        {(data?.catalog ?? fallbackCatalog).map((item) => (
          <label key={item.key} className="checkline">
            <input type="checkbox" checked={events.includes(item.key)} onChange={() => toggle(item.key)} />
            {item.label}
          </label>
        ))}
        <button type="button" onClick={() => void save().catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка"))}>Сохранить</button>
      </div>
    </section>
  );
}
