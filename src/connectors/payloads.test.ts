import { describe, expect, it } from "vitest";
import { buildOzonStockBody, buildWbStockBody, buildYmStockBody, parseOzonPostings, parseWbOrders, parseYmOrders } from "./payloads.js";

describe("коннекторы площадок", () => {
  it("собирает остаток FBS в формат Ozon, затем Wildberries и Яндекс Маркета", () => {
    const rows = [{ sku: "WATER", available: 4 }];
    expect(buildOzonStockBody("55", rows).stocks[0]).toMatchObject({ offer_id: "WATER", stock: 4, warehouse_id: 55 });
    expect(buildWbStockBody(rows).stocks[0]).toEqual({ sku: "WATER", amount: 4 });
    expect(buildYmStockBody(rows).skus[0]).toMatchObject({ sku: "WATER" });
  });

  it("читает заказы площадок", () => {
    expect(parseOzonPostings({ result: { postings: [{ posting_number: "A-1", products: [{ offer_id: "WATER", quantity: 2 }] }] } })).toEqual([
      { externalId: "A-1", lines: [{ sku: "WATER", qty: 2 }] },
    ]);
    expect(parseWbOrders({ orders: [{ id: 9, article: "WATER", quantity: 1 }] })).toEqual([
      { externalId: "9", lines: [{ sku: "WATER", qty: 1 }] },
    ]);
    expect(parseYmOrders({ orders: [{ id: 3, items: [{ offerId: "WATER", count: 4 }] }] })).toEqual([
      { externalId: "3", lines: [{ sku: "WATER", qty: 4 }] },
    ]);
  });
});
