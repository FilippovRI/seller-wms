import { describe, expect, it } from "vitest";
import { defaultWarehouse, parseColumn, reconcileShipments, type Supply } from "./ship-reconcile.js";

describe("ship-reconcile", () => {
  it("parses columns", () => {
    expect(parseColumn("КРД 30.03.", "2025")).toEqual({ city: "КРД", date: "2025-03-30" });
    expect(parseColumn("ЕКБ. 6.1", "2026").date).toBe("2026-01-06");
    expect(parseColumn("Волгоград", "2026")).toEqual({ city: "Волгоград", date: "" });
    expect(defaultWarehouse("Невинка")).toBe("Невинномысск");
    expect(defaultWarehouse("ФБС Подольск")).toBe("");
  });
  it("matches by item, date and warehouse", () => {
    const manual = [{ sku: "A", name: "a", barcode: "111", nmId: 1, shipments: [
      { column: "КРД 10.03.", year: "2025", qty: 10 }, { column: "Тула 20.03.", year: "2025", qty: 5 }, { column: "Казань 01.04.", year: "2025", qty: 7 }, { column: "ФБС 01.04.", year: "2025", qty: 3 } ] }];
    const s = (id: number, date: string, wh: string, qty: number): Supply => ({ supplyId: id, preorderId: null, createDate: date, supplyDate: date, factDate: date, status: 5, warehouse: wh, goods: [{ barcode: "111", nmId: 1, quantity: qty, accepted: qty }] });
    const r = reconcileShipments(manual, [s(1, "2025-03-12", "Краснодар (Тихорецкая)", 10), s(2, "2025-03-21", "", 4), s(3, "2025-04-01", "Тула", 7), s(4, "2025-05-01", "Тула", 9)], { "Казань": "Казань" });
    expect(r.matched.map((m) => m.supplyId)).toEqual(["1", "3"]);
    expect(r.qtyDiff.map((m) => [m.supplyId, m.diff, m.warehouseUnknown])).toEqual([["2", -1, true]]);
    expect(r.onlySheet).toEqual([]);
    expect(r.onlyWb.map((w) => w.supplyId)).toEqual(["4"]);
    expect(r.scMap.map((x) => [x.warehouse, x.city, x.pairs])).toEqual([["Тула", "Казань", 1]]);
    expect(r.summary.notWbQty).toBe(3);
  });
  it("uses warehouse only as a tie-breaker and plan qty when WB left accepted = 0", () => {
    const manual = [{ sku: "A", name: "a", barcode: "111", nmId: 1, shipments: [{ column: "ЕКБ 30.03.", year: "2026", qty: 1186 }, { column: "Тула 30.03.", year: "2026", qty: 1 }] }];
    const s = (id: number, wh: string, qty: number, acc: number): Supply => ({ supplyId: id, preorderId: null, createDate: "2026-03-30", supplyDate: "2026-03-30", factDate: "2026-03-30", status: 5, warehouse: wh, goods: [{ barcode: "111", nmId: 1, quantity: qty, accepted: acc }] } as Supply);
    const r = reconcileShipments(manual, [s(1, "СЦ Екатеринбург", 1, 1), s(2, "СЦ Чехов 2", 1186, 0)], {});
    expect(r.matched.map((m) => [m.city, m.supplyId, m.wbQty])).toEqual([["ЕКБ", "2", 1186], ["Тула", "1", 1]]);
  });
});
