import { ean13Svg, qrSvg } from "../../src/labels.ts";

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] ?? char));
}

export function printHtml(body: string) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.position = "fixed";
  frame.style.width = "0";
  frame.style.height = "0";
  frame.style.border = "0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (!doc) return;
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>Печать</title></head><body>${body}</body></html>`);
  doc.close();
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 1000);
  };
}

export interface LabelCard {
  title: string;
  subtitle: string;
  code: string;
}

export type LabelFormat = "qr" | "ean13";

export function printLabels(labels: LabelCard[], format: LabelFormat = "qr"): string | null {
  const ready = labels.filter((label) => label.code);
  if (format === "ean13") {
    const bad = ready.filter((label) => !ean13Svg(label.code));
    if (bad.length) return `Для EAN-13 нужен штрихкод из 12 или 13 цифр с верной контрольной цифрой: ${bad.map((label) => label.code).join(", ")}`;
  }
  const cards = ready.map((label) => `
    <article class="label">
      <div class="title">${escapeHtml(label.title)}</div>
      <div class="sub">${escapeHtml(label.subtitle)}</div>
      ${format === "ean13" ? ean13Svg(label.code) : qrSvg(label.code)}
      <div class="code">${escapeHtml(label.code)}</div>
    </article>`).join("");
  printHtml(`<style>
    @page { margin: 8mm; }
    body { margin: 0; font-family: "Segoe UI", sans-serif; color: #111; }
    .sheet { display: flex; flex-wrap: wrap; gap: 6px; }
    .label { width: 58mm; min-height: 40mm; border: 1px dashed #888; padding: 2mm; text-align: center; page-break-inside: avoid; }
    .title { font-weight: 700; font-size: 13px; }
    .sub, .code { font-size: 11px; }
    svg { width: ${format === "ean13" ? "52mm" : "28mm"}; height: ${format === "ean13" ? "18mm" : "28mm"}; }
  </style><div class="sheet">${cards}</div>`);
  return null;
}

export function printSheet(title: string, meta: string[], tableHtml: string) {
  printHtml(`<style>
    @page { margin: 12mm; }
    body { font-family: "Segoe UI", sans-serif; color: #111; font-size: 12px; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { margin: 2px 0; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; }
    th, td { border: 1px solid #999; padding: 4px 6px; text-align: left; }
    .sign { margin-top: 28px; }
  </style>
  <h1>${escapeHtml(title)}</h1>
  ${meta.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}
  ${tableHtml}
  <p class="sign">Ответственный ______________________ &nbsp;&nbsp; Подпись ______________________</p>`);
}
