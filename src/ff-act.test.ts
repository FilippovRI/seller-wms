import { describe, expect, it } from "vitest";
import { actRows } from "./ff-act.js";

const rows = [{ itemId: "a", sku: "A", name: "Товар А", api: 7, shortage: 3 }, { itemId: "b", sku: "B", name: "Товар Б", api: 0, shortage: 5 }, { itemId: "c", sku: "C", name: "", api: 4, shortage: 0 }];
const claim = (itemId: string, sku: string, qty: number, status: string) => ({ id: itemId, itemId, sku, qty, reason: "Недостача", status, comment: "", createdAt: "2026-11-01" });

describe("FF discrepancy act", () => {
  it("uses open/sent claims: expected = actual + claim, diff negative", () => {
    const r = actRows([claim("a", "A", 3, "open"), claim("b", "B", 5, "closed")], rows);
    expect(r).toEqual([{ sku: "A", name: "Товар А", expected: 10, actual: 7, diff: -3, reason: "Недостача" }]);
  });
  it("falls back to current shortages when there are no active claims", () => {
    const r = actRows([], rows);
    expect(r.map((x) => [x.sku, x.expected, x.actual, x.diff])).toEqual([["B", 5, 0, -5], ["A", 10, 7, -3]]);
  });
});
