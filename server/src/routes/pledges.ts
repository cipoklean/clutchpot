import { Router } from "express";
import type { ChallengeService } from "../challenge/service.js";

export function createPledgesRouter(service: ChallengeService): Router {
  const router = Router();

  router.post("/challenges/:id/pledges/dry-run", async (req, res, next) => {
    try {
      const result = await service.dryRunPledge(req.params.id, {
        viewerHandle: req.body?.viewerHandle,
        amountCkb: req.body?.amountCkb,
        dareMessage: req.body?.dareMessage,
      });
      res.status(result.ok ? 200 : 422).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/challenges/:id/pledges", async (req, res, next) => {
    try {
      const headerIdem = req.header("x-idempotency-key") || req.header("idempotency-key");
      const idempotencyKey =
        typeof req.body?.idempotencyKey === "string" && req.body.idempotencyKey.trim()
          ? req.body.idempotencyKey
          : headerIdem;

      const result = await service.createPledge(req.params.id, {
        viewerHandle: req.body?.viewerHandle,
        amountCkb: req.body?.amountCkb,
        dareMessage: req.body?.dareMessage,
        idempotencyKey: idempotencyKey || undefined,
      });

      res.status(result.idempotentReplay ? 200 : 201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/pledges/:pledgeId/receipt", (req, res, next) => {
    try {
      const token =
        typeof req.query.token === "string" ? req.query.token : undefined;
      const receipt = service.getReceipt(req.params.pledgeId, token);
      res.json({ receipt });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
