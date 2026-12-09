import { createTriageServer } from "./server-core.mjs";
import { classify } from "./mock-ai.mjs";

createTriageServer({ classify }).listen(Number(process.env.PORT || 3000), "127.0.0.1");
