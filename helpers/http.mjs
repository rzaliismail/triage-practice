import { createTriageServer } from "../server-core.mjs";

// Starts a real server on an ephemeral port. Tests talk to it over HTTP.
export async function startServer(options = {}) {
  const server = createTriageServer({ log: () => {}, ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () =>
    new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  return { base, close };
}

// No Content-Type is set on purpose: the API must not require one.
export async function post(base, rawBody) {
  const response = await fetch(`${base}/api/triage`, { method: "POST", body: rawBody });
  const text = await response.text();
  return { status: response.status, text, contentType: response.headers.get("content-type") };
}

export const send = (base, text) => post(base, JSON.stringify({ text }));
