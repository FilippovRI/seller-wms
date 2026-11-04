import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, Route, Routes, useLocation, useSearchParams } from "react-router-dom";
import { api } from "./api";
import { FulfillmentDesk, NotificationsPage, TokensPage, UsersPage } from "./admin";
import { journals } from "./documents";
import { Guide, stepsFor } from "./guide";
import { GlobalSearch } from "./lookup";
import { CompaniesPage } from "./companies";
import { EmployeesPage } from "./employees";
import { CustomersPage, DocumentsPage, HomePage, ItemsPage, MarketPage, StockPage, SuppliersPage, TasksPage, TrackerPage, WarehousesPage } from "./pages";
import { StatementPage } from "./reports";
import { OverviewPage } from "./overview";
import { HistoryPage } from "./history";
import { MoneyPage } from "./money";
import { DashboardPage } from "./dashboard";
import { MarkingPage } from "./marking";
import { JournalPage } from "./journal";
import { VideosPage } from "./videos";
import { FfReconcilePage } from "./ff-reconcile";
import { FfInventoryPage } from "./ff-inventory";
import { SupplyPlanPage } from "./supply-plan";
import { AcceptancePage } from "./acceptance";
import { SessionContext, type SessionUser } from "./session";
import { APP_VERSION } from "../../src/version.js";

type LinkItem = readonly [string, string];

const catalogLinks: LinkItem[] = [
  ["/companies", "Организации"],
  ["/items", "Номенклатура"],
  ["/warehouses", "Склады и ячейки"],
  ["/suppliers", "Поставщики"],
  ["/customers", "Клиенты"],
  ["/employees", "Сотрудники склада"],
];

const MGR_ONLY = new Set(["/supply-plan", "/acceptance", "/ff-inventory"]);

const reportLinks: LinkItem[] = [
  ["/overview", "Где и сколько"], ["/history", "\u0418\u0441\u0442\u043e\u0440\u0438\u044f"], ["/money", "\u0414\u0435\u043d\u044c\u0433\u0438"], ["/marking", "\u0427\u0435\u0441\u0442\u043d\u044b\u0439 \u0437\u043d\u0430\u043a"], ["/ff-reconcile", "\u0421\u0432\u0435\u0440\u043a\u0430 \u0424\u0424"], ["/ff-inventory", "Инвентаризации ФФ"],
  ["/stock", "Остатки"],
  ["/supply-plan", "Планирование поставок"],
  ["/acceptance", "Приёмка WB"],
  ["/reports/suppliers", "Ведомость по поставщикам"],
  ["/reports/shipments", "Ведомость по отгрузкам"],
];

const adminLinks: LinkItem[] = [
  ["/admin/users", "Пользователи и роли"],
  ["/admin/tokens", "Токены кабинетов"],
  ["/admin/notifications", "Уведомления"],
  ["/admin/journal", "Журнал"],
  ["/admin/videos", "Видеоинструкции"],
  ["/tracker", "Бэклог разработки"],
];

const documentLinks: LinkItem[] = [
  ...journals.map(([type, label]) => [`/documents?journal=${type}`, label] as const),
  ["/tasks", "Задания склада"],
];

const roleLabel: Record<string, string> = {
  manager: "\u041c\u0435\u043d\u0435\u0434\u0436\u0435\u0440",
  admin: "Администратор",
  warehouse: "Кладовщик",
  fulfillment: "Фулфилмент",
};

export function App() {
  const [user, setUser] = useState<SessionUser | null | undefined>(undefined);

  useEffect(() => {
    api<{ user: SessionUser }>("/api/session")
      .then((data) => setUser(data.user))
      .catch(() => setUser(null));
  }, []);

  if (user === undefined) return <p className="lead" style={{ padding: 24 }}>Загрузка…</p>;
  if (!user) return <Login onSuccess={setUser} />;

  return (
    <SessionContext.Provider value={user}>
      <Shell user={user} onLogout={() => setUser(null)} />
    </SessionContext.Provider>
  );
}

function Shell({ user, onLogout }: { user: SessionUser; onLogout: () => void }) {
  const location = useLocation();
  const [params] = useSearchParams();
  const [forced, setForced] = useState<Record<string, boolean>>({
    Справочники: true,
    Документы: true,
    Отчеты: true,
    Администрирование: true,
    Фулфилмент: true,
  });
  const [guide, setGuide] = useState(!user.guideCompleted);
  const revealSection = useCallback((title: string) => {
    setForced((current) => current[title] ? current : { ...current, [title]: true });
  }, []);

  const sections = (user.role === "fulfillment"
    ? [{ title: "Фулфилмент", links: [["/fulfillment", "Остаток и приёмка"]] as LinkItem[] }]
    : [
        { title: "Справочники", links: catalogLinks },
        { title: "Документы", links: documentLinks },
        { title: "Отчеты", links: user.role === "warehouse" || user.role === "manager" ? [...reportLinks.filter(([to]) => to !== "/money" && (user.role === "manager" || !MGR_ONLY.has(to))), ...(user.role === "manager" ? [["/market", "Маркетплейсы"] as LinkItem] : [])] : user.role === "admin" ? [["/dashboard", "Дашборд"] as LinkItem, ...reportLinks, ["/market", "Маркетплейсы"] as LinkItem] : user.role === "manager" ? [...reportLinks, ["/market", "Маркетплейсы"] as LinkItem] : reportLinks },
        ...(user.role === "admin" ? [{ title: "Администрирование", links: adminLinks }] : []),
      ]
  ).map((section) => ({ ...section, links: shown(user, section.links) })).filter((section) => section.links.length > 0);

  const activeTitle = sections.find((section) => section.links.some(([to]) => isCurrent(to, location.pathname, params)))?.title;
  const journals = shown(user, documentLinks);
  const showDocBar = user.role !== "fulfillment" && journals.length > 0 && (location.pathname === "/documents" || location.pathname === "/tasks");
  const showHome = !user.menus || user.menus.includes("/");
  const journal = params.get("journal") ?? "";

  useEffect(() => {
    document.querySelector(".function-bar a.active")?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [location.pathname, journal]);

  function openSection(title: string) {
    const opened = title in forced ? forced[title] : title === activeTitle;
    setForced((current) => ({ ...current, [title]: !opened }));
  }

  async function finishGuide() {
    setGuide(false);
    try { await api("/api/guide/complete", { method: "POST" }); } catch { /* повторное закрытие не мешает работе */ }
  }

  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => { setNavOpen(false); }, [location.pathname, location.search]);

  async function logout() {
    await api("/api/logout", { method: "POST" });
    onLogout();
  }

  return (
    <div className="shell">
        {navOpen ? <div className="nav-backdrop" onClick={() => setNavOpen(false)} /> : null}
        <nav className={navOpen ? "nav open" : "nav"} aria-label="Разделы">
          {showHome ? <Link data-tour="home" to="/" className={location.pathname === "/" ? "active home-link" : "home-link"}>Главная</Link> : null}
          {sections.map((section) => {
            const opened = section.title in forced ? forced[section.title] : section.title === activeTitle;
            return (
              <div key={section.title} className="nav-group">
                <button
                  type="button"
                  data-tour={section.title}
                  className={opened ? "section-toggle open" : "section-toggle"}
                  aria-expanded={opened}
                  onClick={() => openSection(section.title)}
                >
                  <span>{section.title}</span>
                  <i className="mark" />
                </button>
                {opened ? (
                  <div className="nav-links">
                    {section.links.map(([to, label]) => (
                      <Link
                        key={to}
                        to={to}
                        aria-current={isCurrent(to, location.pathname, params) ? "page" : undefined}
                        className={isCurrent(to, location.pathname, params) ? "active" : ""}
                      >
                        {label}
                      </Link>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </nav>
      <div className="content">
      <header className="topbar">
        <button type="button" className="burger" aria-label="Меню" aria-expanded={navOpen} onClick={() => setNavOpen(!navOpen)}>☰</button>
        <strong className="brand">Склад <span className="version">v{APP_VERSION}</span></strong>
        <GlobalSearch />
        <span className="who">{user.login} · {roleLabel[user.role] ?? user.role}</span>
        <button type="button" className="ghost" onClick={() => setGuide(true)}>Помощник</button>
        <button type="button" className="ghost" onClick={() => void logout()}>Выйти</button>
      </header>
      {showDocBar ? (
        <nav className="function-bar" aria-label="Журналы документов">
          {journals.map(([to, label]) => (
            <Link key={to} to={to} aria-current={isCurrent(to, location.pathname, params) ? "page" : undefined} className={isCurrent(to, location.pathname, params) ? "active" : ""}>{label}</Link>
          ))}
        </nav>
      ) : null}
        <main>
          <Routes>
            <Route path="/" element={gate(user, "/", true, <HomePage />)} />
            <Route path="/companies" element={gate(user, "/companies", user.role !== "fulfillment", <CompaniesPage />)} />
            <Route path="/items" element={gate(user, "/items", user.role !== "fulfillment", <ItemsPage />)} />
            <Route path="/warehouses" element={gate(user, "/warehouses", user.role !== "fulfillment", <WarehousesPage />)} />
            <Route path="/suppliers" element={gate(user, "/suppliers", user.role !== "fulfillment", <SuppliersPage />)} />
            <Route path="/customers" element={gate(user, "/customers", user.role !== "fulfillment", <CustomersPage />)} />
            <Route path="/employees" element={gate(user, "/employees", user.role !== "fulfillment", <EmployeesPage />)} />
            <Route path="/documents" element={<DocumentsRoute user={user} />} />
            <Route path="/tasks" element={gate(user, "/tasks", user.role !== "fulfillment", <TasksPage />)} />
            <Route path="/overview" element={gate(user, "/overview", user.role !== "fulfillment", <OverviewPage />)} />
            <Route path="/ff-inventory" element={gate(user, "/ff-inventory", user.role === "admin" || user.role === "manager", <FfInventoryPage isAdmin={user.role === "admin"} />)} />
            <Route path="/ff-reconcile" element={gate(user, "/ff-reconcile", user.role !== "fulfillment", <FfReconcilePage />)} />
<Route path="/marking" element={gate(user, "/marking", user.role !== "fulfillment", <MarkingPage />)} />
<Route path="/dashboard" element={gate(user, "/dashboard", user.role === "admin", <MoneyPage render={(onLock) => <DashboardPage onLock={onLock} />} />)} />
<Route path="/money" element={gate(user, "/money", user.role === "admin", <MoneyPage />)} />
<Route path="/history" element={gate(user, "/history", user.role !== "fulfillment", <HistoryPage />)} />
          <Route path="/stock" element={gate(user, "/stock", user.role !== "fulfillment", <StockPage />)} />
            <Route path="/reports/suppliers" element={gate(user, "/reports/suppliers", user.role !== "fulfillment", <StatementPage kind="suppliers" />)} />
            <Route path="/reports/shipments" element={gate(user, "/reports/shipments", user.role !== "fulfillment", <StatementPage kind="shipments" />)} />
            <Route path="/supply-plan" element={gate(user, "/supply-plan", user.role === "admin" || user.role === "manager", <SupplyPlanPage />)} />
            <Route path="/acceptance" element={gate(user, "/acceptance", user.role === "admin" || user.role === "manager", <AcceptancePage />)} />
            <Route path="/market" element={gate(user, "/market", user.role === "admin" || user.role === "manager", <MarketPage />)} />
            <Route path="/admin/users" element={gate(user, "/admin/users", user.role === "admin", <UsersPage />)} />
            <Route path="/admin/tokens" element={gate(user, "/admin/tokens", user.role === "admin", <TokensPage />)} />
            <Route path="/admin/notifications" element={gate(user, "/admin/notifications", user.role === "admin", <NotificationsPage />)} />
            <Route path="/admin/videos" element={gate(user, "/admin/videos", user.role === "admin", <VideosPage />)} />
            <Route path="/admin/journal" element={gate(user, "/admin/journal", user.role === "admin", <JournalPage />)} />
            <Route path="/tracker" element={gate(user, "/tracker", user.role === "admin", <TrackerPage />)} />
            <Route path="/fulfillment" element={gate(user, "/fulfillment", user.role !== "warehouse", <FulfillmentDesk />)} />
          </Routes>
        </main>
      </div>
      {guide ? <Guide steps={stepsFor(user)} onSection={revealSection} onClose={() => void finishGuide()} /> : null}
    </div>
  );
}

function shown(user: SessionUser, links: LinkItem[]) {
  if (!user.menus) return links;
  return links.filter(([to]) => user.menus?.includes(to));
}

function gate(user: SessionUser, path: string, roleOk: boolean, element: ReactNode) {
  if (!roleOk || (user.menus && !user.menus.includes(path))) return <Denied />;
  return element;
}

function DocumentsRoute({ user }: { user: SessionUser }) {
  const [params] = useSearchParams();
  const journal = params.get("journal") ?? "purchase_order";
  return gate(user, `/documents?journal=${journal}`, user.role !== "fulfillment", <DocumentsPage />);
}

function isCurrent(to: string, pathname: string, params: URLSearchParams) {
  const url = new URL(to, "http://local");
  if (url.pathname === "/documents") {
    const journal = params.get("journal") ?? "purchase_order";
    return pathname === "/documents" && journal === (url.searchParams.get("journal") ?? "purchase_order");
  }
  return pathname === url.pathname;
}

function Denied() {
  return <section><h2>Недостаточно прав</h2><p className="lead">Этот раздел закрыт для вашей роли.</p></section>;
}

function Login({ onSuccess }: { onSuccess: (user: SessionUser) => void }) {
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const user = await api<SessionUser>("/api/login", {
        method: "POST",
        body: JSON.stringify({ login: form.get("login"), password: form.get("password") }),
      });
      onSuccess(user);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка");
    }
  }
  return (
    <main className="login">
      <form className="panel" onSubmit={submit}>
        <h2>Вход</h2>
        <p className="lead">Первый администратор: admin / admin. Кладовщик: store / store. Фулфилмент: alpha / alpha. Версия {APP_VERSION}.</p>
        {error ? <div className="error">{error}</div> : null}
        <label>Логин<input name="login" autoComplete="username" required /></label>
        <label>Пароль<input name="password" type="password" autoComplete="current-password" required /></label>
        <button>Войти</button>
      </form>
    </main>
  );
}
