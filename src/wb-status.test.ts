import { describe, expect, it } from "vitest";
import { cleanWarehouseName, homeWbStock, isExcludedWbSupply, wbSupplyStatusName } from "./wb-status.js";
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
  it("excludes listed WB supplies from the in-transit tile", () => {
    expect(isExcludedWbSupply({ supplyId: "37980757" })).toBe(true);
    expect(isExcludedWbSupply({ preorderId: "37980757" })).toBe(true);
    expect(isExcludedWbSupply({ supplyId: "17539517" })).toBe(false);
    const r = homeWbStock(null, {
      at: "2026-11-06T03:31:22.213Z",
      rows: [
        { supplyId: "37980757", status: "3", goods: [{ quantity: 1576, accepted: 0 }] },
        { supplyId: "17539517", status: "3", goods: [{ quantity: 880, accepted: 0 }] },
        { supplyId: "27422187", status: "2", goods: [{ quantity: 200, accepted: 0 }] },
        { supplyId: "31448382", status: "3", goods: [{ quantity: 80, accepted: 0 }] },
        { supplyId: "40883293", status: "4", goods: [{ quantity: 984, accepted: 983 }] },
      ],
    });
    expect(r.transit).toBe(1161);
    expect(r.transitSupplies).toBe(4);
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
