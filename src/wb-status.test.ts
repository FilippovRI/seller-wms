import { describe, expect, it } from "vitest";
import { cleanWarehouseName, homeWbStock, wbSupplyStatusName } from "./wb-status.js";
import { withExpense } from "../web/src/money-state.js";

describe("wb-status", () => {
  it("maps raw WB supply statuses to Russian names", () => {
    expect(wbSupplyStatusName(1)).toBe("Не запланировано");
    expect(wbSupplyStatusName("5")).toBe("Принято");
    expect(wbSupplyStatusName("Принято")).toBe("Принято");
    expect(wbSupplyStatusName(null)).toBe("");
  });
  it("cleans false/null warehouse names", () => {
    expect(cleanWarehouseName(false)).toBe("");
    expect(cleanWarehouseName("false")).toBe("");
    expect(cleanWarehouseName(null)).toBe("");
    expect(cleanWarehouseName(" Коледино ")).toBe("Коледино");
  });
  it("home tiles use WB stock snapshot and in-transit supplies", () => {
    const r = homeWbStock({ at: "2026-11-05T03:00:00Z", rows: [{ quantity: 10 }, { quantity: "5" }] },
      { at: "2026-11-02T00:00:00Z", rows: [
        { status: "2", goods: [{ quantity: 7, accepted: 0 }] },
        { status: "4", goods: [{ quantity: 10, accepted: 6 }] },
        { status: "5", goods: [{ quantity: 100, accepted: 100 }] },
        { status: "1", goods: [{ quantity: 50 }] },
      ] });
    expect(r).toEqual({ fbo: 15, fboAt: "2026-11-05T03:00:00Z", transit: 11, transitSupplies: 2, suppliesAt: "2026-11-02T00:00:00Z" });
    expect(homeWbStock(null, null)).toEqual({ fbo: 0, fboAt: null, transit: 0, transitSupplies: 0, suppliesAt: null });
  });
});

describe("money: new expense appears immediately", () => {
  const base = { expenses: [{ id: "a", date: "2026-11-01", category: "ads", amount: 100, comment: "" }], expByCat: { ads: 100 }, expTotal: 100, totals: { net: 1000 } };
  it("adds expense in period", () => {
    const m = withExpense(base, { id: "b", date: "2026-11-04", category: "ads", amount: 50, comment: "x" }, "2026-11-01", "2026-11-05")!;
    expect(m.expenses.map((e) => e.id)).toEqual(["b", "a"]);
    expect(m.expTotal).toBe(150); expect(m.expByCat.ads).toBe(150); expect(m.totals.net).toBe(950);
  });
  it("skips duplicates and out-of-period", () => {
    expect(withExpense(base, base.expenses[0], "", "")).toBe(base);
    expect(withExpense(base, { id: "c", date: "2026-10-01", category: "ads", amount: 1, comment: "" }, "2026-11-01", "2026-11-05")).toBe(base);
  });
});
