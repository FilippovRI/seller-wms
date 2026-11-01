export type WarehouseType = "own" | "fulfillment" | "marketplace_fbo" | "transit";

export class StockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StockError";
  }
}

export interface WarehouseRef {
  id: string;
  type: WarehouseType;
}

export interface Balance {
  warehouseId: string;
  locationId: string | null;
  itemId: string;
  refDocumentId: string | null;
  onHand: number;
  reserved: number;
  defect: number;
}

export interface MarkingCode {
  code: string;
  itemId: string;
  status: "in_stock" | "shipped";
}

export interface StockState {
  warehouses: WarehouseRef[];
  balances: Balance[];
  markingCodes: MarkingCode[];
}

export interface LedgerLine {
  warehouseId: string;
  locationId: string | null;
  itemId: string;
  refDocumentId: string | null;
  onHandDelta: number;
  reservedDelta: number;
  defectDelta: number;
}

export interface MarkingChange {
  code: string;
  itemId: string;
  status: "in_stock" | "shipped";
}

export interface QtyLine {
  itemId: string;
  qty: number;
}

export type Command =
  | {
      type: "receipt";
      warehouseId: string;
      locationId: string;
      lines: { itemId: string; qty: number; defectQty?: number; markingCodes?: string[] }[];
    }
  | {
      type: "placement";
      warehouseId: string;
      lines: { itemId: string; fromLocationId: string; toLocationId: string; qty: number }[];
    }
  | {
      type: "transfer_ship";
      documentId: string;
      fromWarehouseId: string;
      transitWarehouseId: string;
      toWarehouseId: string;
      consumeReservation: boolean;
      lines: { itemId: string; locationId: string; qty: number; markingCodes?: string[] }[];
    }
  | {
      type: "transfer_receive";
      documentId: string;
      transitWarehouseId: string;
      toWarehouseId: string;
      lines: QtyLine[];
    }
  | {
      type: "reservation";
      warehouseId: string;
      lines: { itemId: string; locationId: string; qty: number }[];
    }
  | {
      type: "reservation_release";
      warehouseId: string;
      lines: { itemId: string; locationId: string; qty: number }[];
    }
  | {
      type: "shipment";
      warehouseId: string;
      consumeReservation: boolean;
      lines: { itemId: string; locationId: string; qty: number; markingCodes?: string[] }[];
    }
  | {
      type: "warehouse_move";
      lines: {
        itemId: string;
        fromWarehouseId: string;
        fromLocationId: string;
        toWarehouseId: string;
        toLocationId: string;
        qty: number;
      }[];
    }
  | {
      type: "inventory";
      warehouseId: string;
      lines: { itemId: string; locationId: string; countedOnHand: number }[];
    }
  | {
      type: "fulfillment_sync";
      warehouseId: string;
      lines: { itemId: string; onHand: number }[];
    };

export interface PostOutcome {
  state: StockState;
  lines: LedgerLine[];
  markingChanges: MarkingChange[];
}

export function availableOf(balance: Pick<Balance, "onHand" | "reserved" | "defect">): number {
  return balance.onHand - balance.reserved - balance.defect;
}

export function fbsAvailable(state: StockState, itemId: string): number {
  let sum = 0;
  for (const balance of state.balances) {
    const warehouse = state.warehouses.find((item) => item.id === balance.warehouseId);
    if (warehouse?.type !== "own" || balance.itemId !== itemId) continue;
    sum += availableOf(balance);
  }
  return sum;
}

export function allocateOwn(
  state: StockState,
  warehouseId: string,
  itemId: string,
  qty: number,
): { locationId: string; qty: number }[] {
  assertInt(qty, "Количество");
  requireWarehouse(state.warehouses, warehouseId, ["own"]);
  const rows = state.balances
    .filter((balance) => balance.warehouseId === warehouseId && balance.itemId === itemId && balance.locationId)
    .map((balance) => ({ locationId: balance.locationId as string, available: availableOf(balance) }))
    .filter((row) => row.available > 0)
    .sort((left, right) => right.available - left.available || left.locationId.localeCompare(right.locationId));
  const allocated: { locationId: string; qty: number }[] = [];
  let left = qty;
  for (const row of rows) {
    if (left === 0) break;
    const take = Math.min(row.available, left);
    allocated.push({ locationId: row.locationId, qty: take });
    left -= take;
  }
  if (left > 0) throw new StockError("Недостаточно доступного остатка на своём складе");
  return allocated;
}

function balanceKey(balance: Pick<Balance, "warehouseId" | "locationId" | "itemId" | "refDocumentId">): string {
  return [balance.warehouseId, balance.locationId ?? "", balance.itemId, balance.refDocumentId ?? ""].join("|");
}

function assertInt(value: number, label: string, allowZero = false): void {
  if (!Number.isInteger(value) || value < (allowZero ? 0 : 1)) {
    throw new StockError(`${label}: ожидалось целое ${allowZero ? "неотрицательное" : "положительное"} количество`);
  }
}

function requireWarehouse(warehouses: WarehouseRef[], id: string, types: WarehouseType[]): WarehouseRef {
  const warehouse = warehouses.find((item) => item.id === id);
  if (!warehouse) throw new StockError("Склад не найден");
  if (!types.includes(warehouse.type)) throw new StockError("Неподходящий тип склада");
  return warehouse;
}

export function post(state: StockState, command: Command): PostOutcome {
  const map = new Map<string, Balance>();
  for (const balance of state.balances) {
    map.set(balanceKey(balance), { ...balance });
  }
  const marking = state.markingCodes.map((code) => ({ ...code }));
  const ledger: LedgerLine[] = [];
  const markingChanges: MarkingChange[] = [];

  const touch = (line: LedgerLine) => {
    const current = map.get(balanceKey(line)) ?? {
      warehouseId: line.warehouseId,
      locationId: line.locationId,
      itemId: line.itemId,
      refDocumentId: line.refDocumentId,
      onHand: 0,
      reserved: 0,
      defect: 0,
    };
    const next: Balance = {
      ...current,
      onHand: current.onHand + line.onHandDelta,
      reserved: current.reserved + line.reservedDelta,
      defect: current.defect + line.defectDelta,
    };
    if (next.onHand < 0) throw new StockError("Недостаточно товара в ячейке");
    if (next.reserved < 0) throw new StockError("Недостаточно резерва");
    if (next.defect < 0) throw new StockError("Недостаточно брака");
    if (next.onHand < next.reserved + next.defect) throw new StockError("Недостаточно доступного остатка");
    ledger.push(line);
    if (next.onHand === 0 && next.reserved === 0 && next.defect === 0) map.delete(balanceKey(line));
    else map.set(balanceKey(line), next);
  };

  const addCodes = (itemId: string, codes: string[]) => {
    const seen = new Set<string>();
    for (const raw of codes) {
      const code = raw.trim();
      if (!code) throw new StockError("Пустой код маркировки");
      if (seen.has(code) || marking.some((item) => item.code === code)) {
        throw new StockError("Код маркировки уже есть");
      }
      seen.add(code);
      marking.push({ code, itemId, status: "in_stock" });
      markingChanges.push({ code, itemId, status: "in_stock" });
    }
  };

  const shipCodes = (itemId: string, codes: string[]) => {
    const seen = new Set<string>();
    for (const raw of codes) {
      const code = raw.trim();
      if (!code) throw new StockError("Пустой код маркировки");
      if (seen.has(code)) throw new StockError("Повторный код маркировки");
      seen.add(code);
      const found = marking.find((item) => item.code === code);
      if (!found || found.status !== "in_stock" || found.itemId !== itemId) {
        throw new StockError("Код маркировки не найден на складе");
      }
      found.status = "shipped";
      markingChanges.push({ code, itemId, status: "shipped" });
    }
  };

  switch (command.type) {
    case "receipt": {
      requireWarehouse(state.warehouses, command.warehouseId, ["own"]);
      for (const line of command.lines) {
        const defectQty = line.defectQty ?? 0;
        assertInt(line.qty, "Количество", true);
        assertInt(defectQty, "Брак", true);
        const units = line.qty + defectQty;
        if (units < 1) throw new StockError("Пустая строка прихода");
        if (line.markingCodes && line.markingCodes.length !== units) {
          throw new StockError("Число кодов маркировки не равно количеству");
        }
        touch({
          warehouseId: command.warehouseId,
          locationId: command.locationId,
          itemId: line.itemId,
          refDocumentId: null,
          onHandDelta: units,
          reservedDelta: 0,
          defectDelta: defectQty,
        });
        if (line.markingCodes) addCodes(line.itemId, line.markingCodes);
      }
      break;
    }
    case "placement": {
      requireWarehouse(state.warehouses, command.warehouseId, ["own"]);
      for (const line of command.lines) {
        assertInt(line.qty, "Количество");
        if (line.fromLocationId === line.toLocationId) throw new StockError("Ячейки размещения совпадают");
        touch({
          warehouseId: command.warehouseId,
          locationId: line.fromLocationId,
          itemId: line.itemId,
          refDocumentId: null,
          onHandDelta: -line.qty,
          reservedDelta: 0,
          defectDelta: 0,
        });
        touch({
          warehouseId: command.warehouseId,
          locationId: line.toLocationId,
          itemId: line.itemId,
          refDocumentId: null,
          onHandDelta: line.qty,
          reservedDelta: 0,
          defectDelta: 0,
        });
      }
      break;
    }
    case "transfer_ship": {
      requireWarehouse(state.warehouses, command.fromWarehouseId, ["own"]);
      requireWarehouse(state.warehouses, command.transitWarehouseId, ["transit"]);
      requireWarehouse(state.warehouses, command.toWarehouseId, ["fulfillment", "marketplace_fbo"]);
      for (const line of command.lines) {
        assertInt(line.qty, "Количество");
        if (line.markingCodes && line.markingCodes.length !== line.qty) {
          throw new StockError("Число кодов маркировки не равно количеству");
        }
        if (line.markingCodes) shipCodes(line.itemId, line.markingCodes);
        touch({
          warehouseId: command.fromWarehouseId,
          locationId: line.locationId,
          itemId: line.itemId,
          refDocumentId: null,
          onHandDelta: -line.qty,
          reservedDelta: command.consumeReservation ? -line.qty : 0,
          defectDelta: 0,
        });
        touch({
          warehouseId: command.transitWarehouseId,
          locationId: null,
          itemId: line.itemId,
          refDocumentId: command.documentId,
          onHandDelta: line.qty,
          reservedDelta: 0,
          defectDelta: 0,
        });
      }
      break;
    }
    case "transfer_receive": {
      requireWarehouse(state.warehouses, command.transitWarehouseId, ["transit"]);
      requireWarehouse(state.warehouses, command.toWarehouseId, ["fulfillment", "marketplace_fbo"]);
      for (const line of command.lines) {
        assertInt(line.qty, "Количество");
        touch({
          warehouseId: command.transitWarehouseId,
          locationId: null,
          itemId: line.itemId,
          refDocumentId: command.documentId,
          onHandDelta: -line.qty,
          reservedDelta: 0,
          defectDelta: 0,
        });
        touch({
          warehouseId: command.toWarehouseId,
          locationId: null,
          itemId: line.itemId,
          refDocumentId: null,
          onHandDelta: line.qty,
          reservedDelta: 0,
          defectDelta: 0,
        });
      }
      break;
    }
    case "reservation":
    case "reservation_release": {
      requireWarehouse(state.warehouses, command.warehouseId, ["own"]);
      const sign = command.type === "reservation" ? 1 : -1;
      for (const line of command.lines) {
        assertInt(line.qty, "Количество");
        touch({
          warehouseId: command.warehouseId,
          locationId: line.locationId,
          itemId: line.itemId,
          refDocumentId: null,
          onHandDelta: 0,
          reservedDelta: sign * line.qty,
          defectDelta: 0,
        });
      }
      break;
    }
    case "shipment": {
      requireWarehouse(state.warehouses, command.warehouseId, ["own"]);
      for (const line of command.lines) {
        assertInt(line.qty, "Количество");
        if (line.markingCodes && line.markingCodes.length !== line.qty) {
          throw new StockError("Число кодов маркировки не равно количеству");
        }
        if (line.markingCodes) shipCodes(line.itemId, line.markingCodes);
        touch({
          warehouseId: command.warehouseId,
          locationId: line.locationId,
          itemId: line.itemId,
          refDocumentId: null,
          onHandDelta: -line.qty,
          reservedDelta: command.consumeReservation ? -line.qty : 0,
          defectDelta: 0,
        });
      }
      break;
    }
    case "warehouse_move": {
      for (const line of command.lines) {
        assertInt(line.qty, "Количество");
        requireWarehouse(state.warehouses, line.fromWarehouseId, ["own"]);
        requireWarehouse(state.warehouses, line.toWarehouseId, ["own"]);
        if (line.fromWarehouseId === line.toWarehouseId) throw new StockError("Склады отправления и назначения совпадают");
        if (line.fromLocationId === line.toLocationId) throw new StockError("Ячейки перемещения совпадают");
        touch({
          warehouseId: line.fromWarehouseId,
          locationId: line.fromLocationId,
          itemId: line.itemId,
          refDocumentId: null,
          onHandDelta: -line.qty,
          reservedDelta: 0,
          defectDelta: 0,
        });
        touch({
          warehouseId: line.toWarehouseId,
          locationId: line.toLocationId,
          itemId: line.itemId,
          refDocumentId: null,
          onHandDelta: line.qty,
          reservedDelta: 0,
          defectDelta: 0,
        });
      }
      break;
    }
    case "inventory": {
      requireWarehouse(state.warehouses, command.warehouseId, ["own"]);
      for (const line of command.lines) {
        assertInt(line.countedOnHand, "Факт", true);
        const current = map.get(
          balanceKey({
            warehouseId: command.warehouseId,
            locationId: line.locationId,
            itemId: line.itemId,
            refDocumentId: null,
          }),
        );
        const delta = line.countedOnHand - (current?.onHand ?? 0);
        if (delta === 0) continue;
        touch({
          warehouseId: command.warehouseId,
          locationId: line.locationId,
          itemId: line.itemId,
          refDocumentId: null,
          onHandDelta: delta,
          reservedDelta: 0,
          defectDelta: 0,
        });
      }
      break;
    }
    case "fulfillment_sync": {
      requireWarehouse(state.warehouses, command.warehouseId, ["fulfillment"]);
      for (const line of command.lines) {
        assertInt(line.onHand, "Остаток фулфилмента", true);
        const current = map.get(
          balanceKey({
            warehouseId: command.warehouseId,
            locationId: null,
            itemId: line.itemId,
            refDocumentId: null,
          }),
        );
        const delta = line.onHand - (current?.onHand ?? 0);
        if (delta === 0) continue;
        touch({
          warehouseId: command.warehouseId,
          locationId: null,
          itemId: line.itemId,
          refDocumentId: null,
          onHandDelta: delta,
          reservedDelta: 0,
          defectDelta: 0,
        });
      }
      break;
    }
    default: {
      const unreachable: never = command;
      throw new StockError(`Неизвестная команда ${JSON.stringify(unreachable)}`);
    }
  }

  return {
    state: { warehouses: state.warehouses, balances: [...map.values()], markingCodes: marking },
    lines: ledger,
    markingChanges,
  };
}
