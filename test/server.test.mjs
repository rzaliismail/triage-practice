import { test, after } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { classify } from "../mock-ai.mjs";
import { createTriageServer } from "../server-core.mjs";
import { startServer, post, send } from "../helpers/http.mjs";

const INVALID = { status: "invalid_input" };
const MANUAL = { status: "manual_review", topic: null, draft: null };
const unhandled = [];
process.on("unhandledRejection", (reason) => unhandled.push(reason));

// Default server: real simulator and the real 300 ms timeout.
const real = await startServer({ classify });
after(() => real.close());

// ---- AC1: invalid input -> 400 {"status":"invalid_input"} ----
const invalidBodies = {
  "missing body": undefined,
  "empty body": "",
  "broken JSON": "{bad",
  "JSON null": "null",
  "JSON array": "[]",
  "JSON string": '"hello"',
  "JSON number": "42",
  "missing text": "{}",
  "empty text": '{"text":""}',
  "whitespace-only text": '{"text":" \\n\\t "}',
  "numeric text": '{"text":5}',
  "array text": '{"text":["a"]}',
};
for (const [name, body] of Object.entries(invalidBodies)) {
  test(`AC1 invalid input: ${name}`, async () => {
    const res = await post(real.base, body);
    assert.equal(res.status, 400);
    assert.deepEqual(JSON.parse(res.text), INVALID);
    assert.equal(res.text, '{"status":"invalid_input"}');
    assert.equal(res.contentType, "application/json; charset=utf-8");
  });
}

// ---- AC2: valid output ----
const topics = [
  ["Где моя доставка?", "delivery"],
  ["Какая цена?", "pricing"],
  ["Привет", "other"],
  ["Доставка и цена", "pricing"], // simulator: pricing wins
  ["Сколько стоит?", "other"], // simulator quirk, not changed on purpose
  ["  Привет  ", "other"], // surrounding whitespace is trimmed, still valid
];
for (const [text, topic] of topics) {
  test(`AC2 ready: "${text}" -> ${topic}`, async () => {
    const res = await send(real.base, text);
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.text), {
      status: "ready",
      topic,
      draft: "Спасибо за обращение. Уточним детали заявки.",
    });
  });
}

// ---- AC3 + AC4: all five simulator failure markers ----
for (const marker of ["[timeout]", "[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test(`AC3 simulator marker ${marker} -> manual_review, server stays healthy`, async () => {
    const started = Date.now();
    const res = await send(real.base, `Где доставка? ${marker}`);
    const elapsed = Date.now() - started;
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.text), MANUAL);
    assert.ok(elapsed < 900, `took ${elapsed} ms, natural simulator delay is 1200 ms`);
    if (marker === "[timeout]") assert.ok(elapsed >= 250, `answered too early: ${elapsed} ms`);
    const after = await send(real.base, "Привет");
    assert.equal(JSON.parse(after.text).status, "ready");
  });
}

// ---- AC3: model output the simulator cannot produce ----
const ok = { topic: "delivery", draft: "Черновик" };
const badOutputs = {
  "JSON null": async () => "null",
  "string []": async () => "[]",
  'JSON string "str"': async () => '"str"',
  "JSON number": async () => "42",
  "not JSON": async () => "nope",
  "real array object": async () => [ok],
  "undefined": async () => undefined,
  "topic is a number": async () => JSON.stringify({ ...ok, topic: 5 }),
  "draft is a number": async () => JSON.stringify({ ...ok, draft: 5 }),
  "missing topic": async () => JSON.stringify({ draft: "x" }),
  "missing draft": async () => JSON.stringify({ topic: "delivery" }),
  "topic constructor": async () => JSON.stringify({ ...ok, topic: "constructor" }),
  "topic __proto__": async () => '{"topic":"__proto__","draft":"x"}',
  "topic toString": async () => JSON.stringify({ ...ok, topic: "toString" }),
  "topic Delivery": async () => JSON.stringify({ ...ok, topic: "Delivery" }),
  "topic ' delivery '": async () => JSON.stringify({ ...ok, topic: " delivery " }),
  "empty draft": async () => JSON.stringify({ ...ok, draft: "" }),
  "whitespace draft": async () => JSON.stringify({ ...ok, draft: " \n " }),
  "throws Error": async () => { throw new Error("provider down"); },
  "throws non-Error": async () => { throw "boom"; }, // eslint-disable-line no-throw-literal
  "throws synchronously": () => { throw new Error("sync"); },
};
for (const [name, fn] of Object.entries(badOutputs)) {
  test(`AC3 injected bad output: ${name}`, async () => {
    const s = await startServer({ classify: fn, timeoutMs: 20 });
    try {
      const res = await send(s.base, "Привет");
      assert.equal(res.status, 200);
      assert.deepEqual(JSON.parse(res.text), MANUAL);
    } finally {
      await s.close();
    }
  });
}

// ---- AC2: response is built from validated values only ----
test("AC2 draft is trimmed", async () => {
  const s = await startServer({ classify: async () => JSON.stringify({ ...ok, draft: "  Текст \n" }) });
  try {
    assert.deepEqual(JSON.parse((await send(s.base, "x")).text), { status: "ready", topic: "delivery", draft: "Текст" });
  } finally {
    await s.close();
  }
});

test("AC2 extra properties are dropped and status cannot be overridden", async () => {
  // Raw string: an object literal would turn __proto__ into a prototype and JSON.stringify would drop it.
  const evil = '{"topic":"delivery","draft":"Черновик","status":"manual_review","admin":true,"__proto__":{"status":"manual_review"}}';
  const s = await startServer({ classify: async () => evil });
  try {
    const res = await send(s.base, "x");
    assert.deepEqual(JSON.parse(res.text), { status: "ready", topic: "delivery", draft: "Черновик" });
    assert.equal(res.text, '{"status":"ready","topic":"delivery","draft":"Черновик"}');
  } finally {
    await s.close();
  }
});

// ---- AC4: timeout ----
test("AC4 hanging provider that ignores the signal is cut by the independent deadline", { timeout: 3000 }, async () => {
  let receivedSignal;
  const hang = (text, { signal }) => { receivedSignal = signal; return new Promise(() => {}); };
  const s = await startServer({ classify: hang, timeoutMs: 100 });
  try {
    const started = Date.now();
    const res = await send(s.base, "x");
    const elapsed = Date.now() - started;
    assert.deepEqual(JSON.parse(res.text), MANUAL);
    assert.ok(elapsed >= 90 && elapsed < 500, `elapsed ${elapsed} ms`);
    assert.ok(receivedSignal instanceof AbortSignal, "classify must get an AbortSignal");
  } finally {
    await s.close();
  }
});

test("AC4 late resolve and late reject after the deadline are harmless", async () => {
  const late = (text) =>
    new Promise((resolve, reject) =>
      setTimeout(() => (text === "resolve" ? resolve(JSON.stringify(ok)) : reject(new Error("late"))), 120));
  const s = await startServer({ classify: late, timeoutMs: 30 });
  try {
    for (const text of ["resolve", "reject"]) {
      assert.deepEqual(JSON.parse((await send(s.base, text)).text), MANUAL);
    }
    await sleep(200);
    assert.deepEqual(unhandled, []);
    assert.equal(JSON.parse((await send(s.base, "resolve")).text).status, "manual_review"); // still serving
  } finally {
    await s.close();
  }
});

test("AC4 deadline timer is cleared on success (a leaked 60 s timer would keep this process alive)", async () => {
  const s = await startServer({ classify: async () => JSON.stringify(ok), timeoutMs: 60_000 });
  try {
    assert.equal(JSON.parse((await send(s.base, "x")).text).status, "ready");
  } finally {
    await s.close();
  }
});

// ---- Logging: reason codes only, never the customer text ----
test("failure reasons are logged as codes without the request text", async () => {
  const logs = [];
  const s = await startServer({ classify, log: (entry) => logs.push(entry) });
  try {
    const secret = "СЕКРЕТНЫЙ-ТЕКСТ [bad-topic]";
    await send(s.base, secret);
    assert.deepEqual(logs, [{ reason: "bad_topic", inputLength: secret.length }]);
    assert.ok(!JSON.stringify(logs).includes("СЕКРЕТНЫЙ"));
  } finally {
    await s.close();
  }
});

// ---- HTTP contract: routes and genuine bugs ----
test("unsupported routes keep the original 404", async () => {
  for (const [method, path] of [["GET", "/nope"], ["GET", "/api/triage"], ["POST", "/"], ["GET", "/index.html"], ["GET", "/mock-ai.mjs"], ["GET", "/server.mjs"]]) {
    const res = await fetch(real.base + path, { method });
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.deepEqual(await res.json(), { status: "not_found" });
  }
});

test("allow-listed GET / and GET /client.mjs are served", async () => {
  const page = await fetch(`${real.base}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html lang="ru">/);
  const js = await fetch(`${real.base}/client.mjs`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /javascript/);
});

// The task requires these hooks to stay. Plain regex checks: no DOM parser without dependencies.
test("page keeps its hooks: lang=ru, form with #message and a submit button, #result with aria-live", async () => {
  const page = await (await fetch(`${real.base}/`)).text();
  assert.match(page, /<html lang="ru">/);
  const form = page.match(/<form[\s>][\s\S]*?<\/form>/)?.[0] ?? "";
  assert.match(form, /<textarea[^>]*\sid="message"/, "#message must be inside the form");
  assert.match(form, /<button[^>]*\stype="submit"/, "the submit button must be inside the form");
  const result = page.match(/<[a-z]+[^>]*\sid="result"[^>]*>/)?.[0] ?? "";
  assert.match(result, /\saria-live="polite"/, "#result must keep aria-live");
  assert.match(page, /from "\/client\.mjs"/, "the page must load the client module");
});

test("a genuine server bug still returns 500, not manual_review", async () => {
  const s = await startServer({ classify: async () => "nope", log: () => { throw new Error("logger bug"); } });
  try {
    const res = await send(s.base, "x");
    assert.equal(res.status, 500);
    assert.deepEqual(JSON.parse(res.text), { status: "server_error" });
  } finally {
    await s.close();
  }
});

test("wrong wiring fails at startup instead of answering manual_review on every request", () => {
  assert.throws(() => createTriageServer(), /classify must be a function/);
  assert.throws(() => createTriageServer({ classify: "mock" }), /classify must be a function/);
  for (const timeoutMs of [Number.NaN, -1, 0, 0.5, "300"]) {
    assert.throws(() => createTriageServer({ classify, timeoutMs }), /timeoutMs must be a positive integer/, `timeoutMs ${timeoutMs}`);
  }
});
