import { describe, expect, it } from "vitest";
import { enqueue, markDone, pending, validateScan } from "./offline-queue.js";

const line = { locationBarcode: "LOC-A01", barcode: "4601111111111", qty: 2, confirmedQty: 0, requiresMarking: false };

describe("очередь ТСД", () => {
  it("не дублирует операцию с тем же ключом и оставляет её в очереди до подтверждения", () => {
    const first = enqueue([], {
      clientOperationId: "op-1",
      taskId: "t",
      lineId: "l",
      locationBarcode: "LOC-A01",
      itemBarcode: "4601111111111",
      qty: 1,
      state: "pending",
    });
    const second = enqueue(first, { ...first[0]!, clientOperationId: "op-1" });
    expect(second).toHaveLength(1);
    expect(pending(second)).toHaveLength(1);
    expect(pending(markDone(second, "op-1"))).toHaveLength(0);
  });

  it("останавливает чужой штрихкод и чужую ячейку до отправки", () => {
    expect(validateScan(line, { locationBarcode: "LOC-X", itemBarcode: line.barcode, qty: 1 }, "source")).toMatch(/Ячейка/);
    expect(validateScan(line, { locationBarcode: line.locationBarcode, itemBarcode: "999", qty: 1 }, "source")).toMatch(/Штрихкод/);
    expect(validateScan(line, { locationBarcode: line.locationBarcode, itemBarcode: line.barcode, qty: 1 }, "source")).toBeNull();
    expect(validateScan(
      { ...line, barcodes: [line.barcode, "4609999999999"] },
      { locationBarcode: line.locationBarcode, itemBarcode: "4609999999999", qty: 1 },
      "source",
    )).toBeNull();
  });
});
