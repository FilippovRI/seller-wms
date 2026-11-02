import { describe, expect, it } from "vitest";
import { supplyPlan } from "./supply-plan.js";
import { xlsx } from "./xlsx.js";

const sales = [
  ...Array.from({ length: 30 }, (_, k) => ({ date: `2026-10-${String(k + 1).padStart(2, "0")}`, nmId: "1", warehouse: "Коледино", isReturn: false })),
  ...Array.from({ length: 10 }, (_, k) => ({ date: `2026-10-${String(k + 1).padStart(2, "0")}`, nmId: "1", warehouse: "Казань", isReturn: false })),
  { date: "2026-10-05", nmId: "1", warehouse: "Казань", isReturn: true },
];

describe("supply plan", () => {
  it("velocity, cover and recommendation per warehouse, FF first then НВРСК", () => {
    const p = supplyPlan({ sales, stocks: [{ nmId: "1", warehouse: "Коледино", quantity: 5 }, { nmId: "1", warehouse: "Казань", quantity: 20 }],
      supplies: [{ status: 2, warehouse: "Коледино", goods: [{ nmId: 1, quantity: 10, accepted: null }] }, { status: 5, warehouse: "Казань", goods: [{ nmId: 1, quantity: 99, accepted: 99 }] }],
      items: [{ nmId: "1", sku: "A", name: "Товар", own: 100, ff: 20 }], today: "2026-10-31", days: 30, target: 30 });
    const kol = p.rows.find((r) => r.warehouse === "Коледино")!;
    expect(kol.perDay).toBe(1); expect(kol.transit).toBe(10); expect(kol.cover).toBe(15); expect(kol.need).toBe(15);
    expect(kol.fromFf).toBe(15); expect(kol.fromOwn).toBe(0);
    const kaz = p.rows.find((r) => r.warehouse === "Казань")!;
    expect(kaz.sold).toBe(9); expect(kaz.transit).toBe(0); expect(kaz.need).toBe(0);
    expect(p.stockEstimated).toBe(false);
  });
  it("splits aggregated WB stock by sales share and reports deficit", () => {
    const p = supplyPlan({ sales, stocks: [{ nmId: "1", warehouse: "Склад WB", quantity: 39 }], supplies: [], items: [{ nmId: "1", sku: "A", name: "", own: 3, ff: 0 }], today: "2026-10-31", days: 30, target: 60 });
    expect(p.stockEstimated).toBe(true);
    expect(p.rows.reduce((a, r) => a + r.wbStock, 0)).toBe(39);
    expect(p.totals.fromOwn).toBe(3); expect(p.totals.deficit).toBe(p.totals.need - 3);
  });
  it("xlsx is a zip with workbook and cyrillic text", () => {
    const b = xlsx([{ name: "План", rows: [["Склад", "шт"], ["Коледино", 5]] }]);
    expect(b.readUInt32LE(0)).toBe(0x04034b50);
    expect(b.includes(Buffer.from("xl/workbook.xml"))).toBe(true);
    expect(b.includes(Buffer.from("Коледино"))).toBe(true);
  });
});

describe("pooled WB sales", () => {
  it("splits «Склад WB РФ» sales and aggregated stock by accepted-supply shares", () => {
    const sales = Array.from({ length: 30 }, (_, k) => ({ date: `2026-10-${String(k + 1).padStart(2, "0")}`, nmId: "1", warehouse: "Склад WB РФ", isReturn: false }));
    const supplies = [{ status: "5", factDate: "2026-09-01", warehouse: "Коледино", goods: [{ nmId: 1, quantity: 300, accepted: 300 }] },
      { status: "5", factDate: "2026-09-01", warehouse: "Казань", goods: [{ nmId: 1, quantity: 100, accepted: 100 }] }];
    const p = supplyPlan({ sales, stocks: [{ nmId: "1", warehouse: "Склад WB", quantity: 20 }], supplies, items: [{ nmId: "1", sku: "A", name: "", own: 0, ff: 100 }], today: "2026-10-31", days: 30, target: 30 });
    expect(p.salesEstimated).toBe(true);
    const by = Object.fromEntries(p.rows.map((r) => [r.warehouse, r]));
    expect([by["Коледино"].sold, by["Казань"].sold]).toEqual([23, 8]);
    expect(by["Коледино"].wbStock + by["Казань"].wbStock).toBe(20);
    expect(p.totals.need).toBe(30 - 20 + 1);
  });
});
