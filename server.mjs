import { createTriageServer } from "./server-core.mjs";
import { classify } from "./mock-ai.mjs";

const server = createTriageServer({ classify });
server.listen(Number(process.env.PORT || 3000), "127.0.0.1", () => {
  // Report what the socket is really bound to, so PORT=0 shows the port the OS picked.
  const { address, port } = server.address();
  console.log(`Listening on http://${address}:${port}`);
});
