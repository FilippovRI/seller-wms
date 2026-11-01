import { useState } from "react";
import { api, useData } from "./api";
import { escapeHtml, printSheet } from "./print";
import { fmtDate, fmtDateTime } from "./fmt";

interface ReportRow {
  party: string;
  documentId: string;
  number: number;
  type: string;
  typeLabel: string;
  date: string;
  responsible: string | null;
  sku: string;
  name: string;
  incoming: number;
  outgoing: number;
}

const titles = {
  suppliers: {
    heading: "Ведомость по поставщикам",
    lead: "Поступления увеличивают количество, возвраты поставщику уменьшают. Заказ поставщику остаток не двигает и в ведомость не входит.",
    party: "Поставщик",
    incoming: "Приход",
    outgoing: "Возврат",
  },
  shipments: {
    heading: "Ведомость по отгрузкам",
    lead: "Реализации и отгрузки маркетплейса уменьшают остаток, возврат клиента возвращает количество.",
    party: "Клиент",
    incoming: "Возврат",
    outgoing: "Отгрузка",
  },
} as const;

export function StatementPage({ kind }: { kind: keyof typeof titles }) {
  const copy = titles[kind];
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const path = `/api/reports/${kind}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const { data, error } = useData<{ rows: ReportRow[] }>(path);
  const rows = data?.rows ?? [];
  const incoming = rows.reduce((sum, row) => sum + row.incoming, 0);
  const outgoing = rows.reduce((sum, row) => sum + row.outgoing, 0);

  function print() {
    const body = `<table><thead><tr><th>${copy.party}</th><th>Документ</th><th>Дата</th><th>Товар</th><th>${copy.incoming}</th><th>${copy.outgoing}</th><th>Ответственный</th></tr></thead><tbody>${
      rows.map((row) => `<tr><td>${escapeHtml(row.party)}</td><td>${escapeHtml(row.typeLabel)} № ${row.number}</td><td>${escapeHtml(fmtDateTime(row.date))}</td><td>${escapeHtml(`${row.sku} ${row.name}`)}</td><td>${row.incoming || ""}</td><td>${row.outgoing || ""}</td><td>${escapeHtml(row.responsible ?? "")}</td></tr>`).join("")
    }</tbody></table><p>Итого ${copy.incoming.toLowerCase()}: ${incoming}. ${copy.outgoing}: ${outgoing}.</p>`;
    const period = [from ? `с ${fmtDate(from)}` : "", to ? `по ${fmtDate(to)}` : ""].filter(Boolean).join(" ");
    printSheet(copy.heading, [period || "За весь период"], body);
  }

  return (
    <section>
      <h2>{copy.heading}</h2>
      <p className="lead">{copy.lead}</p>
      {error ? <div className="error">{error}</div> : null}
      <div className="row">
        <label>С<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
        <label>По<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
        <button className="ghost" type="button" onClick={print}>Печать</button>
      </div>
      <table>
        <thead>
          <tr><th>{copy.party}</th><th>Документ</th><th>Дата</th><th>Товар</th><th>{copy.incoming}</th><th>{copy.outgoing}</th><th>Ответственный</th></tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${row.documentId}-${index}`}>
              <td>{row.party}</td>
              <td>{row.typeLabel} № {row.number}</td>
              <td>{fmtDateTime(row.date)}</td>
              <td>{row.sku} · {row.name}</td>
              <td>{row.incoming || ""}</td>
              <td>{row.outgoing || ""}</td>
              <td>{row.responsible || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="total">Итого {copy.incoming.toLowerCase()}: {incoming}. {copy.outgoing}: {outgoing}.</p>
    </section>
  );
}
