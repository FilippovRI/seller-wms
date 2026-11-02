import { describe, expect, it } from "vitest";
import { normBase, stripBase } from "./base.js";
import { loginBlockedUntil, loginFailed, loginOk, resetLoginLimits } from "./login-limit.js";
describe("base path", () => {
  it("normalizes", () => { expect(normBase("wb2026")).toBe("/wb2026/"); expect(normBase("")).toBe("/"); expect(normBase("/wb2026/")).toBe("/wb2026/"); });
  it("strips", () => {
    expect(stripBase("/api/x", "/")).toBe("/api/x");
    expect(stripBase("/wb2026/api/x?a=1", "/wb2026/")).toBe("/api/x?a=1");
    expect(stripBase("/wb2026", "/wb2026/")).toBe("/");
    expect(stripBase("/wb2026?x", "/wb2026/")).toBe("/?x");
    expect(stripBase("/api/x", "/wb2026/")).toBeNull();
    expect(stripBase("/wb20267/x", "/wb2026/")).toBeNull();
  });
});
describe("login limit", () => {
  it("locks after 5 failures for 5 minutes", () => {
    resetLoginLimits(); const t = 1_000_000;
    for (let i = 0; i < 4; i++) loginFailed("1.1.1.1", "admin", t);
    expect(loginBlockedUntil("1.1.1.1", "admin", t)).toBe(0);
    loginFailed("1.1.1.1", "admin", t);
    expect(loginBlockedUntil("1.1.1.1", "Admin", t + 1000)).toBe(t + 300_000);
    expect(loginBlockedUntil("2.2.2.2", "admin", t)).toBe(0);
    expect(loginBlockedUntil("1.1.1.1", "admin", t + 300_001)).toBe(0);
    loginOk("1.1.1.1", "admin");
  });
});
