import { Router } from "express";
import type { ChallengeService } from "../challenge/service.js";
import type { SseBroadcaster } from "../sse/broadcaster.js";

export function createChallengesRouter(
  service: ChallengeService,
  sse: SseBroadcaster
): Router {
  const router = Router();

  router.get("/challenges", (_req, res, next) => {
    try {
      const challenges = service.listChallenges();
      res.json({ challenges });
    } catch (err) {
      next(err);
    }
  });

  router.post("/challenges", (req, res, next) => {
    try {
      const challenge = service.createChallenge({
        creatorHandle: req.body?.creatorHandle,
        title: req.body?.title,
        mode: req.body?.mode,
        targetGoal: req.body?.targetGoal,
        durationSec: req.body?.durationSec,
        pledgeWindowSec: req.body?.pledgeWindowSec,
        pledgeOptionsCkb: req.body?.pledgeOptionsCkb,
        openImmediately: req.body?.openImmediately,
        puzzleId: req.body?.puzzleId,
      });
      res.status(201).json({ challenge });
    } catch (err) {
      next(err);
    }
  });

  router.post("/challenges/demo-session", async (req, res, next) => {
    try {
      const result = await service.createDemoSession({
        creatorHandle: req.body?.creatorHandle,
        title: req.body?.title,
        seedDemoPledges: req.body?.seedDemoPledges,
      });
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/challenges/:id", (req, res, next) => {
    try {
      const challenge = service.getChallengeDetail(req.params.id);
      res.json({ challenge });
    } catch (err) {
      next(err);
    }
  });

  router.get("/challenges/:id/events", (req, res, next) => {
    try {
      const snapshot = service.getChallengeDetail(req.params.id);
      sse.subscribe(req.params.id, res, snapshot);
    } catch (err) {
      next(err);
    }
  });

  router.post("/challenges/:id/open", (req, res, next) => {
    try {
      const challenge = service.openChallenge(req.params.id);
      res.json({ challenge });
    } catch (err) {
      next(err);
    }
  });

  router.post("/challenges/:id/start", (req, res, next) => {
    try {
      const countdownSec =
        req.body?.countdownSec !== undefined ? Number(req.body.countdownSec) : undefined;
      const challenge = service.startChallenge(req.params.id, { countdownSec });
      res.json({ challenge });
    } catch (err) {
      next(err);
    }
  });

  router.post("/challenges/:id/hit", async (req, res, next) => {
    try {
      const result = await service.recordHit(req.params.id, {
        targetId: req.body?.targetId,
        x: req.body?.x,
        y: req.body?.y,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/challenges/:id/submit-code", async (req, res, next) => {
    try {
      const result = await service.submitCode(req.params.id, {
        code: req.body?.code,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/challenges/:id/quorum-vote", async (req, res, next) => {
    try {
      const result = await service.castQuorumVote(req.params.id, {
        modName: req.body?.modName,
        verdict: req.body?.verdict,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/challenges/:id/forfeit", async (req, res, next) => {
    try {
      const challenge = await service.forfeitChallenge(req.params.id);
      res.json({ challenge });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
