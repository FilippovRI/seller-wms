import { describe, expect, it } from "vitest";
import { prefillClaims } from "./ff-adjust.js";

describe("ff claims prefill", () => {
  it("adds new, refreshes open, keeps sent", () => {
    const base = { reason: "r", comment: "", createdAt: "x" };
    const claims = [{ id: "1", itemId: "a", sku: "A", qty: 5, status: "open", ...base }, { id: "2", itemId: "b", sku: "B", qty: 3, status: "sent", ...base }];
    const r = prefillClaims(claims, [{ itemId: "a", sku: "A", shortage: 9 }, { itemId: "b", sku: "B", shortage: 4 }, { itemId: "c", sku: "C", shortage: 2 }, { itemId: "d", sku: "D", shortage: -1 }]);
    expect(r.added).toBe(1);
    expect(r.claims.map((c) => [c.sku, c.qty, c.status])).toEqual([["A", 9, "open"], ["B", 3, "sent"], ["C", 2, "open"]]);
  });
});
