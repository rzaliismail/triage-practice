# Neowise test task: AI assistant for incoming requests

English translation of [README.md](README.md). The Russian README is the original and stays authoritative.

A manager enters the text of a customer request and gets a topic and a draft reply. The manager reads the result and decides what to send to the customer. Reference time for the task: 45–60 minutes.

## Run

The repository has a server, an HTML page and a model simulator. Node.js 20 or newer is required. There are no dependencies and no keys.

```sh
node server.mjs
```

Open http://127.0.0.1:3000. The port can be set with the `PORT` environment variable.

## Tests

Built-in Node modules only, no dependencies:

```sh
node --test
```

Server tests make real HTTP requests to a server on a temporary port. Client tests use a fake `fetch` and a fake DOM. One test starts the real `node server.mjs`. The whole suite takes about a second.

## Files

- `server.mjs`: thin entry point (`node server.mjs`).
- `server-core.mjs`: `createTriageServer({ classify, timeoutMs, log })`. Routing, input parsing, the model call and validation of the model output.
- `client.mjs`: page logic. It does not touch the DOM when imported.
- `mock-ai.mjs`: the model simulator, unchanged.

## API `POST /api/triage`

The request body is JSON with a non-empty string in `text`. The text is trimmed before the check. `Content-Type` is not required.

| Situation | HTTP | Body |
| --- | --- | --- |
| `text` missing, not a string, empty or whitespace-only, broken JSON, body is not an object | 400 | `{"status":"invalid_input"}` |
| The model answered correctly | 200 | `{"status":"ready","topic":"…","draft":"…"}` |
| Timeout (300 ms), model error, invalid JSON, unknown topic, empty draft | 200 | `{"status":"manual_review","topic":null,"draft":null}` |
| Unknown route | 404 | `{"status":"not_found"}` |
| Genuine server error | 500 | `{"status":"server_error"}` |

Allowed topics: `delivery`, `pricing`, `other`.

```sh
curl -s -X POST http://127.0.0.1:3000/api/triage -d '{"text":"Где моя доставка?"}'
# {"status":"ready","topic":"delivery","draft":"Спасибо за обращение. Уточним детали заявки."}
curl -s -X POST http://127.0.0.1:3000/api/triage -d '{"text":"   "}'
# {"status":"invalid_input"}   (HTTP 400)
curl -s -X POST http://127.0.0.1:3000/api/triage -d '{"text":"[bad-topic]"}'
# {"status":"manual_review","topic":null,"draft":null}
```

The simulator accepts any ordinary text. These markers trigger separate failure scenarios: `[timeout]`, `[error]`, `[bad-json]`, `[bad-topic]`, `[empty-draft]`.

## Where the model output is checked

The model output is untrusted. `validateModelOutput` in `server-core.mjs` parses the JSON, requires an object with string `topic` and `draft`, compares the topic against `ALLOWED_TOPICS` (exact match, no case or whitespace normalisation) and trims the draft. The response is built only from the validated values, so extra fields from the model are dropped and the model cannot override `status`.

The wait for the model is limited to 300 ms with `AbortSignal.timeout` plus an independent deadline (`Promise.race`), so a provider that ignores cancellation is still bounded. There are no retries. Failure reasons (`timeout`, `provider_error`, `bad_json`, `bad_shape`, `bad_topic`, `empty_draft`) go only to the server log together with the text length, never the request text.

## The manager's path on failure

On `manual_review`, a network error, an HTTP error or an unexpected response, the page replaces the whole result area with the message "Требуется проверка. Не удалось определить тему и подготовить черновик. Нужен ручной разбор заявки." ("Review required. Could not determine the topic and prepare a draft. Manual handling of the request is needed."). The previous draft disappears and the request text stays in the field. The most recently submitted request wins (`requestId` plus `AbortController`).

## What could be improved next

None of this is implemented. These are the next steps before working with a real model.

- **Check meaning, not only shape.** The server checks the shape of the model's answer, not its meaning. An answer can pass validation with the wrong topic: the simulator returns `other` for "Сколько стоит?" ("How much does it cost?"). This needs a sampled human check of topics and a "share of wrong topics" metric.
- **Measure the benefit.** Only failures are logged, and there is no "reply sent" event. The app would need to record when a draft is shown, when the reply is sent and whether it was edited. If managers rewrite most drafts, the assistant does not save time.
- **A real provider.** Structured model output (JSON Schema) and schema validation instead of the hand-written checks in `validateModelOutput`. Metrics: response time, share of `manual_review`, failure reasons. A circuit breaker if the provider fails often.
- **Cancelling the model call.** If the browser cancels a request, the server does not notice and waits for the model until the deadline. A provider that ignores the cancellation signal keeps running after the deadline. With a paid provider the call itself must be cancelled.
- **Prompt injection.** Not solved. The request text is untrusted input for the model. Output validation and the manager reading every draft reduce the risk but do not remove it.
- **Old draft after the text is edited.** If the manager changes the request text after an answer, the previous draft stays on the page until the next submission. Whether to clear it is a product decision.
- **Access.** There is no authentication, request-size limit or rate limit. The server listens only on `127.0.0.1`; these are needed before it is reachable over a network.
