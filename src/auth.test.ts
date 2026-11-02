import { describe, expect, it } from "vitest";
import { deny, type Role } from "./auth.js";

const u = (role: Role) => ({ id: "u", organizationId: "o", login: role, role, warehouseId: null, guideCompleted: true, menus: null }) as Parameters<typeof deny>[0];

describe("roles", () => {
  it("admin can do everything", () => {
    expect(deny(u("admin"), "POST", "/api/users")).toBeNull();
    expect(deny(u("admin"), "PUT", "/api/companies/1")).toBeNull();
  });
  it("manager: everything except settings, users, tokens, money", () => {
    expect(deny(u("manager"), "GET", "/api/money")).not.toBeNull();
    expect(deny(u("manager"), "GET", "/api/marketplace/orders")).toBeNull();
    expect(deny(u("manager"), "POST", "/api/documents")).toBeNull();
    expect(deny(u("manager"), "GET", "/api/users")).not.toBeNull();
    expect(deny(u("manager"), "POST", "/api/admin/notifications")).not.toBeNull();
    expect(deny(u("manager"), "PUT", "/api/companies/1")).not.toBeNull();
    expect(deny(u("manager"), "PUT", "/api/marketplace/fbs/settings")).not.toBeNull();
  });
  it("warehouse: stock and documents, no money or settings", () => {
    expect(deny(u("warehouse"), "GET", "/api/balances")).toBeNull();
    expect(deny(u("warehouse"), "POST", "/api/documents")).toBeNull();
    expect(deny(u("warehouse"), "GET", "/api/money")).not.toBeNull();
    expect(deny(u("warehouse"), "POST", "/api/money/expenses")).not.toBeNull();
    expect(deny(u("warehouse"), "GET", "/api/users")).not.toBeNull();
    expect(deny(u("warehouse"), "PUT", "/api/companies/1")).not.toBeNull();
  });
});
