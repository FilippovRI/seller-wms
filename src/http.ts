export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

export function asObject(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Ожидался JSON-объект");
  return body as Record<string, unknown>;
}

export function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, `${label} обязателен`);
  return value.trim();
}

export function requiredInt(value: unknown, label: string, allowZero = false): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(number) || number < (allowZero ? 0 : 1)) {
    throw new HttpError(400, `${label}: ожидалось целое ${allowZero ? "неотрицательное" : "положительное"} количество`);
  }
  return number;
}

export function asJson<T>(value: unknown): T {
  if (typeof value === "string") return JSON.parse(value) as T;
  return value as T;
}
