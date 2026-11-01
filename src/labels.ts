import qrcode from "qrcode-generator";

const LEFT_ODD = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const LEFT_EVEN = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const RIGHT = LEFT_ODD.map((code) => [...code].map((bit) => (bit === "0" ? "1" : "0")).join(""));
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

export function ean13Digits(value: string): string | null {
  const digits = value.replace(/\s/g, "");
  if (!/^\d{12,13}$/.test(digits)) return null;
  const body = digits.slice(0, 12);
  const sum = [...body].reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  const check = (10 - (sum % 10)) % 10;
  if (digits.length === 13 && Number(digits[12]) !== check) return null;
  return `${body}${check}`;
}

export function ean13Svg(value: string): string | null {
  const digits = ean13Digits(value);
  if (!digits) return null;
  const parity = PARITY[Number(digits[0])] ?? "LLLLLL";
  let bits = "101";
  for (let index = 1; index <= 6; index += 1) {
    const table = parity[index - 1] === "L" ? LEFT_ODD : LEFT_EVEN;
    bits += table[Number(digits[index])] ?? "";
  }
  bits += "01010";
  for (let index = 7; index <= 12; index += 1) bits += RIGHT[Number(digits[index])] ?? "";
  bits += "101";
  const narrow = 2;
  const height = 70;
  const quiet = 12;
  let x = quiet;
  const bars: string[] = [];
  for (const bit of bits) {
    if (bit === "1") bars.push(`<rect x="${x}" y="0" width="${narrow}" height="${height}" fill="#111"/>`);
    x += narrow;
  }
  const width = x + quiet;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${bars.join("")}</svg>`;
}

export function qrSvg(value: string): string {
  const code = qrcode(0, "M");
  code.addData(value);
  code.make();
  return code.createSvgTag({ cellSize: 4, margin: 0 });
}
