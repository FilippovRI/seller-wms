import { useEffect, useState } from "react";
import type { SessionUser } from "./session";

export interface GuideStep {
  title: string;
  text: string;
  tour: string;
  section: string | null;
}

const mainSteps: GuideStep[] = [
  { title: "Главная", text: "Слева меню всегда открыто. Главная показывает свободный остаток, товар в пути и текущие дела.", tour: "home", section: null },
  { title: "Поиск", text: "В шапке ищется товар, штрихкод, артикул площадки, номер документа и ячейка. На страницах списков есть такой же поиск по колонкам.", tour: "search", section: null },
  { title: "Справочники", text: "Организации — свои юридические и физические лица. У каждой два токена Wildberries: без финансов и с финансами. Номенклатура хранит несколько штрихкодов. В сотрудниках склада задаётся меню и печатается QR-бейдж.", tour: "Справочники", section: "Справочники" },
  { title: "Документы", text: "Журналы в шапке. Документ печатается кнопкой «Печать». Ответственный ставится сам — это пользователь, который записывает документ.", tour: "Документы", section: "Документы" },
  { title: "Отчеты", text: "Остатки, ведомость по поставщикам и ведомость по отгрузкам. В ведомостях можно выбрать период и распечатать.", tour: "Отчеты", section: "Отчеты" },
];

const fulfillmentSteps: GuideStep[] = [
  { title: "Ваш склад", text: "Вы видите только свой фулфилмент: можно загрузить остаток и подтвердить приёмку.", tour: "home", section: null },
  { title: "Поиск", text: "Поиск в шапке находит товар по артикулу или штрихкоду и документ по номеру.", tour: "search", section: null },
];

export function stepsFor(user: SessionUser) {
  return user.role === "fulfillment" ? fulfillmentSteps : mainSteps;
}

export function Guide({
  steps,
  onSection,
  onClose,
}: {
  steps: GuideStep[];
  onSection: (title: string) => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [box, setBox] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const step = steps[index] ?? steps[0];

  useEffect(() => {
    if (!step) return;
    if (step.section) onSection(step.section);
    const place = () => {
      const node = document.querySelector(`[data-tour="${step.tour}"]`);
      if (!node) {
        setBox(null);
        return;
      }
      const rect = node.getBoundingClientRect();
      setBox({ top: rect.top - 4, left: rect.left - 4, width: rect.width + 8, height: rect.height + 8 });
    };
    const timer = window.setTimeout(place, 30);
    window.addEventListener("resize", place);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", place);
    };
  }, [step, onSection]);

  if (!step) return null;
  const cardTop = box ? Math.min(box.top + box.height + 12, window.innerHeight - 220) : 80;
  const cardLeft = box ? Math.min(Math.max(12, box.left), window.innerWidth - 380) : 24;

  return (
    <>
      {box ? <div className="guide-hole" style={{ top: box.top, left: box.left, width: box.width, height: box.height }} /> : <div className="guide-dim" />}
      <div className="guide-card" style={{ top: cardTop, left: cardLeft }} role="dialog" aria-label="Помощник">
        <p className="lead">Шаг {index + 1} из {steps.length}</p>
        <h2>{step.title}</h2>
        <p>{step.text}</p>
        <div className="row">
          {index > 0 ? <button className="ghost" type="button" onClick={() => setIndex(index - 1)}>Назад</button> : null}
          {index < steps.length - 1 ? <button type="button" onClick={() => setIndex(index + 1)}>Далее</button> : <button type="button" onClick={onClose}>Готово</button>}
          <button className="ghost" type="button" onClick={onClose}>Пропустить</button>
        </div>
      </div>
    </>
  );
}
