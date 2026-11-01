import { useState } from "react";

export function useFind() {
  const [query, setQuery] = useState("");
  return { query, setQuery };
}

export function matches(query: string, values: unknown[]) {
  const text = query.trim().toLowerCase();
  if (!text) return true;
  return values.some((value) => String(value ?? "").toLowerCase().includes(text));
}

export function SearchField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="field-search">Поиск
      <input value={value} onChange={(event) => onChange(event.target.value)} placeholder="товар, штрихкод, номер, название" />
    </label>
  );
}
