import { useState } from "react";
import { api, download } from "./api";
import { fmtDate } from "./fmt";
import { escapeHtml, printHtml } from "./print";

type Act = { number: string; date: string; company: { name: string; inn: string; kpp: string }; counterparty: string; warehouse: string;
  rows: { sku: string; name: string; expected: number; actual: number; diff: number; reason: string }[]; totals: { expected: number; actual: number; diff: number } };

export function actHtml(a: Act) {
  const e = (v: unknown) => escapeHtml(String(v ?? ""));
  const td = "border:1px solid #000;padding:3px 6px";
  return `<div style="font-family:Arial,sans-serif;font-size:12px">
<h2 style="text-align:center">Акт расхождений № ${e(a.number)} от ${e(fmtDate(a.date))}</h2>
<p>Организация: <b>${e(a.company.name)}</b>, ИНН ${e(a.company.inn)}${a.company.kpp ? ", КПП " + e(a.company.kpp) : ""}<br/>Контрагент: <b>${e(a.counterparty)}</b><br/>Склад: ${e(a.warehouse)}</p>
<p>Стороны составили настоящий акт о расхождении количества товара, принятого на хранение фулфилментом, с данными учёта.</p>
<table style="border-collapse:collapse;width:100%"><thead><tr>${["№", "Артикул", "Наименование", "Ожидалось, шт", "Фактически, шт", "Расхождение, шт", "Основание"].map((h) => `<th style="${td}">${h}</th>`).join("")}</tr></thead><tbody>
${a.rows.map((r, i) => `<tr><td style="${td}">${i + 1}</td><td style="${td}">${e(r.sku)}</td><td style="${td}">${e(r.name)}</td><td style="${td};text-align:right">${r.expected}</td><td style="${td};text-align:right">${r.actual}</td><td style="${td};text-align:right">${r.diff}</td><td style="${td}">${e(r.reason)}</td></tr>`).join("")}
<tr><td style="${td}"></td><td style="${td}"><b>Итого</b></td><td style="${td}"></td><td style="${td};text-align:right"><b>${a.totals.expected}</b></td><td style="${td};text-align:right"><b>${a.totals.actual}</b></td><td style="${td};text-align:right"><b>${a.totals.diff}</b></td><td style="${td}"></td></tr>
</tbody></table>
<table style="width:100%;margin-top:40px"><tr><td style="width:50%;vertical-align:top">От ${e(a.company.name)}<br/><br/>_______________ / _______________ /<br/><small>подпись / расшифровка</small><br/><br/>М.П.</td>
<td style="vertical-align:top">От ${e(a.counterparty)}<br/><br/>_______________ / _______________ /<br/><small>подпись / расшифровка</small><br/><br/>М.П.</td></tr></table>
<p style="margin-top:20px">Дата подписания: «____» ____________ 20___ г.</p></div>`;
}

export function FfActButtons() {
  const [msg, setMsg] = useState("");
  const print = () => api<Act>("/api/ff-act").then((a) => { if (!a.rows.length) { setMsg("Нет расхождений для акта"); return; } setMsg(`Строк в акте: ${a.rows.length}, расхождение ${a.totals.diff} шт`); printHtml(actHtml(a)); }).catch((e) => setMsg(e.message));
  const xls = () => download("/api/ff-act/xlsx", "Акт расхождений ФФ.xlsx").catch((e) => setMsg(e.message));
  return <p><b>Акт расхождений с ФФ:</b>{" "}<button onClick={print}>Печать / PDF</button>{" "}<button onClick={xls}>Скачать Excel</button>{" "}<small style={{ color: "#888" }}>Из открытых и отправленных претензий (если их нет — из текущих недостач). Только количества. {msg}</small></p>;
}
