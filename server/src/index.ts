import http from "node:http";
import { createClutchPotApp } from "./app.js";

const PORT = Number.parseInt(process.env.PORT ?? "8787", 10);
const HOST = process.env.HOST ?? "0.0.0.0";

async function main(): Promise<void> {
  const runtime = createClutchPotApp();
  await runtime.initialize();

  const server = http.createServer(runtime.app);

  server.listen(PORT, HOST, () => {
    const modeInfo = runtime.fiber.getModeStatus();
    console.log(
      `[clutch-pot] listening on http://${HOST}:${PORT} | fiberMode=${modeInfo.mode}` +
        (modeInfo.fallbackReason ? ` (${modeInfo.fallbackReason})` : "")
    );
  });

  const shutdown = (signal: string) => {
    console.log(`[clutch-pot] received ${signal}, shutting down cleanly...`);
    runtime.close();
    server.close(() => {
      process.exit(0);
    });
    // Force exit safety net after 3s
    setTimeout(() => process.exit(0), 3_000).unref();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[clutch-pot] fatal startup error:", err);
  process.exit(1);
});
