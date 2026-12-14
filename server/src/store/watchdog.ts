import type { ChallengeService } from "../challenge/service.js";
import type { FiberEngine } from "../fiber/engine.js";
import type { FiberCustomRecords, HexString } from "../fiber/types.js";
import type { ClutchPotStore } from "./db.js";

export interface ReconcileSummary {
  cancelledOpen: number;
  failedLive: number;
  advancedCountdown: number;
  resumedSettlements: number;
  resumedCancellations: number;
}

export class ReconciliationWatchdog {
  private readonly store: ClutchPotStore;
  private readonly fiber: FiberEngine;
  private readonly challenges: ChallengeService;
  private readonly intervalMs: number;
  private timer: NodeJS.Timeout | null = null;
  private runningPromise: Promise<ReconcileSummary> | null = null;

  constructor(
    store: ClutchPotStore,
    fiber: FiberEngine,
    challenges: ChallengeService,
    intervalMs = 5_000
  ) {
    this.store = store;
    this.fiber = fiber;
    this.challenges = challenges;
    this.intervalMs = intervalMs;
  }

  start(): void {
    if (this.timer) return;
    void this.reconcileAll();
    this.timer = setInterval(() => {
      void this.reconcileAll();
    }, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async reconcileAll(nowMs: number = Date.now()): Promise<ReconcileSummary> {
    if (this.runningPromise) {
      return this.runningPromise;
    }
    this.runningPromise = this.runPass(nowMs).finally(() => {
      this.runningPromise = null;
    });
    return this.runningPromise;
  }

  private async runPass(nowMs: number): Promise<ReconcileSummary> {
    const summary: ReconcileSummary = {
      cancelledOpen: 0,
      failedLive: 0,
      advancedCountdown: 0,
      resumedSettlements: 0,
      resumedCancellations: 0,
    };

    // 1. Rehydrate any persisted unfinalized holds into simulator memory after restart
    const activePledges = this.store
      .findActiveUnfinalizedPledges()
      .filter((p) => p.fiberMode === "simulated-fiber-protocol");
    if (activePledges.length > 0) {
      this.fiber.rehydrateSimulatedHolds(
        activePledges.map((p) => {
          let customRecords: FiberCustomRecords | null = null;
          try {
            customRecords = JSON.parse(p.customRecordsJson) as FiberCustomRecords;
          } catch {
            customRecords = null;
          }
          return {
            paymentHash: p.paymentHash as HexString,
            invoiceAddress: p.invoiceString,
            amountShannons: BigInt(p.amountShannons),
            feeShannons: BigInt(p.feeShannons),
            customRecords,
            createdAtMs: p.createdAt,
          };
        })
      );
    }

    // 2. Open challenges past pledgeDeadlineAt -> cancelled + cancel held pledges
    const openChallenges = this.store.findChallengesByStatuses(["open"]);
    for (const c of openChallenges) {
      if (c.pledgeDeadlineAt !== null && nowMs >= c.pledgeDeadlineAt) {
        await this.challenges.resolveChallenge(
          c.id,
          "cancelled",
          "Pledge window expired before challenge started (watchdog)"
        );
        summary.cancelledOpen++;
      }
    }

    // 3. Countdown challenges past countdownEndsAt (after restart)
    const countdownChallenges = this.store.findChallengesByStatuses(["countdown"]);
    for (const c of countdownChallenges) {
      if (c.countdownEndsAt !== null && nowMs >= c.countdownEndsAt) {
        const expectedEnd = c.countdownEndsAt + c.durationSec * 1000;
        if (nowMs >= expectedEnd) {
          await this.challenges.resolveChallenge(
            c.id,
            "failed",
            "Challenge expired during server downtime (watchdog)"
          );
          summary.failedLive++;
        } else {
          this.challenges.enterLiveState(c.id);
          summary.advancedCountdown++;
        }
      }
    }

    // 4. Live challenges past endsAt without reaching targetGoal -> failed + cancel held pledges
    const liveChallenges = this.store.findChallengesByStatuses(["live"]);
    for (const c of liveChallenges) {
      if (c.endsAt !== null && nowMs >= c.endsAt) {
        await this.challenges.resolveChallenge(
          c.id,
          "failed",
          "Challenge timer expired without reaching target goal (watchdog)"
        );
        summary.failedLive++;
      }
    }

    // 5. Finalized challenges (`won` | `failed` | `cancelled`) with stuck pledges
    const finalizedChallenges = this.store.findChallengesByStatuses([
      "won",
      "failed",
      "cancelled",
    ]);
    for (const c of finalizedChallenges) {
      const pledges = this.store.listPledgesForChallenge(c.id);
      const hasStuck = pledges.some(
        (p) =>
          p.status === "held" ||
          p.status === "settling" ||
          p.status === "releasing" ||
          p.status === "reconciling"
      );
      if (!hasStuck) continue;

      const verdict = c.status as "won" | "failed" | "cancelled";
      const res = await this.challenges.reconcileChallengePledges(c.id, verdict);
      summary.resumedSettlements += res.settledCount;
      summary.resumedCancellations += res.cancelledCount;
    }

    return summary;
  }
}
