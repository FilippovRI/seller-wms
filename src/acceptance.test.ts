import { describe, expect, it } from "vitest";
import { acceptance } from "./acceptance.js";

const supplies = [
  { supplyId: 1, factDate: "2026-10-05", status: "5", warehouse: "Коледино", goods: [{ barcode: "b1", quantity: 10, accepted: 8 }, { barcode: "b2", quantity: 5, accepted: 5 }] },
  { supplyId: 2, factDate: "2026-10-10", status: "5", warehouse: "Казань", goods: [{ barcode: "b1", quantity: 6, accepted: 6 }] },
  { supplyId: 4, factDate: "2024-01-05", status: "5", goods: [{ barcode: "b1", quantity: 900, accepted: 0 }] },
  { supplyId: 3, supplyDate: "2026-10-20", status: "3", warehouse: "Тула", goods: [{ barcode: "b2", quantity: 4, accepted: 0 }] },
];
const ff = [{ wbSupplyId: "1", items: [{ barcode: "b1", count: 10 }, { barcode: "b2", count: 6 }] }];
const sheet = new Map([["2", new Map([["b1", 7]])]]);

describe("WB acceptance control", () => {
  it("compares shipped (FF docs / sheet / plan) with accepted", () => {
    const r = acceptance({ supplies, ff, sheet, skus: new Map([["b1", "SKU1"]]) });
    const by = Object.fromEntries(r.rows.map((x) => [x.supplyId, x]));
    expect([by["1"].channel, by["1"].basis, by["1"].shipped, by["1"].accepted, by["1"].diff]).toEqual(["ff", "ff", 16, 13, -3]);
    expect([by["2"].channel, by["2"].basis, by["2"].diff]).toEqual(["own", "sheet", -1]);
    expect([by["3"].basis, by["3"].done]).toEqual(["plan", false]);
    expect([by["4"].noData, by["4"].done]).toEqual([true, false]);
    expect(r.totals).toMatchObject({ noData: 1, done: 2, shortSupplies: 2, shortQty: 4 });
    expect(r.items[0]).toMatchObject({ barcode: "b1", sku: "SKU1", diff: -3, supplies: 2 });
  });
  it("filters by period and channel", () => {
    expect(acceptance({ supplies, ff, sheet, channel: "own" }).rows.map((x) => x.supplyId)).toEqual(["3", "2", "4"]);
    expect(acceptance({ supplies, ff, sheet, from: "2026-10-06", to: "2026-10-15" }).rows.map((x) => x.supplyId)).toEqual(["2"]);
  });
});
