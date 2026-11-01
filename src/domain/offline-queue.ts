export interface QueuedScan {
  clientOperationId: string;
  taskId: string;
  lineId: string;
  locationBarcode: string;
  itemBarcode: string;
  qty: number;
  markingCodes?: string[];
  state: "pending" | "done" | "error";
  error?: string;
}

export function enqueue(queue: QueuedScan[], operation: QueuedScan): QueuedScan[] {
  if (queue.some((item) => item.clientOperationId === operation.clientOperationId)) return queue;
  return [...queue, { ...operation, state: "pending" }];
}

export function markDone(queue: QueuedScan[], clientOperationId: string): QueuedScan[] {
  return queue.map((item) =>
    item.clientOperationId === clientOperationId ? { ...item, state: "done", error: undefined } : item,
  );
}

export function markError(queue: QueuedScan[], clientOperationId: string, error: string): QueuedScan[] {
  return queue.map((item) => (item.clientOperationId === clientOperationId ? { ...item, state: "error", error } : item));
}

export function pending(queue: QueuedScan[]): QueuedScan[] {
  return queue.filter((item) => item.state === "pending");
}

export function validateScan(
  line: { locationBarcode: string; barcode: string; barcodes?: string[]; qty: number; confirmedQty: number; requiresMarking: boolean },
  scan: { locationBarcode: string; itemBarcode: string; qty: number; markingCodes?: string[] },
  mode: "source" | "target" | "count",
): string | null {
  if (scan.locationBarcode.trim() !== line.locationBarcode) return "Ячейка не совпала с заданием";
  const accepted = line.barcodes?.length ? line.barcodes : [line.barcode];
  if (!accepted.includes(scan.itemBarcode.trim())) return "Штрихкод товара не совпал с заданием";
  if (mode === "count") {
    if (!Number.isInteger(scan.qty) || scan.qty < 0) return "Фактическое количество должно быть целым и неотрицательным";
    if (line.confirmedQty > 0) return "Пересчёт по этой строке уже закрыт";
    return null;
  }
  if (!Number.isInteger(scan.qty) || scan.qty < 1) return "Количество должно быть целым и больше нуля";
  if (line.confirmedQty + scan.qty > line.qty) return "Количество больше задания";
  if (line.requiresMarking && mode === "source" && (scan.markingCodes?.length ?? 0) !== scan.qty) {
    return "Нужен код маркировки на каждую штуку";
  }
  return null;
}
