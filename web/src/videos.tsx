import { API_BASE, useData } from "./api";

type Video = { n: number; file: string; title: string; size: number; available: boolean };

export function VideosPage() {
  const { data, error, loading } = useData<{ videos: Video[] }>("/api/admin/videos");
  return (
    <section>
      <h1>Видеоинструкции</h1>
      <p className="lead">Короткие ролики по разделам кабинета. Раздел виден только администратору.</p>
      {error && <p className="error">{error}</p>}
      {loading && !data && <p>Загрузка…</p>}
      <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 420px), 1fr))" }}>
        {data?.videos.map((v) => (
          <figure key={v.file} id={v.file.replace(/\.mp4$/, "")} style={{ margin: 0 }}>
            <figcaption style={{ fontWeight: 600, marginBottom: 6 }}>{v.n}. {v.title}</figcaption>
            {v.available
              ? <video controls preload="metadata" playsInline src={`${API_BASE}/api/admin/videos/${v.file}`} style={{ width: "100%", maxHeight: "70vh", background: "#000", borderRadius: 6 }} />
              : <p className="muted">Файл {v.file} не загружен</p>}
          </figure>
        ))}
      </div>
    </section>
  );
}
