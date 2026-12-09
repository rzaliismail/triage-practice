export const TOPIC_LABELS = { delivery: "Доставка", pricing: "Стоимость", other: "Другое" };
export const CLIENT_TIMEOUT_MS = 5000;
const SUBMIT_LABEL = "Разобрать заявку";
const LOADING_LABEL = "Разбираем…";

// Server response -> UI state. Anything unexpected fails closed to manual_review.
export function toState(status, body) {
  const isObject = typeof body === "object" && body !== null && !Array.isArray(body);
  if (status === 200 && isObject && body.status === "ready") {
    const known = typeof body.topic === "string" && Object.hasOwn(TOPIC_LABELS, body.topic);
    if (known && typeof body.draft === "string" && body.draft.trim() !== "") {
      return { name: "ready", topic: body.topic, draft: body.draft };
    }
  }
  return { name: "manual_review" };
}

const MESSAGES = {
  loading: "Обработка заявки…",
  invalid: "Введите текст заявки.",
  manual_review: "Требуется проверка. Не удалось определить тему и подготовить черновик. Нужен ручной разбор заявки.",
};

// The single place that touches the DOM. Always replaces the whole result area.
function render(state, { result, button }) {
  const doc = result.ownerDocument;
  const paragraph = (text) => {
    const element = doc.createElement("p");
    element.textContent = text; // text only, never innerHTML
    return element;
  };
  const lines = [];
  if (state.name === "ready") {
    lines.push(paragraph(`Тема: ${TOPIC_LABELS[state.topic]} (${state.topic})`), paragraph(state.draft));
  } else if (state.name !== "idle") {
    lines.push(paragraph(MESSAGES[state.name]));
  }
  result.replaceChildren(...lines);
  button.textContent = state.name === "loading" ? LOADING_LABEL : SUBMIT_LABEL;
}

export function initializeTriageForm({ form, input, result, button, fetchImpl = fetch, timeoutMs = CLIENT_TIMEOUT_MS }) {
  let requestId = 0; // the latest submission owns the UI
  let controller = null;
  const show = (state) => render(state, { result, button });
  show({ name: "idle" }); // the page starts in a known state, drawn by the same render as every other state

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const id = ++requestId;
    controller?.abort();
    controller = null;

    const text = input.value.trim();
    if (text === "") return show({ name: "invalid" }); // input stays as typed

    const current = new AbortController();
    controller = current;
    const timer = setTimeout(() => current.abort(), timeoutMs);
    show({ name: "loading" });
    try {
      const reply = await fetchImpl("/api/triage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
        signal: current.signal,
      });
      const body = await reply.json();
      if (id === requestId) show(toState(reply.status, body));
    } catch {
      if (id === requestId) show({ name: "manual_review" });
    } finally {
      clearTimeout(timer);
    }
  });
}
