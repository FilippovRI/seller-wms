import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "./api";
import { journals } from "./documents";

interface SearchHit {
  items: Array<{ id: string; sku: string; name: string; barcode: string }>;
  documents: Array<{ id: string; type: string; number: number; status: string }>;
  locations: Array<{ id: string; code: string; barcode: string; warehouse_name: string }>;
}

const journalTitle = Object.fromEntries(journals) as Record<string, string>;

export function GlobalSearch() {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [hits, setHits] = useState<SearchHit | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    const query = text.trim();
    if (!query) {
      setHits(null);
      return;
    }
    const timer = window.setTimeout(() => {
      api<SearchHit>(`/api/search?q=${encodeURIComponent(query)}`).then(setHits).catch(() => setHits(null));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [text]);

  const empty = !hits || (hits.items.length === 0 && hits.documents.length === 0 && hits.locations.length === 0);

  function go(path: string) {
    setOpen(false);
    setText("");
    navigate(path);
  }

  return (
    <div className="global-search" data-tour="search">
      <input
        aria-label="Поиск"
        placeholder="Поиск: товар, штрихкод, документ"
        value={text}
        onChange={(event) => { setText(event.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
      />
      {open && text.trim() ? (
        <div className="search-pop">
          {empty ? <p className="lead">Ничего не найдено</p> : null}
          {hits?.items.map((item) => (
            <button key={item.id} type="button" onClick={() => go(`/items?sku=${encodeURIComponent(item.sku)}`)}>
              Товар {item.sku} · {item.name} · {item.barcode}
            </button>
          ))}
          {hits?.documents.map((doc) => (
            <button key={doc.id} type="button" onClick={() => go(`/documents?journal=${doc.type === "shipment" ? "sale" : doc.type}&doc=${doc.id}`)}>
              {journalTitle[doc.type] ?? doc.type} № {doc.number}
            </button>
          ))}
          {hits?.locations.map((location) => (
            <button key={location.id} type="button" onClick={() => go(`/warehouses?cell=${encodeURIComponent(location.code)}`)}>
              Ячейка {location.code} · {location.barcode} · {location.warehouse_name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
