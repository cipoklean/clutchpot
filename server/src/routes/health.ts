import { Router } from "express";
import type { FiberEngine } from "../fiber/engine.js";
import type { FiberModeRequest } from "../fiber/types.js";
import type { SseBroadcaster } from "../sse/broadcaster.js";

export function createHealthRouter(fiber: FiberEngine, sse: SseBroadcaster): Router {
  const router = Router();

  router.get("/health", (_req, res) => {
    const modeStatus = fiber.getModeStatus();
    res.json({
      ok: true,
      service: "clutch-pot-server",
      version: "1.0.0",
      fiberProtocol: "v0.10.1",
      ...modeStatus,
      sseClients: sse.getSubscriberCount(),
      timestamp: Date.now(),
    });
  });

  router.get("/fiber/inspector", async (req, res, next) => {
    try {
      const refresh = req.query.refresh !== "false";
      const snapshot = await fiber.getInspectorSnapshot(refresh);
      res.json(snapshot);
    } catch (err) {
      next(err);
    }
  });

  router.post("/fiber/mode", async (req, res, next) => {
    try {
      const requested = req.body?.mode as FiberModeRequest | undefined;
      if (!requested) {
        res.status(400).json({
          ok: false,
          error: `Body field "mode" is required ("live-fiber-testnet" | "simulated-fiber-protocol" | "auto")`,
          code: "INVALID_INPUT",
        });
        return;
      }

      const result = await fiber.setMode(requested);
      const snapshot = await fiber.getInspectorSnapshot(false);
      res.status(result.ok ? 200 : 409).json({
        ...result,
        inspector: snapshot,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
