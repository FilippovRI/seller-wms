import { describe, expect, it } from "vitest";
import { ean13Digits, ean13Svg, qrSvg } from "./labels.js";

describe("этикетки", () => {
  it("считает контрольную цифру EAN-13 и рисует QR", () => {
    expect(ean13Digits("460111111111")).toBe("4601111111119");
    expect(ean13Digits("4601111111119")).toBe("4601111111119");
    expect(ean13Digits("4601111111111")).toBeNull();
    expect(ean13Svg("4601111111119")).toContain("<svg");
    expect(qrSvg("LOC-PRIEM")).toContain("<svg");
  });
});
