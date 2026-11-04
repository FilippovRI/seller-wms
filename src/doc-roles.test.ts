import { describe, expect, it } from "vitest";
import { deny, type SessionUser } from "./auth.js";
const user = (role: string) => ({ id: "1", organizationId: "o", login: role, role, warehouseId: null, guideCompleted: true, menus: null }) as unknown as SessionUser;
// Всё, что дёргает страница документов при открытии/работе с Поступлением и Реализацией.
const page: [string, string][] = [["GET", "/api/documents"], ["GET", "/api/documents/d1"], ["GET", "/api/documents/d1/links"], ["PATCH", "/api/documents/d1"],
  ["POST", "/api/documents"], ["GET", "/api/items"], ["GET", "/api/warehouses"], ["GET", "/api/locations"], ["GET", "/api/suppliers"],
  ["GET", "/api/customers"], ["GET", "/api/companies"], ["GET", "/api/balances"], ["GET", "/api/session"]];
describe("документы открываются у менеджера", () => {
  it("менеджеру не запрещён ни один запрос страницы документов", () => {
    for (const [m, p] of page) expect(deny(user("manager"), m, p), `${m} ${p}`).toBeNull();
  });
  it("кладовщик читает документы и справочники", () => {
    for (const [m, p] of page.filter(([m]) => m === "GET")) expect(deny(user("warehouse"), m, p), p).toBeNull();
  });
});
