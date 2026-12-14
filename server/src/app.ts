import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { AppHttpError, ChallengeService } from "./challenge/service.js";
import { FiberEngine, type FiberEngineOptions } from "./fiber/engine.js";
import { createChallengesRouter } from "./routes/challenges.js";
import { createHealthRouter } from "./routes/health.js";
import { createPledgesRouter } from "./routes/pledges.js";
import { SseBroadcaster } from "./sse/broadcaster.js";
import { ClutchPotStore, DEFAULT_DB_PATH } from "./store/db.js";
import { ReconciliationWatchdog } from "./store/watchdog.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, "..");
const DEFAULT_WEB_DIST_DIR = path.resolve(SERVER_ROOT, "../web/dist");

export interface CreateAppOptions {
  dbPath?: string;
  fiberOptions?: FiberEngineOptions;
  watchdogIntervalMs?: number;
  enableWatchdog?: boolean;
  sseHeartbeatMs?: number;
  webDistDir?: string;
}

export interface ClutchPotRuntime {
  app: Express;
  store: ClutchPotStore;
  fiber: FiberEngine;
  sse: SseBroadcaster;
  service: ChallengeService;
  watchdog: ReconciliationWatchdog;
  initialize: () => Promise<void>;
  close: () => void;
}

export function createClutchPotApp(options: CreateAppOptions = {}): ClutchPotRuntime {
  const store = new ClutchPotStore(
    options.dbPath ?? process.env.DB_PATH ?? DEFAULT_DB_PATH
  );
  const fiber = new FiberEngine(options.fiberOptions);
  const sse = new SseBroadcaster(options.sseHeartbeatMs ?? 15_000);
  const service = new ChallengeService(store, fiber, sse);
  const watchdog = new ReconciliationWatchdog(
    store,
    fiber,
    service,
    options.watchdogIntervalMs ?? 5_000
  );

  const app = express();
  app.disable("x-powered-by");
  const corsOriginEnv = (process.env.CORS_ORIGIN ?? "").trim();
  if (corsOriginEnv) {
    const allowedOrigins = corsOriginEnv.split(",").map((o) => o.trim()).filter(Boolean);
    app.use(cors({ origin: allowedOrigins }));
  } else {
    app.use(cors());
  }
  app.use(express.json({ limit: "256kb" }));

  // Mount API routes
  app.use("/api", createHealthRouter(fiber, sse));
  app.use("/api", createChallengesRouter(service, sse));
  app.use("/api", createPledgesRouter(service));

  // Unmatched /api/* -> JSON 404
  app.use("/api", (_req, res) => {
    res.status(404).json({
      error: "API endpoint not found",
      code: "NOT_FOUND",
    });
  });

  // Production static file serving when ../web/dist exists
  const webDistDir = options.webDistDir ?? DEFAULT_WEB_DIST_DIR;
  if (fs.existsSync(webDistDir)) {
    app.use(express.static(webDistDir, { index: false }));

    app.get("/", (_req, res, next) => {
      const indexFile = path.join(webDistDir, "index.html");
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
        return;
      }
      next();
    });

    app.get(/^\/app(\/.*)?$/, (_req, res, next) => {
      const appHtml = path.join(webDistDir, "app.html");
      if (fs.existsSync(appHtml)) {
        res.sendFile(appHtml);
        return;
      }
      const fallbackIndex = path.join(webDistDir, "index.html");
      if (fs.existsSync(fallbackIndex)) {
        res.sendFile(fallbackIndex);
        return;
      }
      next();
    });
  }

  // Centralized structured error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppHttpError) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
        ...(err.details !== undefined ? { details: err.details } : {}),
      });
      return;
    }

    if (
      err instanceof SyntaxError &&
      "status" in err &&
      (err as SyntaxError & { status?: number }).status === 400
    ) {
      res.status(400).json({
        error: "Malformed JSON request body",
        code: "INVALID_JSON",
      });
      return;
    }

    const message = err instanceof Error ? err.message : "Internal server error";
    res.status(500).json({
      error: message,
      code: "INTERNAL_ERROR",
    });
  });

  const initialize = async (): Promise<void> => {
    await fiber.detectLiveNodes();
    if (options.enableWatchdog !== false) {
      watchdog.start();
    }
  };

  const close = (): void => {
    watchdog.stop();
    service.shutdown();
    sse.closeAll();
    store.close();
  };

  return {
    app,
    store,
    fiber,
    sse,
    service,
    watchdog,
    initialize,
    close,
  };
}
