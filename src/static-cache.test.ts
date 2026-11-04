import { describe, expect, it } from "vitest";
import { cacheControlFor, isMissingAsset } from "./static-cache.js";

describe("кэш статики", () => {
  it("index.html не кэшируется, хешированные ассеты — immutable", () => {
    expect(cacheControlFor("/app/dist/web/index.html")).toContain("no-cache");
    expect(cacheControlFor("D:\\x\\dist\\web\\index.html")).toContain("no-store");
    expect(cacheControlFor("/app/dist/web/assets/index-CM9MfK7W.js")).toContain("immutable");
    expect(cacheControlFor("D:\\x\\dist\\web\\assets\\index-CgTrd9NV.css")).toContain("immutable");
  });
  it("отсутствующий ассет — 404, а не SPA", () => {
    expect(isMissingAsset("/assets/index-OLD123.js")).toBe(true);
    expect(isMissingAsset("/documents")).toBe(false);
  });
});
