import { describe, expect, it } from "vitest";
import { evaluate, throttle } from "./monitor";

const H = 3600_000;
const now = Date.UTC(2026, 10, 4, 9);
describe("мониторинг", () => {
  it("всё свежо — тишина", () => {
    expect(evaluate({ now, startedAt: now - 100 * H, dbOk: true, lastOk: { daily: now - 5 * H, backup: now - 6 * H }, failed: [] })).toEqual([]);
  });
  it("нет успешной загрузки WB > 26 ч и нет копии — два предупреждения; дата дд.мм.гггг", () => {
    const a = evaluate({ now, startedAt: now - 100 * H, dbOk: true, lastOk: { daily: now - 27 * H }, failed: [] });
    expect(a.map((x) => x.key)).toEqual(["stale:daily", "stale:backup"]);
    expect(a[0]!.text).toMatch(/03\.11\.2026/);
  });
  it("сразу после запуска без истории не шумит", () => {
    expect(evaluate({ now, startedAt: now - H, dbOk: true, lastOk: {}, failed: [] })).toEqual([]);
  });
  it("сбой задания и БД; плановые попытки daily не дублируются", () => {
    const a = evaluate({ now, startedAt: now - H, dbOk: false, lastOk: {}, failed: [
      { id: "1", job: "fbs", trigger: "schedule", result: "WB 500", at: now - 1000 },
      { id: "2", job: "daily", trigger: "retry-1", result: "x", at: now - 900 },
      { id: "3", job: "daily", trigger: "manual", result: "нет токена", at: now - 800 },
    ] });
    expect(a.map((x) => x.key)).toEqual(["db", "fail:fbs", "fail:daily"]);
  });
  it("одинаковые предупреждения не чаще раза в 6 ч", () => {
    const al = [{ key: "a", text: "" }, { key: "b", text: "" }];
    expect(throttle(al, { a: now - H }, now).map((x) => x.key)).toEqual(["b"]);
    expect(throttle(al, { a: now - 7 * H }, now).length).toBe(2);
  });
});
