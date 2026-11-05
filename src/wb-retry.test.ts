import { describe, expect, it } from "vitest";
import { jobs } from "./history";
import { dailyExtras, runWithRetry, waitJob } from "./wb-daily";

describe("повтор ежедневной загрузки WB", () => {
  it("повторяет с паузами 15/30/60 мин и сообщает о финальном сбое", async () => {
    const triggers: string[] = []; const slept: number[] = []; let final = "";
    const r = await runWithRetry(async (t) => { triggers.push(t); throw new Error("WB 503"); }, { sleep: async (ms) => { slept.push(ms / 60_000); }, onFinalFail: (e) => { final = e; } });
    expect(r).toEqual({ ok: false, attempts: 4, error: "WB 503" });
    expect(triggers).toEqual(["schedule", "retry-1", "retry-2", "retry-3"]);
    expect(slept).toEqual([15, 30, 60]);
    expect(final).toBe("WB 503");
  });
  it("останавливается после первой удачной попытки", async () => {
    let n = 0; let final = false;
    const r = await runWithRetry(async () => { if (++n < 2) throw new Error("x"); }, { sleep: async () => {}, onFinalFail: () => { final = true; } });
    expect(r.ok).toBe(true); expect(r.attempts).toBe(2); expect(final).toBe(false);
  });
  it("waitJob ждёт окончания задания и отдаёт ошибку", async () => {
    jobs.tst = { running: true, progress: "", error: "", at: "" };
    const p = waitJob("tst", 1, async () => { jobs.tst = { running: false, progress: "", error: "нет токена", at: "" }; });
    expect(await p).toBe("нет токена");
    expect(await waitJob("nope")).toBe("");
  });
  it("ежедневная загрузка обновляет и поставки WB; сбой поставок валит попытку (будет повтор)", async () => {
    const steps: string[] = [];
    const msg = await dailyExtras(async () => { steps.push("stocks"); }, async () => { steps.push("supplies"); }, () => {});
    expect(steps).toEqual(["stocks", "supplies"]);
    expect(msg).toBe(", остатки обновлены, поставки обновлены");
    await expect(dailyExtras(async () => { throw new Error("x"); }, async () => { throw new Error("WB 502"); }, () => {})).rejects.toThrow("поставки WB: WB 502");
    expect(await dailyExtras(async () => { throw new Error("429"); }, async () => {}, () => {})).toBe(", остатки: 429, поставки обновлены");
  });
});
