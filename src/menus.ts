export const menuCatalog = [
  ["/", "Главная"],
  ["/companies", "Организации"],
  ["/items", "Номенклатура"],
  ["/warehouses", "Склады и ячейки"],
  ["/suppliers", "Поставщики"],
  ["/customers", "Клиенты"],
  ["/employees", "Сотрудники склада"],
  ["/documents?journal=purchase_order", "Заказ поставщику"],
  ["/documents?journal=receipt", "Поступления"],
  ["/documents?journal=supplier_return", "Возврат поставщику"],
  ["/documents?journal=transfer_order", "Заказ на перемещение"],
  ["/documents?journal=transfer", "Перемещение"],
  ["/documents?journal=inventory", "Инвентаризация"],
  ["/documents?journal=customer_order", "Заказ клиента"],
  ["/documents?journal=sale", "Реализация"],
  ["/documents?journal=customer_return", "Возврат товаров клиента"],
  ["/tasks", "Задания склада"],
  ["/dashboard", "Дашборд"], ["/overview", "Где и сколько"], ["/history", "\u0418\u0441\u0442\u043e\u0440\u0438\u044f"], ["/money", "\u0414\u0435\u043d\u044c\u0433\u0438"], ["/marking", "\u0427\u0435\u0441\u0442\u043d\u044b\u0439 \u0437\u043d\u0430\u043a"], ["/ff-reconcile", "\u0421\u0432\u0435\u0440\u043a\u0430 \u0424\u0424"], ["/ff-inventory", "Инвентаризации ФФ"],
  ["/stock", "Остатки"],
  ["/supply-plan", "Планирование поставок"], ["/acceptance", "Приёмка WB"],
  ["/reports/suppliers", "Ведомость по поставщикам"],
  ["/reports/shipments", "Ведомость по отгрузкам"],
  ["/market", "Маркетплейсы"],
  ["/admin/users", "Пользователи и роли"],
  ["/admin/tokens", "Токены кабинетов"],
  ["/admin/notifications", "Уведомления"],
  ["/admin/journal", "Журнал"],
  ["/tracker", "Бэклог разработки"],
  ["/fulfillment", "Фулфилмент"],
] as const;

const allowed = new Set<string>(menuCatalog.map(([path]) => path));

export function cleanMenus(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(String).filter((item) => allowed.has(item)))];
}

export function parseMenus(value: string | null | undefined): string[] {
  return cleanMenus((value ?? "").split(",").map((item) => item.trim()).filter(Boolean));
}
