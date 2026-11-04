import { FormEvent, useEffect, useState } from "react";

// API sits one level above the TSD app: BASE/tsd/ -> BASE/api
const API = import.meta.env.BASE_URL.replace(/tsd\/$/, "").replace(/\/$/, "");
import { enqueue, markDone, markError, pending, validateScan, type QueuedScan } from "../../src/domain/offline-queue";
import { uid } from "../../src/domain/uid";

interface TaskLine {
  id: string;
  sku: string;
  itemName: string;
  barcode: string;
  locationBarcode: string;
  qty: number;
  confirmedQty: number;
  requiresMarking: boolean;
  closed?: boolean;
}

interface Task {
  id: string;
  type: string;
  status: string;
  action: string;
  payload: { lines: TaskLine[] };
}

const QUEUE_KEY = "tsd-queue";
const TASK_KEY = "tsd-tasks";

function readQueue(): QueuedScan[] {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "[]") as QueuedScan[];
  } catch {
    return [];
  }
}

export function Terminal() {
  const [tasks, setTasks] = useState<Task[]>(() => {
    try { return JSON.parse(localStorage.getItem(TASK_KEY) ?? "[]") as Task[]; } catch { return []; }
  });
  const [taskId, setTaskId] = useState("");
  const [lineId, setLineId] = useState("");
  const [locationBarcode, setLocationBarcode] = useState("");
  const [itemBarcode, setItemBarcode] = useState("");
  const [qty, setQty] = useState(1);
  const [marking, setMarking] = useState("");
  const [queue, setQueue] = useState<QueuedScan[]>(readQueue);
  const [message, setMessage] = useState("");
  const [online, setOnline] = useState(navigator.onLine);
  const [auth, setAuth] = useState<"unknown" | "in" | "out">("unknown");
  const [login, setLogin] = useState("store");
  const [password, setPassword] = useState("");

  const task = tasks.find((item) => item.id === taskId);
  const line = task?.payload.lines.find((item) => item.id === lineId) ?? task?.payload.lines.find((item) => !item.closed && item.confirmedQty < item.qty);

  useEffect(() => {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  }, [queue]);

  useEffect(() => {
    void fetch(API + "/api/session").then((response) => setAuth(response.ok ? "in" : "out")).catch(() => setAuth("out"));
  }, []);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    window.__onHardwareScan = (code: string) => {
      if (!locationBarcode) setLocationBarcode(code);
      else setItemBarcode(code);
    };
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      delete window.__onHardwareScan;
    };
  }, [locationBarcode]);

  async function refresh() {
    const response = await fetch(API + "/api/tasks");
    if (!response.ok) throw new Error("Не удалось загрузить задания");
    const body = await response.json() as { tasks: Task[] };
    const open = body.tasks.filter((item) => item.status === "open");
    setTasks(open);
    localStorage.setItem(TASK_KEY, JSON.stringify(open));
  }

  async function flush(next = queue) {
    let current = next;
    for (const operation of pending(current)) {
      try {
        const response = await fetch(API + `/api/tasks/${operation.taskId}/confirm`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clientOperationId: operation.clientOperationId,
            lineId: operation.lineId,
            locationBarcode: operation.locationBarcode,
            itemBarcode: operation.itemBarcode,
            qty: operation.qty,
            markingCodes: operation.markingCodes ?? [],
          }),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) current = markError(current, operation.clientOperationId, body.error ?? "Ошибка склада");
        else current = markDone(current, operation.clientOperationId);
      } catch {
        setQueue(current);
        setMessage("Сеть пропала. Скан останется в очереди и уйдёт повторно с тем же ключом.");
        return;
      }
    }
    setQueue(current);
    if (pending(current).length === 0) setMessage("Очередь отправлена. Повторный ключ не создаёт второй документ.");
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!task || !line) {
      setMessage("Выберите открытую строку задания");
      return;
    }
    const markingCodes = marking.split(",").map((code) => code.trim()).filter(Boolean);
    const mode = task.action === "placement" ? "target" : task.action === "inventory" ? "count" : "source";
    const problem = validateScan(line, { locationBarcode, itemBarcode, qty, markingCodes }, mode);
    if (problem) {
      setMessage(problem);
      return;
    }
    const operation: QueuedScan = {
      clientOperationId: uid(),
      taskId: task.id,
      lineId: line.id,
      locationBarcode,
      itemBarcode,
      qty,
      markingCodes,
      state: "pending",
    };
    const next = enqueue(queue, operation);
    setQueue(next);
    setLocationBarcode("");
    setItemBarcode("");
    setMarking("");
    if (online) void flush(next);
    else setMessage("Нет сети. Скан записан в очередь.");
  }

  if (auth !== "in") {
    return (
      <main>
        <h1>ТСД</h1>
        <form className="card" onSubmit={(event) => {
          event.preventDefault();
          void fetch(API + "/api/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ login, password }),
          }).then(async (response) => {
            if (!response.ok) {
              const body = await response.json().catch(() => ({}));
              setMessage(body.error ?? "Не удалось войти");
              return;
            }
            setAuth("in");
            setMessage("");
          });
        }}>
          <label>Логин<input value={login} onChange={(event) => setLogin(event.target.value)} /></label>
          <label>Пароль<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
          <button>Войти</button>
          {message ? <p>{message}</p> : null}
        </form>
      </main>
    );
  }

  return (
    <main>
      <h1>ТСД</h1>
      <p>{online ? "На связи" : "Нет сети, сканы копятся на терминале"} · в очереди {pending(queue).length}</p>
      <button className="ghost" onClick={() => void refresh().catch((reason) => setMessage(reason.message))}>Загрузить задания</button>
      <button className="ghost" onClick={() => void flush()}>Синхронизировать очередь</button>
      <div className="card">
        {tasks.length === 0 ? <p>Открытых заданий нет. Загрузите их, пока есть сеть.</p> : null}
        {tasks.map((item) => (
          <button key={item.id} className="ghost" onClick={() => { setTaskId(item.id); setLineId(item.payload.lines[0]?.id ?? ""); }}>
            {item.type}: {item.payload.lines.map((row) => row.sku).join(", ")}
          </button>
        ))}
      </div>
      {line ? (
        <form className="card" onSubmit={submit}>
          <strong>{line.itemName}</strong>
          <p>Ждём ячейку {line.locationBarcode}, товар {line.barcode}, осталось {Math.max(line.qty - line.confirmedQty, 0)}</p>
          <input placeholder="Штрихкод ячейки" value={locationBarcode} onChange={(event) => setLocationBarcode(event.target.value)} />
          <input placeholder="Штрихкод товара" value={itemBarcode} onChange={(event) => setItemBarcode(event.target.value)} />
          <input type="number" min="0" value={qty} onChange={(event) => setQty(Number(event.target.value))} />
          {line.requiresMarking ? <input placeholder="Коды маркировки через запятую" value={marking} onChange={(event) => setMarking(event.target.value)} /> : null}
          <button>Подтвердить скан</button>
        </form>
      ) : null}
      <p className={message.includes("не совпал") || message.includes("Ошибка") ? "error" : "ok"}>{message}</p>
      <div className="queue">
        {queue.slice(-5).reverse().map((item) => (
          <div key={item.clientOperationId}>{item.state}: {item.itemBarcode} {item.error ?? ""}</div>
        ))}
      </div>
    </main>
  );
}

declare global {
  interface Window {
    __onHardwareScan?: (code: string) => void;
  }
}
