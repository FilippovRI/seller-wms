import { useEffect, useState } from "react";

// Prefix for API calls when the app is published under a base path (Vite base).
export const API_BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const body = init?.body == null && method !== "GET" && method !== "HEAD" ? "{}" : init?.body;
  const response = await fetch(path.startsWith("/") ? API_BASE + path : path, {
    ...init,
    body,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? "Ошибка запроса");
  return data as T;
}

export function useData<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(path !== null);

  async function reload() {
    if (!path) return;
    setLoading(true);
    try {
      setData(await api<T>(path));
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Ошибка");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!path) {
      setData(null);
      setError("");
      setLoading(false);
      return;
    }
    void reload();
  }, [path]);

  return { data, error, setError, loading, reload };
}
