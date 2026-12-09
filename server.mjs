import { createTriageServer } from "./server-core.mjs";
import { classify } from "./mock-ai.mjs";

const port = Number(process.env.PORT || 3000);
createTriageServer({ classify }).listen(port, "127.0.0.1", () => {
  console.log(`Listening on http://127.0.0.1:${port}`);
});
