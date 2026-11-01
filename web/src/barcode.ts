const PATTERNS = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
  "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
  "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
  "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
  "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
  "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
  "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
  "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];

function encode(value: string): number[] {
  const text = [...value].map((char) => {
    const code = char.charCodeAt(0);
    if (code < 32 || code > 126) return " ";
    return char;
  }).join("");
  const start = 104;
  const values = [...text].map((char) => char.charCodeAt(0) - 32);
  const sum = values.reduce((total, item, index) => total + item * (index + 1), start);
  return [start, ...values, sum % 103, 106];
}

export function code128Svg(value: string, height = 56): string {
  if (PATTERNS.length !== 107) throw new Error("Таблица Code 128 повреждена");
  let x = 12;
  const bars: string[] = [];
  for (const code of encode(value)) {
    const pattern = PATTERNS[code];
    if (!pattern) continue;
    let ink = true;
    for (const width of pattern) {
      const size = Number(width) * 2;
      if (ink) bars.push(`<rect x="${x}" y="0" width="${size}" height="${height}" fill="#111"/>`);
      x += size;
      ink = !ink;
    }
  }
  const width = x + 12;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${bars.join("")}</svg>`;
}
