import { describe, expect, it } from "vitest";
import { allocateOwn, fbsAvailable, post, StockError, type StockState } from "./stock.js";

const own = "own";
const cell = "cell";
const receive = "recv";
const fulfillment = "ff";
const fbo = "fbo";
const transit = "tr";
const item = "item";

function state(): StockState {
  return {
    warehouses: [
      { id: own, type: "own" },
      { id: fulfillment, type: "fulfillment" },
      { id: fbo, type: "marketplace_fbo" },
      { id: transit, type: "transit" },
    ],
    balances: [],
    markingCodes: [],
  };
}

describe("складской журнал", () => {
  it("считает доступный остаток и не продаёт чужие места хранения по FBS", () => {
    let current = state();
    current = post(current, { type: "receipt", warehouseId: own, locationId: receive, lines: [{ itemId: item, qty: 10, defectQty: 1 }] }).state;
    expect(fbsAvailable(current, item)).toBe(10);
    current = post(current, {
      type: "placement",
      warehouseId: own,
      lines: [{ itemId: item, fromLocationId: receive, toLocationId: cell, qty: 8 }],
    }).state;
    current = post(current, { type: "reservation", warehouseId: own, lines: [{ itemId: item, locationId: cell, qty: 3 }] }).state;
    expect(fbsAvailable(current, item)).toBe(7);
    const shipped = post(current, {
      type: "transfer_ship",
      documentId: "doc-1",
      fromWarehouseId: own,
      transitWarehouseId: transit,
      toWarehouseId: fulfillment,
      consumeReservation: false,
      lines: [{ itemId: item, locationId: cell, qty: 2 }],
    }).state;
    expect(fbsAvailable(shipped, item)).toBe(5);
    expect(shipped.balances.find((row) => row.warehouseId === transit)?.onHand).toBe(2);
    const arrived = post(shipped, {
      type: "transfer_receive",
      documentId: "doc-1",
      transitWarehouseId: transit,
      toWarehouseId: fulfillment,
      lines: [{ itemId: item, qty: 2 }],
    }).state;
    expect(fbsAvailable(arrived, item)).toBe(5);
    expect(arrived.balances.find((row) => row.warehouseId === fulfillment)?.onHand).toBe(2);
    const mirrored = post(arrived, { type: "fulfillment_sync", warehouseId: fulfillment, lines: [{ itemId: item, onHand: 9 }] }).state;
    expect(fbsAvailable(mirrored, item)).toBe(5);
    expect(mirrored.balances.find((row) => row.warehouseId === fulfillment)?.onHand).toBe(9);
    expect(() => post(mirrored, { type: "reservation", warehouseId: fulfillment, lines: [{ itemId: item, locationId: cell, qty: 1 }] })).toThrow(StockError);
    expect(() => allocateOwn(mirrored, own, item, 6)).toThrow(/Недостаточно/);
    expect(allocateOwn(mirrored, own, item, 5)).toHaveLength(2);
  });

  it("отказывает в повторном коде маркировки", () => {
    let current = post(state(), {
      type: "receipt",
      warehouseId: own,
      locationId: cell,
      lines: [{ itemId: item, qty: 1, markingCodes: ["ABC"] }],
    }).state;
    expect(() =>
      post(current, {
        type: "receipt",
        warehouseId: own,
        locationId: cell,
        lines: [{ itemId: item, qty: 1, markingCodes: ["ABC"] }],
      }),
    ).toThrow(/уже есть/);
    current = post(current, {
      type: "shipment",
      warehouseId: own,
      consumeReservation: false,
      lines: [{ itemId: item, locationId: cell, qty: 1, markingCodes: ["ABC"] }],
    }).state;
    expect(current.markingCodes[0]?.status).toBe("shipped");
    expect(() =>
      post(current, {
        type: "shipment",
        warehouseId: own,
        consumeReservation: false,
        lines: [{ itemId: item, locationId: cell, qty: 1, markingCodes: ["ABC"] }],
      }),
    ).toThrow(/не найден/);
  });

  it("инвентаризация проводит разницу, а не ручную правку", () => {
    const received = post(state(), {
      type: "receipt",
      warehouseId: own,
      locationId: cell,
      lines: [{ itemId: item, qty: 4 }],
    }).state;
    const counted = post(received, {
      type: "inventory",
      warehouseId: own,
      lines: [{ itemId: item, locationId: cell, countedOnHand: 3 }],
    });
    expect(counted.lines).toEqual([
      expect.objectContaining({ onHandDelta: -1, itemId: item, locationId: cell }),
    ]);
    expect(fbsAvailable(counted.state, item)).toBe(3);
  });

  it("поставка FBO уходит из своего FBS и остаётся на складе площадки", () => {
    let current = post(state(), {
      type: "receipt",
      warehouseId: own,
      locationId: cell,
      lines: [{ itemId: item, qty: 5 }],
    }).state;
    current = post(current, { type: "reservation", warehouseId: own, lines: [{ itemId: item, locationId: cell, qty: 2 }] }).state;
    current = post(current, {
      type: "transfer_ship",
      documentId: "fbo-1",
      fromWarehouseId: own,
      transitWarehouseId: transit,
      toWarehouseId: fbo,
      consumeReservation: true,
      lines: [{ itemId: item, locationId: cell, qty: 2 }],
    }).state;
    expect(fbsAvailable(current, item)).toBe(3);
    expect(current.balances.some((row) => row.warehouseId === fbo)).toBe(false);
    current = post(current, {
      type: "transfer_receive",
      documentId: "fbo-1",
      transitWarehouseId: transit,
      toWarehouseId: fbo,
      lines: [{ itemId: item, qty: 2 }],
    }).state;
    expect(fbsAvailable(current, item)).toBe(3);
    expect(current.balances.find((row) => row.warehouseId === fbo)?.onHand).toBe(2);
  });
});
