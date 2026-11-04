import { describe, expect, it } from "vitest";
import { uid } from "./uid";

const re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
describe("uid (открытие документов по http без randomUUID)", () => {
  it("без randomUUID (небезопасный контекст) даёт UUID через getRandomValues", () => {
    const c = { getRandomValues: (a: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(a) };
    const a = uid(c), b = uid(c);
    expect(a).toMatch(re); expect(a).not.toBe(b);
  });
  it("без crypto вовсе — тоже UUID", () => { expect(uid(undefined as never)).toMatch(re); expect(uid({})).toMatch(re); });
  it("с randomUUID использует его", () => { expect(uid({ randomUUID: () => "x" })).toBe("x"); });
});
