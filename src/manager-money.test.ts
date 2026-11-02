import { describe, expect, it } from "vitest";
import { deny, type SessionUser } from "./auth.js";
const m = { id: "1", organizationId: "o", login: "manager", role: "manager", warehouseId: null, guideCompleted: true, menus: null } as unknown as SessionUser;
describe("manager has no money access", () => {
  it("denies money, settlements, tokens, backups", () => {
    for (const [method, p] of [["GET", "/api/money"], ["POST", "/api/money/cost"], ["POST", "/api/money/expenses"], ["GET", "/api/money-lock"], ["POST", "/api/money-lock/unlock"],
      ["POST", "/api/history/wb-realization"], ["GET", "/api/backup"], ["GET", "/api/marketplace/accounts"], ["POST", "/api/companies"], ["GET", "/api/users"], ["GET", "/api/admin/fulfillment-tokens"]]) {
      expect(deny(m, method!, p!), p).toBeTruthy();
    }
  });
  it("allows stock, documents, supplies, FF, reconciliation", () => {
    for (const [method, p] of [["GET", "/api/overview"], ["GET", "/api/documents"], ["POST", "/api/documents"], ["GET", "/api/ship-reconcile"], ["GET", "/api/ff-reconcile"],
      ["GET", "/api/ff-adjust"], ["GET", "/api/tasks"], ["GET", "/api/companies"], ["GET", "/api/history"], ["GET", "/api/marking"]]) {
      expect(deny(m, method!, p!), p).toBeNull();
    }
  });
});
