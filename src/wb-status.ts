// Справочники WB для отображения: статусы поставок FBO (statusID из supplies-api) и очистка пустых названий складов.
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => Number(v) || 0;

export const WB_SUPPLY_STATUS: Record<string, string> = {
  "1": "Не запланировано",
  "2": "Запланировано",
  "3": "Отгрузка разрешена",
  "4": "Идёт приёмка",
  "5": "Принято",
  "6": "Отгружено на воротах",
};
/** Статусы поставки, при которых товар ещё едет на склад WB (так же считает план закупок). */
export const WB_SUPPLY_IN_TRANSIT = new Set(["2", "3", "4"]);

export function wbSupplyStatusName(v: unknown): string {
  const s = str(v).trim();
  return WB_SUPPLY_STATUS[s] ?? s;
}

/** Название склада из внешнего API: false / null / "false" — склад не указан, показываем пусто. */
export function cleanWarehouseName(v: unknown): string {
  if (v === false || v === true || v === null || v === undefined) return "";
  const s = String(v).trim();
  return /^(false|true|null|undefined)$/i.test(s) ? "" : s;
}

export interface HomeWbStock { fbo: number; fboAt: string | null; transit: number; transitSupplies: number; suppliesAt: string | null }
type Supply = { status?: unknown; goods?: { quantity?: unknown; accepted?: unknown }[] };

/** Плитки главной: ФБО = остаток на складах WB (как в «Остатках по местам»), В пути = поставки WB в пути (как в плане закупок / поставках WB). */
export function homeWbStock(snap: { at?: string; rows?: { quantity?: unknown }[] } | null, sup: { at?: string; rows?: Supply[] } | null): HomeWbStock {
  const fbo = (snap?.rows ?? []).reduce((a, r) => a + num(r.quantity), 0);
  let transit = 0, transitSupplies = 0;
  for (const s of sup?.rows ?? []) {
    if (!WB_SUPPLY_IN_TRANSIT.has(str(s.status))) continue;
    const q = (s.goods ?? []).reduce((a, g) => a + Math.max(0, num(g.quantity) - num(g.accepted)), 0);
    if (q > 0) { transit += q; transitSupplies++; }
  }
  return { fbo, fboAt: snap?.at ?? null, transit, transitSupplies, suppliesAt: sup?.at ?? null };
}
