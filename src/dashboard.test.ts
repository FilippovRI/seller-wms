import { describe, expect, it } from "vitest";
import { deny, type SessionUser } from "./auth.js";
import { buildDaily, buildTiles, lastWeek, periodTotals, prevPeriod, tile } from "./dashboard.js";
import { isMoneyPath } from "./money-lock.js";
import { xlsx } from "./xlsx.js";
import { readXlsx } from "./xlsx-read.js";

const user = (role: string) => ({ id: "1", organizationId: "o", login: role, role, warehouseId: null, guideCompleted: true, menus: null }) as unknown as SessionUser;
const rr = [
  { date: "2026-10-27", nmId: "1", sa: "A-1", doc: "Продажа", qty: 2, retail: 2000, pay: 1400, delivery: 0, storage: 0, penalty: 0, deduction: 0, acceptance: 0, ext: 1, acquiring: 30, spp: 10 },
  { date: "2026-10-27", nmId: "1", sa: "A-1", doc: "", qty: 0, retail: 0, pay: 0, delivery: 150, storage: 0, penalty: 0, deduction: 0, acceptance: 0 },
  { date: "2026-10-28", nmId: "1", sa: "A-1", doc: "Возврат", qty: 1, retail: 1000, pay: 700, delivery: 50, storage: 0, penalty: 0, deduction: 0, acceptance: 0, ext: 1, acquiring: 15, spp: 10 },
  { date: "2026-10-28", nmId: "", doc: "", qty: 0, retail: 0, pay: 0, delivery: 0, storage: 40, penalty: 10, deduction: 20, acceptance: 5 },
  { date: "2026-10-20", nmId: "1", sa: "A-1", doc: "Продажа", qty: 1, retail: 1000, pay: 700, delivery: 60, storage: 0, penalty: 0, deduction: 0, acceptance: 0 },
];

describe("дашборд", () => {
  it("закрыт для менеджера и кладовщика, открыт админу, под паролем «Деньги»", () => {
    for (const role of ["manager", "warehouse", "fulfillment"]) for (const p of ["/api/dashboard", "/api/dashboard/xlsx", "/api/dashboard/settings", "/api/dashboard/cost"]) expect(deny(user(role), "GET", p), role + p).toBeTruthy();
    expect(deny(user("admin"), "GET", "/api/dashboard")).toBeNull();
    expect(isMoneyPath("/api/dashboard")).toBe(true);
  });
  it("периоды: прошлая неделя и предыдущий такой же длины", () => {
    expect(lastWeek("2026-11-03")).toEqual({ from: "2026-10-26", to: "2026-11-01" });
    expect(prevPeriod("2026-10-26", "2026-11-01")).toEqual({ from: "2026-10-19", to: "2026-10-25" });
  });
  it("считает реализацию, к перечислению, комиссию, налог и прибыль", () => {
    const d = buildDaily(rr, [{ date: "2026-10-30T10:00:00", nmId: "1", sa: "A-1", price: 900, forPay: 600, isReturn: false }], [{ date: "2026-10-29T09:00:00", nmId: "1", price: 950, isCancel: false }, { date: "2026-10-29T09:00:00", nmId: "1", price: 950, isCancel: true }]);
    expect(d.rrTo).toBe("2026-10-28");
    const { totals: t, items, byDay } = periodTotals(d, "2026-10-26", "2026-11-01", (nm) => (nm === "1" ? 300 : null), 6);
    expect(t.sales).toBe(2900); expect(t.realization).toBe(1900); expect(t.sold).toBe(3); expect(t.ret).toBe(1);
    expect(t.payout).toBeCloseTo(1400 - 700 + 600 - 200 - 40 - 10 - 20 - 5);
    expect(t.commission).toBeCloseTo(1900 - 1300 - 15);
    expect(t.tax).toBeCloseTo(114);
    expect(t.cost).toBe(600);
    expect(t.profit).toBeCloseTo(t.payout - 114 - 600);
    expect(t.orders).toBe(1); expect(t.est).toBe(1);
    expect(items.find((x) => x.nm === "")?.storage).toBe(40);
    expect(byDay).toHaveLength(7);
    const prev = periodTotals(d, "2026-10-19", "2026-10-25", () => 300, 6).totals;
    const tiles = buildTiles(t, prev, null);
    const sales = tiles.find((x) => x.key === "sales")!;
    expect(sales.delta).toBe(1900); expect(sales.good).toBe(true);
    expect(tiles.find((x) => x.key === "logistics")!.good).toBe(false);
  });
  it("без себестоимости — плитки «нет себестоимости»", () => {
    const d = buildDaily(rr, [], []);
    const c = periodTotals(d, "2026-10-26", "2026-11-01", () => null, 6, false);
    expect(c.totals.profit).toBeNull();
    expect(c.byDay.every((x) => x.profit === null)).toBe(true);
    const tiles = buildTiles(c.totals, c.totals, null);
    expect(tiles.find((x) => x.key === "profit")!.missing).toBe("нет себестоимости");
    expect(tiles.find((x) => x.key === "roi")!.value).toBeNull();
  });
  it("цвет плитки: рост расходов — плохо", () => {
    expect(tile("x", "x", "rub", 120, 100, "down").good).toBe(false);
    expect(tile("x", "x", "rub", 120, 100, "up").deltaPct).toBe(20);
    expect(tile("x", "x", "rub", 80, 100, "up").good).toBe(false);
  });
  it("читает xlsx для импорта себестоимости", () => {
    const rows = readXlsx(xlsx([{ name: "Лист", rows: [["Артикул", "Себестоимость"], ["A-1", 312.5], ["Б-2", "100"]] }]));
    expect(rows).toEqual([["Артикул", "Себестоимость"], ["A-1", "312.5"], ["Б-2", "100"]]);
  });
});
