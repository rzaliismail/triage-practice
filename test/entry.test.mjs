import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

// The only test that runs the real entry point, exactly as the README says: node server.mjs
test("node server.mjs binds 127.0.0.1, honours PORT and serves the API", { timeout: 10_000 }, async () => {
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: { ...process.env, PORT: "0" }, // 0 = any free port, so the test never collides with a running server
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  try {
    // Read the startup line. If the server dies first, stdout ends and the assertion below explains why.
    let output = "";
    for await (const chunk of child.stdout) {
      output += chunk;
      if (output.includes("\n")) break;
    }
    // The line is built from server.address(), so it proves the real host and port.
    const started = output.match(/^Listening on (http:\/\/127\.0\.0\.1:(\d+))\n/);
    assert.ok(started, `unexpected startup output: ${JSON.stringify(output)}`);
    assert.notEqual(started[2], "0", "must print the port actually bound, not the configured 0");

    const response = await fetch(`${started[1]}/api/triage`, { method: "POST", body: JSON.stringify({ text: "Привет" }) });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, "ready");
  } finally {
    child.kill();
    await exited;
  }
});
