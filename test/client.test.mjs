import { test } from "node:test";
import assert from "node:assert/strict";
import { initializeTriageForm } from "../client.mjs";

// Minimal fake DOM: only what client.mjs touches.
function setup(fetchImpl, options = {}) {
  const doc = { createElement: (tag) => ({ tag, textContent: "" }) };
  const result = { ownerDocument: doc, children: [], replaceChildren(...n) { this.children = n; } };
  const form = { addEventListener(type, fn) { this.submit = fn; } };
  const input = { value: "Где доставка?" };
  const button = { textContent: "Разобрать заявку" };
  initializeTriageForm({ form, input, result, button, fetchImpl, ...options });
  const submit = () => form.submit({ preventDefault() {} });
  const shown = () => result.children.map((c) => c.textContent).join("\n");
  return { input, button, result, submit, shown };
}

// A fetch whose responses the test settles by hand. Ignores the AbortSignal
// on purpose, so only the requestId guard can protect the UI.
function controlledFetch() {
  const calls = [];
  const fetchImpl = (url, init) =>
    new Promise((resolve, reject) => {
      calls.push({ init, ok: (status, body) => resolve({ status, json: async () => body }), fail: reject });
    });
  return { fetchImpl, calls };
}

const READY = (topic, draft) => ({ status: "ready", topic, draft });
const MANUAL = { status: "manual_review", topic: null, draft: null };
const tick = () => new Promise((r) => setImmediate(r));
const REVIEW_TEXT = "Требуется проверка. Не удалось определить тему и подготовить черновик";

test("starts in the idle state: empty result area and the normal button label", () => {
  const result = { ownerDocument: {}, children: [{ textContent: "СТАРЫЙ-РЕЗУЛЬТАТ" }], replaceChildren(...n) { this.children = n; } };
  const button = { textContent: "ДРУГАЯ-НАДПИСЬ" };
  initializeTriageForm({ form: { addEventListener() {} }, input: { value: "" }, result, button, fetchImpl: () => {} });
  assert.deepEqual(result.children, []);
  assert.equal(button.textContent, "Разобрать заявку");
});

test("success shows Russian label, raw code and the draft", async () => {
  const { fetchImpl, calls } = controlledFetch();
  const ui = setup(fetchImpl);
  const done = ui.submit();
  calls[0].ok(200, READY("delivery", "Ответ"));
  await done;
  assert.match(ui.shown(), /Доставка \(delivery\)/);
  assert.match(ui.shown(), /Ответ/);
});

test("draft is rendered as text, never parsed as HTML", async () => {
  const { fetchImpl, calls } = controlledFetch();
  const ui = setup(fetchImpl);
  const done = ui.submit();
  calls[0].ok(200, READY("other", "<img src=x onerror=alert(1)>"));
  await done;
  assert.ok(ui.result.children.some((c) => c.textContent === "<img src=x onerror=alert(1)>"));
  assert.ok(ui.result.children.every((c) => !("innerHTML" in c)));
});

test("new request clears the previous draft immediately and shows loading", async () => {
  const { fetchImpl, calls } = controlledFetch();
  const ui = setup(fetchImpl);
  let done = ui.submit();
  calls[0].ok(200, READY("pricing", "СТАРЫЙ-ЧЕРНОВИК"));
  await done;
  done = ui.submit();
  assert.ok(!ui.shown().includes("СТАРЫЙ-ЧЕРНОВИК"));
  assert.match(ui.shown(), /Обработка/);
  calls[1].ok(200, MANUAL);
  await done;
});

test("manual_review clears the previous draft and keeps the input", async () => {
  const { fetchImpl, calls } = controlledFetch();
  const ui = setup(fetchImpl);
  let done = ui.submit();
  calls[0].ok(200, READY("pricing", "СТАРЫЙ-ЧЕРНОВИК"));
  await done;
  done = ui.submit();
  calls[1].ok(200, MANUAL);
  await done;
  assert.ok(ui.shown().includes(REVIEW_TEXT));
  assert.match(ui.shown(), /ручной разбор/);
  assert.ok(!ui.shown().includes("СТАРЫЙ-ЧЕРНОВИК"));
  assert.equal(ui.input.value, "Где доставка?");
});

// Every one of these must end in the manual-review state with no old draft.
const failures = {
  "network error": (c) => c.fail(new TypeError("fetch failed")),
  "HTTP 500": (c) => c.ok(500, { status: "server_error" }),
  "HTTP 400": (c) => c.ok(400, { status: "invalid_input" }),
  "invalid JSON body": (c) => c.fail(new SyntaxError("bad json")),
  "unexpected status": (c) => c.ok(200, { status: "weird" }),
  "ready without draft": (c) => c.ok(200, { status: "ready", topic: "delivery" }),
  "ready with empty draft": (c) => c.ok(200, READY("delivery", "  ")),
  "ready with unknown topic": (c) => c.ok(200, READY("refund", "x")),
  "ready with inherited topic": (c) => c.ok(200, READY("constructor", "x")),
  "null body": (c) => c.ok(200, null),
  "array body": (c) => c.ok(200, []),
  "HTTP 500 with ready-looking body": (c) => c.ok(500, READY("delivery", "x")),
};
for (const [name, respond] of Object.entries(failures)) {
  test(`failure fails closed: ${name}`, async () => {
    const { fetchImpl, calls } = controlledFetch();
    const ui = setup(fetchImpl);
    let done = ui.submit();
    calls[0].ok(200, READY("pricing", "СТАРЫЙ-ЧЕРНОВИК"));
    await done;
    done = ui.submit();
    respond(calls[1]);
    await done;
    assert.ok(ui.shown().includes(REVIEW_TEXT));
    assert.ok(!ui.shown().includes("СТАРЫЙ-ЧЕРНОВИК"));
    assert.equal(ui.input.value, "Где доставка?");
    assert.equal(ui.button.textContent, "Разобрать заявку");
  });
}

test("client-side timeout aborts the request and shows manual review", async () => {
  const fetchImpl = (url, { signal }) =>
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const ui = setup(fetchImpl, { timeoutMs: 20 });
  await ui.submit();
  assert.ok(ui.shown().includes(REVIEW_TEXT));
});

test("empty input sends no request, shows a message and keeps the text", async () => {
  const { fetchImpl, calls } = controlledFetch();
  const ui = setup(fetchImpl);
  ui.input.value = "   ";
  await ui.submit();
  assert.equal(calls.length, 0);
  assert.match(ui.shown(), /Введите текст заявки/);
  assert.equal(ui.input.value, "   ");
});

test("request body carries the trimmed text", async () => {
  const { fetchImpl, calls } = controlledFetch();
  const ui = setup(fetchImpl);
  ui.input.value = "  Привет  ";
  const done = ui.submit();
  assert.deepEqual(JSON.parse(calls[0].init.body), { text: "Привет" });
  calls[0].ok(200, MANUAL);
  await done;
});

// ---- latest request wins ----
test("A: B resolves first, A resolves later -> B stays visible", async () => {
  const { fetchImpl, calls } = controlledFetch();
  const ui = setup(fetchImpl);
  const a = ui.submit();
  const b = ui.submit();
  calls[1].ok(200, READY("pricing", "ОТВЕТ-B"));
  await b;
  calls[0].ok(200, READY("delivery", "ОТВЕТ-A"));
  await a;
  await tick();
  assert.match(ui.shown(), /ОТВЕТ-B/);
  assert.ok(!ui.shown().includes("ОТВЕТ-A"));
  assert.equal(ui.button.textContent, "Разобрать заявку");
});

test("B: B succeeds, A fails later -> A's error does not overwrite B", async () => {
  const { fetchImpl, calls } = controlledFetch();
  const ui = setup(fetchImpl);
  const a = ui.submit();
  const b = ui.submit();
  calls[1].ok(200, READY("pricing", "ОТВЕТ-B"));
  await b;
  calls[0].fail(new Error("late network error"));
  await a;
  await tick();
  assert.match(ui.shown(), /ОТВЕТ-B/);
  assert.ok(!ui.shown().includes("Требуется проверка"));
});

test("stale response does not clear the loading state of the newer request", async () => {
  const { fetchImpl, calls } = controlledFetch();
  const ui = setup(fetchImpl);
  const a = ui.submit();
  const b = ui.submit();
  calls[0].ok(200, READY("delivery", "ОТВЕТ-A"));
  await a;
  await tick();
  assert.match(ui.shown(), /Обработка/);
  assert.notEqual(ui.button.textContent, "Разобрать заявку");
  calls[1].ok(200, MANUAL);
  await b;
});

test("starting a new request aborts the previous one", async () => {
  const { fetchImpl, calls } = controlledFetch();
  const ui = setup(fetchImpl);
  const a = ui.submit();
  const b = ui.submit();
  assert.equal(calls[0].init.signal.aborted, true);
  assert.equal(calls[1].init.signal.aborted, false);
  calls[0].fail(new Error("aborted"));
  calls[1].ok(200, MANUAL);
  await Promise.all([a, b]);
});

test("empty submit while a request is in flight cancels it and its late answer is ignored", async () => {
  const { fetchImpl, calls } = controlledFetch();
  const ui = setup(fetchImpl);
  const a = ui.submit();
  ui.input.value = "";
  await ui.submit();
  calls[0].ok(200, READY("delivery", "ОТВЕТ-A"));
  await a;
  await tick();
  assert.ok(!ui.shown().includes("ОТВЕТ-A"));
  assert.match(ui.shown(), /Введите текст заявки/);
});
