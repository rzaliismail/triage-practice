import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

export const ALLOWED_TOPICS = new Set(["delivery", "pricing", "other"]);
export const TIMEOUT_MS = 300;

const html = await readFile(new URL("./index.html", import.meta.url));
const clientJs = await readFile(new URL("./client.mjs", import.meta.url));

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

// Stage 2-3: request body -> trimmed text, or null when the input is invalid.
export function parseInput(rawBody) {
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!isPlainObject(body) || typeof body.text !== "string") return null;
  const text = body.text.trim();
  return text === "" ? null : text;
}

// Stage 5-6: untrusted model output -> validated values, or a reason code.
export function validateModelOutput(raw) {
  if (typeof raw !== "string") return { reason: "bad_shape" };
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { reason: "bad_json" };
  }
  if (!isPlainObject(data) || typeof data.topic !== "string" || typeof data.draft !== "string") {
    return { reason: "bad_shape" };
  }
  if (!ALLOWED_TOPICS.has(data.topic)) return { reason: "bad_topic" };
  const draft = data.draft.trim();
  if (draft === "") return { reason: "empty_draft" };
  return { topic: data.topic, draft };
}

class ModelFailure extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

// Stage 4: call the model, waiting at most timeoutMs. Throws ModelFailure on
// timeout or provider error. No retry: the budget is tiny.
async function callModel(classify, text, timeoutMs) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ModelFailure("timeout")), timeoutMs);
  });
  // The signal asks the provider to stop; the race bounds us even if it ignores the signal.
  // Promise.race attaches handlers to both promises, so a late rejection is never unhandled.
  const call = (async () => classify(text, { signal: AbortSignal.timeout(timeoutMs) }))().catch((error) => {
    throw new ModelFailure(error?.name === "AbortError" || error?.name === "TimeoutError" ? "timeout" : "provider_error");
  });
  try {
    return await Promise.race([call, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

const defaultLog = (entry) => console.warn(JSON.stringify({ event: "triage_manual_review", ...entry }));

export function createTriageServer({ classify, timeoutMs = TIMEOUT_MS, log = defaultLog } = {}) {
  // Wrong wiring is a programming error. Without these checks it would look like a
  // model failure: every request would quietly answer manual_review.
  if (typeof classify !== "function") throw new TypeError("classify must be a function");
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new RangeError("timeoutMs must be a positive integer");

  async function handleTriage(request, response) {
    const text = parseInput(await readBody(request));
    if (text === null) return json(response, 400, { status: "invalid_input" });

    let outcome;
    try {
      outcome = validateModelOutput(await callModel(classify, text, timeoutMs));
    } catch (error) {
      if (!(error instanceof ModelFailure)) throw error; // a real bug -> 500
      outcome = { reason: error.reason };
    }
    if (outcome.reason) {
      log({ reason: outcome.reason, inputLength: text.length }); // never the text itself
      return json(response, 200, { status: "manual_review", topic: null, draft: null });
    }
    return json(response, 200, { status: "ready", topic: outcome.topic, draft: outcome.draft });
  }

  return createServer(async (request, response) => {
    // Stage 1: routing. Exactly two static entries, everything else is 404.
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method === "GET" && request.url === "/client.mjs") {
      response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      response.end(clientJs);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(request, response);
    } catch {
      if (!response.headersSent) json(response, 500, { status: "server_error" });
    }
  });
}
