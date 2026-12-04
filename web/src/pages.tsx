import { FormEvent, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, useData } from "./api";
import { journals } from "./documents";
import { matches, SearchField } from "./find";
import { printLabels, type LabelFormat } from "./print";
import { useSession } from "./session";
import { fmtDate, fmtDateTime } from "./fmt";

type SupplierProduct = { id: string; supplier_id: string; supplier_name: string; sku: string; name: string; barcode: string };
type MarketplaceProduct = { id: string; platform: string; article: string; title: string; description: string; barcode: string };
type Item = {
  id: string;
  sku: string;
  name: string;
  barcode: string;
  barcodes: string[];
  requires_marking: boolean;
  supplierProducts: SupplierProduct[];
  marketplaceProducts: MarketplaceProduct[];
};
type Warehouse = { id: string; name: string; type: string; quantity_accounting?: boolean };

function LabelFormatField({ value, onChange }: { value: LabelFormat; onChange: (value: LabelFormat) => void }) {
  return (
    <label>Формат штрихкода
      <select aria-label="Формат штрихкода" value={value} onChange={(event) => onChange(event.target.value as LabelFormat)}>
        <option value="qr">QR</option>
        <option value="ean13">EAN-13</option>
      </select>
    </label>
  );
}
type Location = { id: string; warehouse_id: string; code: string; barcode: string; kind: string };
type Supplier = { id: string; name: string; kind?: string; inn?: string; kpp?: string };
type PartyKind = "legal" | "person";
type Party = { id: string; name: string; kind: PartyKind; inn: string; kpp: string };
const partyKindLabel: Record<PartyKind, string> = { legal: "Юридическое лицо", person: "Физическое лицо" };
type BalanceRow = {
  sku: string;
  itemName: string;
  warehouseName: string;
  warehouseType: string;
  locationCode: string;
  onHand: number;
  reserved: number;
  defect: number;
  available: number;
};
type FbsRow = { sku: string; itemName: string; available: number };

const typeName: Record<string, string> = {
  own: "Свой склад",
  fulfillment: "Фулфилмент",
  marketplace_fbo: "FBO",
  transit: "В пути",
};

function ErrorNote({ text }: { text: string }) {
  if (!text) return null;
  return <div className="error">{text}</div>;
}

const journalTitle = Object.fromEntries(journals) as Record<string, string>;
const docStatus: Record<string, string> = { draft: "Черновик", in_transit: "В пути", posted: "Проведён", received: "Принят" };
const taskTitle: Record<string, string> = { putaway: "Размещение", pick: "Сборка", count: "Пересчёт" };

export function HomePage() {
  const session = useSession();
  const admin = session?.role === "admin";
  const fulfillment = session?.role === "fulfillment";
  const balances = useData<{ rows: BalanceRow[]; fbs: FbsRow[] }>("/api/balances");
  const documents = useData<{ documents: Array<{ id: string; type: string; status: string; number: number }> }>("/api/documents");
  const tasks = useData<{ tasks: Array<{ id: string; type: string; status: string; created_at: string }> }>(fulfillment ? null : "/api/tasks");
  const tracker = useData<{ items: Array<{ id: string; title: string; kind: "backlog" | "bug"; status: "open" | "in_progress" | "done" }> }>(admin ? "/api/tracker" : null);
  const orders = useData<{ orders: Array<{ id: string; platform: string; external_id: string; status: string }> }>(admin ? "/api/marketplace/orders" : null);
  const supplies = useData<{ supplies: Array<{ id: string; platform: string; status: string }> }>(admin ? "/api/fbo-supplies" : null);
  const wbStock = useData<{ fbo: number; fboAt: string | null; transit: number; transitSupplies: number; suppliesAt: string | null; refreshing?: boolean; progress?: string; refreshError?: string }>(fulfillment ? null : "/api/home/wb-stock");

  const rows = balances.data?.rows ?? [];
  const sum = (type: string) => rows.filter((row) => row.warehouseType === type).reduce((total, row) => total + row.onHand, 0);
  const fbs = balances.data?.fbs.reduce((total, row) => total + row.available, 0) ?? 0;
  const openTasks = tasks.data?.tasks.filter((task) => task.status === "open") ?? [];
  const liveDocs = documents.data?.documents.filter((doc) => doc.status === "draft" || doc.status === "in_transit") ?? [];
  const liveOrders = orders.data?.orders.filter((order) => order.status === "reserved") ?? [];
  const liveSupplies = supplies.data?.supplies.filter((supply) => supply.status !== "received") ?? [];
  const backlog = tracker.data?.items.filter((item) => item.status !== "done") ?? [];
  const error = balances.error || wbStock.error || documents.error || tasks.error || tracker.error || orders.error || supplies.error;
  const [wbStarting, setWbStarting] = useState(false);
  const [wbRefreshMsg, setWbRefreshMsg] = useState("");
  const wbRefreshing = Boolean(wbStock.data?.refreshing) || wbStarting;
  useEffect(() => {
    if (!wbStock.data?.refreshing) return;
    const timer = setInterval(() => { void wbStock.reload(); }, 5000);
    return () => clearInterval(timer);
  }, [wbStock.data?.refreshing]);
  async function refreshWb() {
    setWbRefreshMsg("");
    setWbStarting(true);
    try {
      await api("/api/history/wb-daily", { method: "POST" });
      await wbStock.reload();
    } catch (reason) {
      const text = reason instanceof Error ? reason.message : "Ошибка";
      if (/уже идёт/i.test(text)) await wbStock.reload();
      else setWbRefreshMsg(text);
    } finally {
      setWbStarting(false);
    }
  }

  return (
    <section>
      <h2>Главная</h2>
      <p className="lead">Сводка по остаткам и то, что сейчас требует действия. Бэклог разработки — отдельный список, это не задания склада.</p>
      <ErrorNote text={error} />
      <div className="grid">
        {fulfillment ? <div className="metric"><b>{sum("fulfillment")}</b><span>На вашем складе</span></div> : <div className="metric"><b>{fbs}</b><span>Доступно к FBS</span></div>}
        {fulfillment ? null : <div className="metric" title="Поставки WB в пути (статусы «Запланировано», «Отгрузка разрешена», «Идёт приёмка»): отгружено минус принято. Плюс перемещения между нашими складами."><b>{(wbStock.data?.transit ?? 0) + sum("transit")}</b><span>В пути</span><small className="data-date">{wbStock.data ? `поставки WB на ${wbStock.data.suppliesAt ? fmtDate(wbStock.data.suppliesAt) : "—"}` : ""}</small></div>}
        {fulfillment ? null : <div className="metric"><b>{sum("fulfillment")}</b><span>На фулфилменте</span></div>}
        {fulfillment ? null : <div className="metric" title="Остаток на складах WB — как в «Остатках по местам» (колонка «На WB»)."><b>{wbStock.data?.fbo ?? 0}</b><span>ФБО (склады WB)</span><small className="data-date">{wbStock.data ? `данные WB на ${wbStock.data.fboAt ? fmtDate(wbStock.data.fboAt) : "—"}` : ""}</small></div>}
        {fulfillment ? null : <div className="metric"><b>{openTasks.length}</b><span>Задания склада</span></div>}
        <div className="metric"><b>{liveDocs.length}</b><span>Документы в работе</span></div>
      </div>
      {fulfillment ? null : (
        <p style={{ marginTop: 10 }}>
          <button disabled={wbRefreshing} title="Подтянуть с WB заказы, продажи, остатки и поставки. Может занять несколько минут." onClick={() => void refreshWb()}>
            {wbRefreshing ? "Обновляю данные WB…" : "Обновить данные WB"}
          </button>
          {wbStock.data?.progress ? <small style={{ marginLeft: 8 }}>{wbStock.data.progress}</small> : null}
          {(wbRefreshMsg || wbStock.data?.refreshError) ? <small className="error" style={{ marginLeft: 8 }}>{wbRefreshMsg || wbStock.data?.refreshError}</small> : null}
        </p>
      )}
      <div className="panel" style={{ marginTop: 14 }}>
        <h2>Актуальные дела</h2>
        {openTasks.length + liveDocs.length + liveOrders.length + liveSupplies.length === 0 ? <p className="lead">Открытых дел нет.</p> : (
          <table>
            <thead><tr><th>Что</th><th>Состояние</th></tr></thead>
            <tbody>
              {openTasks.map((task) => (
                <tr key={task.id}><td><Link to="/tasks">{taskTitle[task.type] ?? task.type}</Link></td><td>Ждёт выполнения на ТСД</td></tr>
              ))}
              {liveDocs.map((doc) => (
                <tr key={doc.id}>
                  <td><Link to={`/documents?journal=${doc.type === "shipment" ? "sale" : doc.type}`}>{journalTitle[doc.type] ?? journalTitle[doc.type === "shipment" ? "sale" : doc.type] ?? doc.type} № {doc.number}</Link></td>
                  <td>{docStatus[doc.status] ?? doc.status}</td>
                </tr>
              ))}
              {liveOrders.map((order) => (
                <tr key={order.id}><td><Link to="/market">{order.platform} {order.external_id}</Link></td><td>Заказ зарезервирован</td></tr>
              ))}
              {liveSupplies.map((supply) => (
                <tr key={supply.id}><td><Link to="/market">Поставка FBO {supply.platform}</Link></td><td>{supply.status === "reserved" ? "Собирается" : supply.status}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {admin ? (
        <div className="panel">
          <h2>Бэклог разработки</h2>
          <p className="lead">Задачи по самой программе: что сделать и какие ошибки уже записаны. <Link to="/tracker">Открыть список</Link></p>
          {backlog.length === 0 ? <p className="lead">Открытых пунктов нет.</p> : (
            <table>
              <thead><tr><th>Тип</th><th>Статус</th><th>Запись</th></tr></thead>
              <tbody>
                {backlog.map((item) => (
                  <tr key={item.id}>
                    <td>{item.kind === "bug" ? "Ошибка" : "Задача"}</td>
                    <td>{item.status === "in_progress" ? "В работе" : "Открыто"}</td>
                    <td><Link to="/tracker">{item.title}</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : null}
    </section>
  );
}

export function StockPage() {
  const session = useSession();
  const [stockQuery, setStockQuery] = useState("");
  const { data, error } = useData<{ rows: BalanceRow[]; fbs: FbsRow[] }>("/api/balances");
  const fbs = data?.fbs.reduce((sum, row) => sum + row.available, 0) ?? 0;
  const sum = (type: string) => data?.rows.filter((row) => row.warehouseType === type).reduce((total, row) => total + row.onHand, 0) ?? 0;
  return (
    <section>
      <h2>Остатки</h2>
      <p className="lead">{session?.role === "fulfillment" ? "Остаток только вашего склада фулфилмента." : "По складам и ячейкам. Доступно к FBS только свободное количество своего склада: фулфилмент, путь и FBO в эту цифру не входят."}</p>
      <ErrorNote text={error} />
      <SearchField value={stockQuery} onChange={setStockQuery} />
      {session?.role === "fulfillment" ? null : <div className="grid">
        <div className="metric"><b>{fbs}</b><span>Доступно к FBS</span></div>
        <div className="metric"><b>{sum("transit")}</b><span>В пути</span></div>
        <div className="metric"><b>{sum("fulfillment")}</b><span>На фулфилменте</span></div>
        <div className="metric"><b>{sum("marketplace_fbo")}</b><span>На FBO</span></div>
      </div>}
      <div className="panel" style={{ marginTop: 14 }}>
        <table>
          <thead>
            <tr><th>SKU</th><th>Товар</th><th>Место</th><th>Ячейка</th><th>В наличии</th><th>Резерв</th><th>Брак</th><th>Доступно</th></tr>
          </thead>
          <tbody>
            {data?.rows.filter((row) => matches(stockQuery, [row.sku, row.itemName, row.warehouseName, row.warehouseType, row.locationCode])).map((row, index) => (
              <tr key={index}>
                <td>{row.sku}</td><td>{row.itemName}</td><td>{typeName[row.warehouseType] ?? row.warehouseName}</td>
                <td>{row.locationCode || "—"}</td><td>{row.onHand}</td><td>{row.reserved}</td><td>{row.defect}</td><td>{row.available}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const platformName: Record<string, string> = { wildberries: "Wildberries", ozon: "Ozon" };

export function ItemsPage() {
  const session = useSession();
  const [params] = useSearchParams();
  const [itemQuery, setItemQuery] = useState(params.get("sku") ?? "");
  const { data, error, setError, reload } = useData<{ items: Item[] }>("/api/items");
  const suppliers = useData<{ suppliers: Supplier[] }>(session?.role === "admin" ? "/api/suppliers" : null);
  const [selectedId, setSelectedId] = useState("");
  const [labelFormat, setLabelFormat] = useState<LabelFormat>("qr");
  useEffect(() => {
    if (!data) return;
    const id = params.get("id");
    const byId = id ? data.items.find((item) => item.id === id) : undefined;
    const sku = params.get("sku");
    const found = byId ?? (sku ? data.items.find((item) => item.sku === sku) : undefined);
    if (!found) return;
    setSelectedId(found.id);
    if (byId) setItemQuery("");
  }, [params, data]);
  useEffect(() => {
    if (params.get("id") && selectedId === params.get("id")) {
      document.getElementById("item-card")?.scrollIntoView({ block: "nearest" });
    }
  }, [params, selectedId]);
  const visibleItems = data?.items.filter((item) => matches(itemQuery, [
    item.sku, item.name, item.barcode, ...item.barcodes,
    ...item.supplierProducts.flatMap((row) => [row.supplier_name, row.sku, row.name, row.barcode]),
    ...item.marketplaceProducts.flatMap((row) => [row.platform, row.article, row.title, row.description, row.barcode]),
  ])) ?? [];
  const selected = data?.items.find((item) => item.id === selectedId) ?? visibleItems[0];
  const admin = session?.role === "admin";

  async function run(action: () => Promise<void>, form?: HTMLFormElement) {
    try {
      await action();
      form?.reset();
      await reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Ошибка"); }
  }

  return (
    <section>
      <h2>Номенклатура</h2>
      <p className="lead">Наша карточка — одна. У неё может быть несколько штрихкодов. Артикул, название и штрихкод поставщика, Wildberries и Ozon хранятся отдельно и ссылаются на нашу карточку.</p>
      <ErrorNote text={error} />
      <SearchField value={itemQuery} onChange={setItemQuery} />
      {admin ? <form className="panel row" onSubmit={(event) => {
        event.preventDefault();
        const formEl = event.currentTarget;
        const form = new FormData(formEl);
        const extra = String(form.get("extra") ?? "").split(/[,;\s]+/).map((code) => code.trim()).filter(Boolean);
        void run(async () => {
          await api("/api/items", { method: "POST", body: JSON.stringify({ sku: form.get("sku"), name: form.get("name"), barcode: form.get("barcode"), barcodes: extra, requiresMarking: form.get("mark") === "on" }) });
        }, formEl);
      }}>
        <label>Наш SKU<input name="sku" required /></label>
        <label>Название<input name="name" required /></label>
        <label>Основной штрихкод<input name="barcode" required /></label>
        <label>Ещё штрихкоды<input name="extra" placeholder="через запятую" /></label>
        <label>Честный знак<input name="mark" type="checkbox" /></label>
        <button>Добавить</button>
      </form> : null}
      <table>
        <thead><tr><th>Наш SKU</th><th>Название</th><th>Штрихкоды</th><th>Поставщики</th><th>Площадки</th></tr></thead>
        <tbody>{visibleItems.map((item) => (
          <tr key={item.id}>
            <td><button className={item.id === selected?.id ? "" : "ghost"} type="button" onClick={() => setSelectedId(item.id)}>{item.sku}</button></td>
            <td>{item.name}</td>
            <td>{item.barcodes.join(", ")}</td>
            <td>{item.supplierProducts.length}</td>
            <td>{item.marketplaceProducts.length}</td>
          </tr>
        ))}</tbody>
      </table>
      {selected ? <div className="panel" id="item-card" style={{ marginTop: 14 }}>
        <h2>{selected.sku}</h2>
        <p className="lead">{selected.name}. Основной штрихкод {selected.barcode}.</p>
        <div className="row">
          <LabelFormatField value={labelFormat} onChange={setLabelFormat} />
          <button className="ghost" type="button" onClick={() => {
            const problem = printLabels(selected.barcodes.map((code) => ({ title: selected.sku, subtitle: selected.name, code })), labelFormat);
            if (problem) setError(problem);
          }}>Печать этикеток</button>
          {admin ? <button className="ghost" type="button" onClick={() => {
            if (!window.confirm(`Удалить товар ${selected.sku}?`)) return;
            void run(async () => { await api(`/api/items/${selected.id}`, { method: "DELETE" }); setSelectedId(""); });
          }}>Удалить</button> : null}
        </div>
        <div className="filters">
          {selected.barcodes.map((code) => (
            <span className="tag" key={code}>
              {code}
              <button className="ghost" type="button" onClick={() => {
                const problem = printLabels([{ title: selected.sku, subtitle: selected.name, code }], labelFormat);
                if (problem) setError(problem);
              }}>этикетка</button>
              {admin && code !== selected.barcode ? <button className="ghost" type="button" onClick={() => void run(() => api(`/api/items/${selected.id}/barcodes/remove`, { method: "POST", body: JSON.stringify({ barcode: code }) }))}>убрать</button> : null}
            </span>
          ))}
        </div>
        {admin ? <form className="row" onSubmit={(event) => {
          event.preventDefault();
          const formEl = event.currentTarget;
          const form = new FormData(formEl);
          void run(() => api(`/api/items/${selected.id}/barcodes`, { method: "POST", body: JSON.stringify({ barcode: form.get("barcode") }) }), formEl);
        }}>
          <label>Добавить штрихкод<input name="barcode" required /></label>
          <button>Добавить</button>
        </form> : null}
        <h3>Номенклатура поставщиков</h3>
        <table>
          <thead><tr><th>Поставщик</th><th>Его артикул</th><th>Его название</th><th>Его штрихкод</th></tr></thead>
          <tbody>{selected.supplierProducts.map((row) => <tr key={row.id}><td>{row.supplier_name}</td><td>{row.sku}</td><td>{row.name}</td><td>{row.barcode || "—"}</td></tr>)}</tbody>
        </table>
        {admin ? <form className="row" style={{ marginTop: 8 }} onSubmit={(event) => {
          event.preventDefault();
          const formEl = event.currentTarget;
          const form = new FormData(formEl);
          void run(() => api("/api/supplier-products", { method: "POST", body: JSON.stringify({ itemId: selected.id, supplierId: form.get("supplierId"), sku: form.get("sku"), name: form.get("name"), barcode: form.get("barcode") }) }), formEl);
        }}>
          <label>Поставщик<select name="supplierId">{suppliers.data?.suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label>
          <label>Артикул<input name="sku" required /></label>
          <label>Название<input name="name" required /></label>
          <label>Штрихкод<input name="barcode" /></label>
          <button>Привязать</button>
        </form> : null}
        <h3>Карточки маркетплейсов</h3>
        <table>
          <thead><tr><th>Площадка</th><th>Артикул</th><th>Название</th><th>Описание</th><th>Штрихкод</th></tr></thead>
          <tbody>{selected.marketplaceProducts.map((row) => (
            <tr key={row.id}><td>{platformName[row.platform] ?? row.platform}</td><td>{row.article}</td><td>{row.title || "—"}</td><td>{row.description || "—"}</td><td>{row.barcode || "—"}</td></tr>
          ))}</tbody>
        </table>
        {admin ? <form className="row" style={{ marginTop: 8 }} onSubmit={(event) => {
          event.preventDefault();
          const formEl = event.currentTarget;
          const form = new FormData(formEl);
          void run(() => api("/api/marketplace-products", { method: "POST", body: JSON.stringify({ itemId: selected.id, platform: form.get("platform"), article: form.get("article"), title: form.get("title"), description: form.get("description"), barcode: form.get("barcode") }) }), formEl);
        }}>
          <label>Площадка<select name="platform"><option value="wildberries">Wildberries</option><option value="ozon">Ozon</option></select></label>
          <label>Артикул<input name="article" required /></label>
          <label>Название<input name="title" /></label>
          <label>Описание<input name="description" /></label>
          <label>Штрихкод<input name="barcode" /></label>
          <button>Привязать</button>
        </form> : null}
      </div> : null}
    </section>
  );
}

function PartyPage({ title, lead, path, label }: { title: string; lead: string; path: "suppliers" | "customers"; label: string }) {
  const session = useSession();
  const admin = session?.role === "admin";
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<PartyKind>("legal");
  const [selected, setSelected] = useState("");
  const { data, error, setError, reload } = useData<Record<string, Party[]>>(`/api/${path}`);
  const current = data?.[path]?.find((row) => row.id === selected);
  const rows = (data?.[path] ?? []).filter((row) => matches(query, [row.name, row.inn, row.kpp, partyKindLabel[row.kind]]));

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    try {
      const saved = await api<Party>(selected ? `/api/${path}/${selected}` : `/api/${path}`, {
        method: selected ? "PATCH" : "POST",
        body: JSON.stringify({ name: form.get("name"), kind: form.get("kind"), inn: form.get("inn"), kpp: form.get("kpp") }),
      });
      setSelected(saved.id);
      setError("");
      formEl.reset();
      await reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка");
    }
  }

  return (
    <section>
      <h2>{title}</h2>
      <p className="lead">{lead}</p>
      <ErrorNote text={error} />
      {admin ? (
        <form className="panel row" key={current?.id ?? "new"} onSubmit={(event) => void save(event)}>
          <label>Название<input name="name" required defaultValue={current?.name ?? ""} /></label>
          <label>Лицо
            <select name="kind" aria-label="Юридическое или физическое лицо" value={kind} onChange={(event) => setKind(event.target.value as PartyKind)}>
              <option value="legal">Юридическое лицо</option>
              <option value="person">Физическое лицо</option>
            </select>
          </label>
          <label>ИНН<input name="inn" required defaultValue={current?.inn ?? ""} inputMode="numeric" /></label>
          {kind === "legal" ? <label>КПП<input name="kpp" required defaultValue={current?.kpp ?? ""} inputMode="numeric" /></label> : null}
          <button>{selected ? "Записать" : "Добавить"}</button>
          {selected ? <button className="ghost" type="button" onClick={() => { setSelected(""); setKind("legal"); }}>Новая</button> : null}
        </form>
      ) : null}
      <SearchField value={query} onChange={setQuery} />
      <table>
        <thead><tr><th>Название</th><th>Лицо</th><th>ИНН</th><th>КПП</th><th></th></tr></thead>
        <tbody>{rows.map((row) => (
          <tr key={row.id}>
            <td>{admin ? <button className={row.id === selected ? "" : "ghost"} type="button" onClick={() => { setSelected(row.id); setKind(row.kind); }}>{row.name}</button> : row.name}</td>
            <td>{partyKindLabel[row.kind]}</td>
            <td>{row.inn || "—"}</td>
            <td>{row.kpp || "—"}</td>
            <td>{admin ? <button className="ghost" type="button" onClick={() => {
              if (!window.confirm(`Удалить ${label} ${row.name}?`)) return;
              void api(`/api/${path}/${row.id}`, { method: "DELETE" }).then(() => { if (selected === row.id) setSelected(""); return reload(); }).catch((reason) => setError(reason instanceof Error ? reason.message : "Ошибка"));
            }}>Удалить</button> : null}</td>
          </tr>
        ))}</tbody>
      </table>
    </section>
  );
}

export function SuppliersPage() {
  return <PartyPage title="Поставщики" lead="Реквизиты как у организации: ИНН, КПП и признак юридического или физического лица." path="suppliers" label="поставщика" />;
}

export function CustomersPage() {
  return <PartyPage title="Клиенты" lead="Покупатели для заказа клиента, реализации и возврата. Реквизиты: ИНН, КПП и признак юридического или физического лица." path="customers" label="клиента" />;
}

const cellKind: Record<string, string> = { storage: "Хранение", receiving: "Приёмка", shipping: "Отгрузка", assembly: "Сборка" };

export function WarehousesPage() {
  const session = useSession();
  const [params] = useSearchParams();
  const [placeQuery, setPlaceQuery] = useState(params.get("cell") ?? "");
  const [settingsId, setSettingsId] = useState("");
  const [labelFormat, setLabelFormat] = useState<LabelFormat>("qr");
  const warehouses = useData<{ warehouses: Warehouse[] }>("/api/warehouses");
  const locations = useData<{ locations: Location[] }>("/api/locations");
  async function addWarehouse(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    try {
      await api("/api/warehouses", { method: "POST", body: JSON.stringify({ name: form.get("name"), type: form.get("type") }) });
      formEl.reset();
      await warehouses.reload();
      await locations.reload();
    } catch (reason) { warehouses.setError(reason instanceof Error ? reason.message : "Ошибка"); }
  }
  async function addCell(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    try {
      await api("/api/locations", { method: "POST", body: JSON.stringify({ warehouseId: form.get("warehouseId"), code: form.get("code"), barcode: form.get("barcode"), kind: form.get("kind") }) });
      formEl.reset();
      await locations.reload();
    } catch (reason) { locations.setError(reason instanceof Error ? reason.message : "Ошибка"); }
  }
  const own = warehouses.data?.warehouses.filter((warehouse) => warehouse.type === "own") ?? [];
  const selectedWarehouse = own.find((warehouse) => warehouse.id === settingsId) ?? own[0];
  const warehouseName = new Map((warehouses.data?.warehouses ?? []).map((warehouse) => [warehouse.id, warehouse.name]));
  const visibleWarehouses = (warehouses.data?.warehouses ?? []).filter((warehouse) => matches(placeQuery, [warehouse.name, typeName[warehouse.type], warehouse.quantity_accounting === false ? "справочно" : "количественный"]));
  const visibleCells = (locations.data?.locations ?? []).filter((location) => location.warehouse_id === selectedWarehouse?.id && matches(placeQuery, [location.code, location.barcode, location.kind, cellKind[location.kind], warehouseName.get(location.warehouse_id)]));
  return (
    <section>
      <h2>Склады и ячейки</h2>
      <p className="lead">У каждого склада свои ячейки: приёмка, отгрузка, сборка и хранение. Фулфилмент, путь и FBO ячеек не имеют, их остаток не смешивается.</p>
      <ErrorNote text={warehouses.error || locations.error} />
      {selectedWarehouse ? (
        <form className="panel row" onSubmit={(event) => event.preventDefault()}>
          <label>Настройки склада
            <select aria-label="Настройки склада" value={selectedWarehouse.id} onChange={(event) => setSettingsId(event.target.value)}>
              {own.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}
            </select>
          </label>
          <label className="checkline">Количественный учёт
            <input aria-label="Количественный учёт" type="checkbox" checked={selectedWarehouse.quantity_accounting !== false} disabled={session?.role !== "admin"} onChange={(event) => {
              const quantityAccounting = event.target.checked;
              void api(`/api/warehouses/${selectedWarehouse.id}`, { method: "PATCH", body: JSON.stringify({ quantityAccounting }) }).then(() => warehouses.reload()).catch((reason) => warehouses.setError(reason instanceof Error ? reason.message : "Ошибка"));
            }} />
          </label>
          <p className="lead">{selectedWarehouse.quantity_accounting === false ? "Количество в документах этого склада справочное." : "На каждом шаге нужно указать количество, остаток меняется."}</p>
        </form>
      ) : null}
      <div className="row">
        <SearchField value={placeQuery} onChange={setPlaceQuery} />
        <LabelFormatField value={labelFormat} onChange={setLabelFormat} />
        <button className="ghost" type="button" onClick={() => {
          const problem = printLabels(visibleCells.map((location) => ({ title: location.code, subtitle: warehouseName.get(location.warehouse_id) ?? "", code: location.barcode })), labelFormat);
          if (problem) warehouses.setError(problem);
        }}>Печать этикеток ячеек</button>
      </div>
      {session?.role === "admin" ? <><form className="panel row" onSubmit={addWarehouse}>
        <label>Название<input name="name" required /></label>
        <label>Тип<select name="type"><option value="own">Свой склад</option><option value="fulfillment">Фулфилмент</option></select></label>
        <button>Создать склад</button>
      </form>
      <form className="panel row" onSubmit={addCell}>
        <label>Свой склад<select name="warehouseId" value={selectedWarehouse?.id ?? ""} onChange={(event) => setSettingsId(event.target.value)}>{own.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></label>
        <label>Код<input name="code" required /></label>
        <label>Штрихкод<input name="barcode" required /></label>
        <label>Вид<select name="kind"><option value="storage">Хранение</option><option value="receiving">Приёмка</option><option value="shipping">Отгрузка</option><option value="assembly">Сборка</option></select></label>
        <button>Добавить ячейку</button>
      </form></> : null}
      <table>
        <thead><tr><th>Склад</th><th>Тип</th><th></th></tr></thead>
        <tbody>{visibleWarehouses.map((warehouse) => (
          <tr key={warehouse.id}>
            <td>{warehouse.name}</td>
            <td>{typeName[warehouse.type]}{warehouse.type === "own" ? (warehouse.quantity_accounting === false ? " · справочно" : " · количественный") : ""}</td>
            <td>{session?.role === "admin" && warehouse.type !== "transit" ? <button className="ghost" type="button" onClick={() => {
              if (!window.confirm(`Удалить склад ${warehouse.name}?`)) return;
              void api(`/api/warehouses/${warehouse.id}`, { method: "DELETE" }).then(() => warehouses.reload()).catch((reason) => warehouses.setError(reason instanceof Error ? reason.message : "Ошибка"));
            }}>Удалить</button> : null}</td>
          </tr>
        ))}</tbody>
      </table>
      <table>
        <thead><tr><th>Склад</th><th>Ячейка</th><th>Штрихкод</th><th>Вид</th><th></th></tr></thead>
        <tbody>{visibleCells.map((location) => (
          <tr key={location.id}>
            <td>{warehouseName.get(location.warehouse_id)}</td>
            <td>{location.code}</td>
            <td>{location.barcode}</td>
            <td>{cellKind[location.kind] ?? location.kind}</td>
            <td>
              <button className="ghost" type="button" onClick={() => {
                const problem = printLabels([{ title: location.code, subtitle: warehouseName.get(location.warehouse_id) ?? "", code: location.barcode }], labelFormat);
                if (problem) warehouses.setError(problem);
              }}>Этикетка</button>
              {session?.role === "admin" ? <button className="ghost" type="button" onClick={() => {
                if (!window.confirm(`Удалить ячейку ${location.code}?`)) return;
                void api(`/api/locations/${location.id}`, { method: "DELETE" }).then(() => locations.reload()).catch((reason) => locations.setError(reason instanceof Error ? reason.message : "Ошибка"));
              }}>Удалить</button> : null}
            </td>
          </tr>
        ))}</tbody>
      </table>
    </section>
  );
}

export { DocumentsPage } from "./documents";

export function TasksPage() {
  const [taskQuery, setTaskQuery] = useState("");
  const { data, error, reload } = useData<{ tasks: Array<{ id: string; type: string; status: string; action: string; created_at: string; payload: { lines: Array<{ sku: string; qty: number; confirmedQty: number; locationBarcode: string }> } }> }>("/api/tasks");
  const visibleTasks = data?.tasks.filter((task) => matches(taskQuery, [task.type, task.status, task.action, ...task.payload.lines.flatMap((line) => [line.sku, line.locationBarcode])])) ?? [];
  return (
    <section>
      <h2>Задания склада</h2>
      <p className="lead">Их выполняет ТСД: сканирует ячейку и товар. Бэклог разработки лежит отдельно и склад не двигает.</p>
      <ErrorNote text={error} />
      <div className="row">
        <SearchField value={taskQuery} onChange={setTaskQuery} />
        <button className="ghost" onClick={() => void reload()}>Обновить</button>
      </div>
      <table>
        <thead><tr><th>Тип</th><th>Статус</th><th>Строки</th><th>Когда</th></tr></thead>
        <tbody>
          {visibleTasks.map((task) => (
            <tr key={task.id}>
              <td>{task.action === "count" ? "Подсчёт" : task.action === "placement" ? "Размещение" : task.type}</td>
              <td>{task.status === "open" ? "Открыто" : task.status === "done" ? "Выполнено" : task.status}</td>
              <td>{task.payload.lines.map((line) => `${line.sku} ${line.confirmedQty}/${line.qty} @ ${line.locationBarcode}`).join(", ")}</td>
              <td>{fmtDateTime(task.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function FulfillmentPage() {
  const warehouses = useData<{ warehouses: Warehouse[] }>("/api/warehouses");
  const balances = useData<{ rows: BalanceRow[] }>("/api/balances");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const fulfillment = warehouses.data?.warehouses.filter((warehouse) => warehouse.type === "fulfillment") ?? [];
  async function sync(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await api(`/api/fulfillment/${form.get("warehouseId")}/sync`, {
        method: "POST",
        body: JSON.stringify({ externalId: form.get("externalId"), lines: [{ sku: form.get("sku"), onHand: Number(form.get("onHand")) }] }),
      });
      setError("");
      setInfo("Зеркало проведено. Этот остаток не продаётся по FBS.");
      await balances.reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Ошибка"); }
  }
  async function receipt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await api("/api/fulfillment/receipts", { method: "POST", body: JSON.stringify({ warehouseId: form.get("warehouseId"), externalRef: form.get("externalRef"), status: form.get("status") }) });
      if (form.get("documentId")) {
        const result = await api<{ status: string }>(`/api/documents/${form.get("documentId")}/pull-receipt`, { method: "POST" });
        setInfo(result.status === "received" ? "Оператор принял товар, путь закрыт." : "Оператор ещё не подтвердил приёмку.");
      }
      setError("");
      await balances.reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Ошибка"); }
  }
  return (
    <section>
      <h2>Фулфилмент</h2>
      <p className="lead">Чужой склад — зеркало. Пока оператор не подтвердил приёмку, товар числится в пути и в FBS не продаётся.</p>
      <ErrorNote text={error} />
      {info ? <p>{info}</p> : null}
      <form className="panel row" onSubmit={sync}>
        <label>Оператор<select name="warehouseId">{fulfillment.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></label>
        <label>SKU<input name="sku" required /></label>
        <label>Остаток у оператора<input name="onHand" type="number" min="0" required /></label>
        <label>Номер синхронизации<input name="externalId" required /></label>
        <button>Записать зеркало</button>
      </form>
      <form className="panel row" onSubmit={receipt}>
        <label>Оператор<select name="warehouseId">{fulfillment.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></label>
        <label>Внешний номер<input name="externalRef" required /></label>
        <label>Статус<select name="status"><option value="pending">Ожидает</option><option value="accepted">Принято</option></select></label>
        <label>Документ перемещения<input name="documentId" placeholder="id документа" /></label>
        <button>Проверить приёмку</button>
      </form>
      <table>
        <thead><tr><th>Место</th><th>SKU</th><th>В наличии</th></tr></thead>
        <tbody>
          {balances.data?.rows.filter((row) => row.warehouseType === "fulfillment" || row.warehouseType === "transit").map((row, index) => (
            <tr key={index}><td>{typeName[row.warehouseType]}</td><td>{row.sku}</td><td>{row.onHand}</td></tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function MarketPage() {
  const [marketQuery, setMarketQuery] = useState("");
  const accounts = useData<{ accounts: Array<{ id: string; platform: string; name: string; enabled: boolean; mode: string }> }>("/api/marketplace/accounts");
  const orders = useData<{ orders: Array<{ id: string; platform: string; external_id: string; status: string }> }>("/api/marketplace/orders");
  const supplies = useData<{ supplies: Array<{ id: string; platform: string; status: string }> }>("/api/fbo-supplies");
  const items = useData<{ items: Item[] }>("/api/items");
  const [error, setError] = useState("");
  const [payload, setPayload] = useState("");

  async function run(action: () => Promise<void>) {
    try { setError(""); await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Ошибка"); }
  }

  return (
    <section>
      <h2>Маркетплейсы</h2>
      <p className="lead">Сначала Ozon, затем Wildberries и Яндекс Маркет. Наружу уходит только доступный остаток своего склада. Заказ резервирует штуку, второй канал её уже не видит. Поставка FBO забирает товар из FBS.</p>
      <ErrorNote text={error} />
      <SearchField value={marketQuery} onChange={setMarketQuery} />
      <table>
        <thead><tr><th>Площадка</th><th>Режим</th><th>Подключена</th><th></th></tr></thead>
        <tbody>
          {accounts.data?.accounts.filter((account) => matches(marketQuery, [account.name, account.platform, account.mode])).map((account) => (
            <tr key={account.id}>
              <td>{account.name}</td>
              <td>{account.mode === "live" ? "живой API" : "учебный кабинет"}</td>
              <td>{account.enabled ? "да" : "нет"}</td>
              <td><button className="ghost" onClick={() => void run(async () => { await api(`/api/marketplace/accounts/${account.id}`, { method: "PATCH", body: JSON.stringify({ enabled: !account.enabled }) }); await accounts.reload(); })}>{account.enabled ? "Отключить" : "Подключить"}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="panel row" onSubmit={(event) => {
        event.preventDefault();
        const formEl = event.currentTarget;
        const form = new FormData(formEl);
        void run(async () => {
          await api(`/api/marketplace/accounts/${form.get("accountId")}/inbox`, { method: "POST", body: JSON.stringify({ externalId: form.get("externalId"), lines: [{ sku: form.get("sku"), qty: Number(form.get("qty")) }] }) });
          await api(`/api/marketplace/accounts/${form.get("accountId")}/import`, { method: "POST" });
          formEl.reset();
          await orders.reload();
        });
      }}>
        <strong>Заказ FBS</strong>
        <label>Кабинет<select name="accountId">{accounts.data?.accounts.filter((account) => account.platform !== "wildberries").map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <label>Номер<input name="externalId" required /></label>
        <label>SKU<input name="sku" required /></label>
        <label>Количество<input name="qty" type="number" min="1" required /></label>
        <button>Зарезервировать</button>
        <small>{"WB FBS теперь через автосписание"}</small>
      </form>
      <div className="panel">
        <button onClick={() => void run(async () => {
          const account = accounts.data?.accounts.find((item) => item.enabled);
          if (!account) throw new Error("Нет подключённой площадки");
          const result = await api<{ payload: unknown }>(`/api/marketplace/accounts/${account.id}/push`, { method: "POST" });
          setPayload(JSON.stringify(result.payload, null, 2));
        })}>Выгрузить доступный остаток</button>
        {payload ? <pre>{payload}</pre> : null}
      </div>
      <table>
        <thead><tr><th>Площадка</th><th>Заказ</th><th>Статус</th><th></th></tr></thead>
        <tbody>
          {orders.data?.orders.filter((order) => matches(marketQuery, [order.platform, order.external_id, order.status])).map((order) => (
            <tr key={order.id}>
              <td>{order.platform}</td><td>{order.external_id}</td><td>{order.status}</td>
              <td>
                {order.status === "reserved" ? <>
                  <button onClick={() => void run(async () => { await api(`/api/marketplace/orders/${order.id}/ship`, { method: "POST" }); await orders.reload(); })}>Отгрузить</button>
                  <button className="ghost" onClick={() => void run(async () => { await api(`/api/marketplace/orders/${order.id}/cancel`, { method: "POST" }); await orders.reload(); })}>Отменить</button>
                </> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form className="panel row" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void run(async () => {
          await api(`/api/marketplace/accounts/${form.get("accountId")}/fbo-supplies`, { method: "POST", body: JSON.stringify({ lines: [{ itemId: form.get("itemId"), qty: Number(form.get("qty")) }] }) });
          await supplies.reload();
        });
      }}>
        <strong>Поставка FBO</strong>
        <label>Кабинет<select name="accountId">{accounts.data?.accounts.filter((account) => account.enabled).map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <label>Товар<select name="itemId">{items.data?.items.map((item) => <option key={item.id} value={item.id}>{item.sku}</option>)}</select></label>
        <label>Количество<input name="qty" type="number" min="1" required /></label>
        <button>Зарезервировать поставку</button>
      </form>
      <table>
        <thead><tr><th>Площадка</th><th>Статус</th><th></th></tr></thead>
        <tbody>
          {supplies.data?.supplies.filter((supply) => matches(marketQuery, [supply.platform, supply.status])).map((supply) => (
            <tr key={supply.id}>
              <td>{supply.platform}</td><td>{supply.status}</td>
              <td>{supply.status === "in_transit" ? <button onClick={() => void run(async () => { await api(`/api/fbo-supplies/${supply.id}/receive`, { method: "POST" }); await supplies.reload(); })}>Площадка приняла</button> : null}{supply.status === "reserved" ? <>
                <button onClick={() => void run(async () => { await api(`/api/fbo-supplies/${supply.id}/ship`, { method: "POST" }); await supplies.reload(); })}>{"\u041e\u0442\u0433\u0440\u0443\u0437\u0438\u0442\u044c"}</button>
                <button className="ghost" onClick={() => void run(async () => { await api(`/api/fbo-supplies/${supply.id}/cancel`, { method: "POST" }); await supplies.reload(); })}>{"\u041e\u0442\u043c\u0435\u043d\u0438\u0442\u044c"}</button>
              </> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const kindLabel = { backlog: "Бэклог", bug: "Ошибка" };
const statusLabel = { open: "Открыто", in_progress: "В работе", done: "Готово" };

export function TrackerPage() {
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const [trackerQuery, setTrackerQuery] = useState("");
  const query = new URLSearchParams();
  if (kind) query.set("kind", kind);
  if (status) query.set("status", status);
  const { data, error, setError, reload } = useData<{ items: Array<{ id: string; title: string; description: string; kind: "backlog" | "bug"; status: "open" | "in_progress" | "done"; created_at: string }> }>(`/api/tracker?${query.toString()}`);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    try {
      await api("/api/tracker", { method: "POST", body: JSON.stringify({ title: form.get("title"), description: form.get("description"), kind: form.get("kind") }) });
      formEl.reset();
      await reload();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Ошибка"); }
  }

  return (
    <section>
      <h2>Бэклог разработки</h2>
      <p className="lead">Задачи по самой программе: что предстоит сделать и какие ошибки уже нашлись. Это не задания кладовщику и не складские документы.</p>
      <ErrorNote text={error} />
      <form className="panel" onSubmit={create}>
        <div className="row">
          <label>Заголовок<input name="title" required /></label>
          <label>Тип<select name="kind"><option value="backlog">Бэклог</option><option value="bug">Ошибка</option></select></label>
          <button>Записать</button>
        </div>
        <label style={{ marginTop: 8 }}>Описание<textarea name="description" /></label>
      </form>
      <div className="filters">
        <select value={kind} onChange={(event) => setKind(event.target.value)}>
          <option value="">Все типы</option>
          <option value="backlog">Бэклог</option>
          <option value="bug">Ошибки</option>
        </select>
        <select value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">Все статусы</option>
          <option value="open">Открыто</option>
          <option value="in_progress">В работе</option>
          <option value="done">Готово</option>
        </select>
        <SearchField value={trackerQuery} onChange={setTrackerQuery} />
      </div>
      <table>
        <thead><tr><th>Когда</th><th>Тип</th><th>Статус</th><th>Запись</th><th></th></tr></thead>
        <tbody>
          {data?.items.filter((item) => matches(trackerQuery, [item.title, item.description, kindLabel[item.kind], statusLabel[item.status]])).map((item) => (
            <tr key={item.id}>
              <td>{fmtDateTime(item.created_at)}</td>
              <td><span className="tag">{kindLabel[item.kind]}</span></td>
              <td>{statusLabel[item.status]}</td>
              <td><b>{item.title}</b><div>{item.description}</div></td>
              <td className="row">
                {(["open", "in_progress", "done"] as const).map((next) => (
                  <button key={next} className={next === "done" ? "ghost" : next === item.status ? "" : "ghost"} disabled={item.status === next} onClick={async () => {
                    try { await api(`/api/tracker/${item.id}`, { method: "PATCH", body: JSON.stringify({ status: next }) }); await reload(); }
                    catch (reason) { setError(reason instanceof Error ? reason.message : "Ошибка"); }
                  }}>{statusLabel[next]}</button>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
