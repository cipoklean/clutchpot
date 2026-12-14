import crypto from "node:crypto";
import type { FiberEngine, DryRunResult } from "../fiber/engine.js";
import {
  type ChallengeMode,
  type ChallengeStatus,
  ckbToShannons,
  encodeDareCustomRecords,
  formatCkb,
  type HexString,
  shannonsToCkbNumber,
} from "../fiber/types.js";
import type { SseBroadcaster } from "../sse/broadcaster.js";
import {
  type ChallengeEventRecord,
  type ChallengeRecord,
  type ClutchPotStore,
  type PledgeRecord,
  type PrivatePledgeReceipt,
  type PublicPledge,
  toPrivatePledgeReceipt,
  toPublicPledge,
  verifyReceiptToken,
} from "../store/db.js";
import {
  AIM_RUSH_DEFAULTS,
  AimRushSession,
  type AimTarget,
} from "./aimRush.js";
import {
  CODE_SPRINT_DEFAULTS,
  type CodeEvaluationResult,
  evaluateCodeSubmission,
  type PublicCodeSprintPuzzle,
  selectPuzzle,
  toPublicPuzzle,
} from "./codeSprint.js";
import {
  type QuorumTally,
  STREAM_QUORUM_DEFAULTS,
  tallyQuorumVotes,
} from "./streamQuorum.js";

export class AppHttpError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppHttpError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface PotSummary {
  totalHeldShannons: string;
  totalHeldCkb: number;
  totalHeldDisplay: string;
  totalSettledShannons: string;
  totalSettledCkb: number;
  totalReleasedShannons: string;
  totalReleasedCkb: number;
  eligibleCount: number;
  heldCount: number;
  paidCount: number;
  releasedCount: number;
  totalPledgeCount: number;
  settlingCount: number;
  releasingCount: number;
  reconcilingCount: number;
  pendingCount: number;
  paymentState:
    | "idle"
    | "holding"
    | "settling"
    | "paid"
    | "releasing"
    | "released"
    | "partial";
}

export interface ChallengeSummary extends ChallengeRecord {
  pot: PotSummary;
  serverTime: number;
}

export interface ChallengeDetail extends ChallengeSummary {
  pledges: PublicPledge[];
  events: ChallengeEventRecord[];
  activeTargets: AimTarget[];
  puzzle: PublicCodeSprintPuzzle | null;
  quorum: QuorumTally | null;
}

export interface CreateChallengeInput {
  creatorHandle: string;
  title: string;
  mode: ChallengeMode;
  targetGoal?: number;
  durationSec?: number;
  pledgeWindowSec?: number;
  pledgeOptionsCkb?: number[];
  openImmediately?: boolean;
  puzzleId?: string;
}

export interface CreatePledgeInput {
  viewerHandle: string;
  amountCkb: number | string;
  dareMessage?: string;
  idempotencyKey?: string;
}

interface ChallengeTimers {
  countdownTimer?: NodeJS.Timeout;
  roundExpiryTimer?: NodeJS.Timeout;
  targetTicker?: NodeJS.Timeout;
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

export class ChallengeService {
  private readonly store: ClutchPotStore;
  private readonly fiber: FiberEngine;
  private readonly sse: SseBroadcaster;

  private readonly aimSessions = new Map<string, AimRushSession>();
  private readonly timers = new Map<string, ChallengeTimers>();
  private readonly resolutionLocks = new Map<string, Promise<void>>();

  constructor(store: ClutchPotStore, fiber: FiberEngine, sse: SseBroadcaster) {
    this.store = store;
    this.fiber = fiber;
    this.sse = sse;
  }

  shutdown(): void {
    for (const challengeId of Array.from(this.timers.keys())) {
      this.clearTimers(challengeId);
    }
    this.aimSessions.clear();
  }

  private clearTimers(challengeId: string): void {
    const t = this.timers.get(challengeId);
    if (!t) return;
    if (t.countdownTimer) clearTimeout(t.countdownTimer);
    if (t.roundExpiryTimer) clearTimeout(t.roundExpiryTimer);
    if (t.targetTicker) clearInterval(t.targetTicker);
    this.timers.delete(challengeId);
  }

  computePotSummary(
    pledges: PledgeRecord[],
    challengeStatus?: ChallengeStatus
  ): PotSummary {
    let totalHeld = 0n;
    let totalSettled = 0n;
    let totalReleased = 0n;
    let eligibleCount = 0;
    let heldCount = 0;
    let paidCount = 0;
    let releasedCount = 0;
    let settlingCount = 0;
    let releasingCount = 0;
    let reconcilingCount = 0;

    for (const p of pledges) {
      const amt = BigInt(p.amountShannons);
      if (p.eligibleForPot) eligibleCount++;
      if (p.status === "held") {
        if (p.eligibleForPot) totalHeld += amt;
        heldCount++;
      } else if (p.status === "settling") {
        if (p.eligibleForPot) totalHeld += amt;
        settlingCount++;
      } else if (p.status === "releasing") {
        if (p.eligibleForPot) totalHeld += amt;
        releasingCount++;
      } else if (p.status === "reconciling") {
        if (p.eligibleForPot) totalHeld += amt;
        reconcilingCount++;
      } else if (p.status === "paid") {
        totalSettled += amt;
        paidCount++;
      } else if (p.status === "released") {
        totalReleased += amt;
        releasedCount++;
      }
    }

    const pendingCount = heldCount + settlingCount + releasingCount + reconcilingCount;

    let paymentState: PotSummary["paymentState"] = "idle";
    if (pledges.length === 0) {
      paymentState = "idle";
    } else if (challengeStatus === "won") {
      if (eligibleCount === 0) paymentState = "idle";
      else if (
        paidCount === eligibleCount &&
        pendingCount === 0 &&
        reconcilingCount === 0
      )
        paymentState = "paid";
      else if (reconcilingCount > 0) paymentState = "partial";
      else paymentState = "settling";
    } else if (challengeStatus === "failed" || challengeStatus === "cancelled") {
      if (
        releasedCount === pledges.length &&
        pendingCount === 0 &&
        reconcilingCount === 0
      )
        paymentState = "released";
      else if (reconcilingCount > 0) paymentState = "partial";
      else paymentState = "releasing";
    } else {
      paymentState = heldCount > 0 ? "holding" : "idle";
    }

    return {
      totalHeldShannons: totalHeld.toString(),
      totalHeldCkb: shannonsToCkbNumber(totalHeld),
      totalHeldDisplay: formatCkb(totalHeld),
      totalSettledShannons: totalSettled.toString(),
      totalSettledCkb: shannonsToCkbNumber(totalSettled),
      totalReleasedShannons: totalReleased.toString(),
      totalReleasedCkb: shannonsToCkbNumber(totalReleased),
      eligibleCount,
      heldCount,
      paidCount,
      releasedCount,
      totalPledgeCount: pledges.length,
      settlingCount,
      releasingCount,
      reconcilingCount,
      pendingCount,
      paymentState,
    };
  }

  listChallenges(): ChallengeSummary[] {
    const records = this.store.listChallenges(50);
    const now = Date.now();
    return records.map((c) => {
      const pledges = this.store.listPledgesForChallenge(c.id);
      return {
        ...c,
        pot: this.computePotSummary(pledges, c.status),
        serverTime: now,
      };
    });
  }

  getChallengeDetail(id: string): ChallengeDetail {
    const c = this.store.getChallenge(id);
    if (!c) {
      throw new AppHttpError(404, "CHALLENGE_NOT_FOUND", `Challenge "${id}" not found`);
    }

    const pledges = this.store.listPledgesForChallenge(c.id);
    const events = this.store.listEventsForChallenge(c.id, 60);

    let activeTargets: AimTarget[] = [];
    if (c.mode === "aim-rush" && c.status === "live") {
      const session = this.ensureAimSession(c);
      activeTargets = session.getActiveTargets(Date.now());
    }

    let puzzle: PublicCodeSprintPuzzle | null = null;
    if (c.mode === "code-sprint") {
      puzzle = toPublicPuzzle(selectPuzzle(c.seed, c.puzzleId));
    }

    let quorum: QuorumTally | null = null;
    if (c.mode === "stream-quorum") {
      quorum = tallyQuorumVotes(this.store.listQuorumVotes(c.id));
    }

    return {
      ...c,
      pot: this.computePotSummary(pledges, c.status),
      pledges: pledges.map(toPublicPledge),
      events,
      activeTargets,
      puzzle,
      quorum,
      serverTime: Date.now(),
    };
  }

  private ensureAimSession(c: ChallengeRecord): AimRushSession {
    let session = this.aimSessions.get(c.id);
    if (!session) {
      session = new AimRushSession(c.seed, c.startedAt ?? Date.now(), c.durationSec);
      this.aimSessions.set(c.id, session);
    }
    return session;
  }

  createChallenge(input: CreateChallengeInput): ChallengeDetail {
    const creatorHandle = (input.creatorHandle ?? "").trim();
    const title = (input.title ?? "").trim();
    const mode = input.mode;

    if (!creatorHandle) {
      throw new AppHttpError(400, "INVALID_INPUT", "creatorHandle is required");
    }
    if (!title) {
      throw new AppHttpError(400, "INVALID_INPUT", "title is required");
    }
    if (mode !== "aim-rush" && mode !== "code-sprint" && mode !== "stream-quorum") {
      throw new AppHttpError(
        400,
        "INVALID_MODE",
        `mode must be one of "aim-rush", "code-sprint", or "stream-quorum"`
      );
    }

    const seed = crypto.randomBytes(16).toString("hex");
    let targetGoal: number;
    let durationSec: number;
    let pledgeWindowSec: number;
    let pledgeOptionsCkb: number[];
    let verifierLabel: string;
    let puzzleId: string | null = null;

    if (mode === "aim-rush") {
      targetGoal = this.parsePositiveInt(input.targetGoal, AIM_RUSH_DEFAULTS.targetGoal, 1, 100);
      durationSec = this.parsePositiveInt(
        input.durationSec,
        AIM_RUSH_DEFAULTS.durationSec,
        5,
        300
      );
      pledgeWindowSec = this.parsePositiveInt(
        input.pledgeWindowSec,
        AIM_RUSH_DEFAULTS.pledgeWindowSec,
        10,
        3600
      );
      pledgeOptionsCkb = this.parsePledgeOptions(
        input.pledgeOptionsCkb,
        AIM_RUSH_DEFAULTS.pledgeOptionsCkb
      );
      verifierLabel = AIM_RUSH_DEFAULTS.verifierLabel;
    } else if (mode === "code-sprint") {
      const puzzle = selectPuzzle(seed, input.puzzleId);
      puzzleId = puzzle.id;
      targetGoal = puzzle.cases.length;
      durationSec = this.parsePositiveInt(
        input.durationSec,
        CODE_SPRINT_DEFAULTS.durationSec,
        15,
        600
      );
      pledgeWindowSec = this.parsePositiveInt(
        input.pledgeWindowSec,
        CODE_SPRINT_DEFAULTS.pledgeWindowSec,
        10,
        3600
      );
      pledgeOptionsCkb = this.parsePledgeOptions(
        input.pledgeOptionsCkb,
        CODE_SPRINT_DEFAULTS.pledgeOptionsCkb
      );
      verifierLabel = CODE_SPRINT_DEFAULTS.verifierLabel;
    } else {
      targetGoal = STREAM_QUORUM_DEFAULTS.targetGoal;
      durationSec = this.parsePositiveInt(
        input.durationSec,
        STREAM_QUORUM_DEFAULTS.durationSec,
        15,
        3600
      );
      pledgeWindowSec = this.parsePositiveInt(
        input.pledgeWindowSec,
        STREAM_QUORUM_DEFAULTS.pledgeWindowSec,
        10,
        3600
      );
      pledgeOptionsCkb = this.parsePledgeOptions(
        input.pledgeOptionsCkb,
        STREAM_QUORUM_DEFAULTS.pledgeOptionsCkb
      );
      verifierLabel = STREAM_QUORUM_DEFAULTS.verifierLabel;
    }

    const now = Date.now();
    const openNow = Boolean(input.openImmediately);
    const id = makeId("ch");

    const record: ChallengeRecord = {
      id,
      creatorHandle,
      title,
      mode,
      status: openNow ? "open" : "draft",
      verifierLabel,
      targetGoal,
      score: 0,
      combo: 0,
      maxCombo: 0,
      misses: 0,
      durationSec,
      pledgeWindowSec,
      pledgeOptionsCkb,
      seed,
      puzzleId,
      codeSubmissions: 0,
      lastCodeResult: null,
      createdAt: now,
      openedAt: openNow ? now : null,
      pledgeDeadlineAt: openNow ? now + pledgeWindowSec * 1000 : null,
      countdownEndsAt: null,
      startedAt: null,
      endsAt: null,
      resolvedAt: null,
      verdictReason: null,
      fiberMode: this.fiber.getActiveMode(),
    };

    this.store.insertChallenge(record);
    this.store.appendEvent(id, "challenge_created", {
      mode,
      status: record.status,
      targetGoal,
      durationSec,
      verifierLabel,
    });

    return this.getChallengeDetail(id);
  }

  async createDemoSession(options?: {
    creatorHandle?: string;
    title?: string;
    seedDemoPledges?: boolean;
  }): Promise<{
    challenge: ChallengeDetail;
    seededPledges: Array<{
      pledge: PublicPledge;
      receiptToken: string;
      receiptUrl: string;
    }>;
  }> {
    const created = this.createChallenge({
      creatorHandle: options?.creatorHandle?.trim() || "@nova_plays",
      title: options?.title?.trim() || "12 Clutch Targets in 15s — No Choke",
      mode: "aim-rush",
      targetGoal: AIM_RUSH_DEFAULTS.targetGoal,
      durationSec: AIM_RUSH_DEFAULTS.durationSec,
      pledgeWindowSec: AIM_RUSH_DEFAULTS.pledgeWindowSec,
      pledgeOptionsCkb: AIM_RUSH_DEFAULTS.pledgeOptionsCkb,
      openImmediately: true,
    });

    const seededPledges: Array<{
      pledge: PublicPledge;
      receiptToken: string;
      receiptUrl: string;
    }> = [];

    if (options?.seedDemoPledges !== false) {
      const seeds = [
        {
          viewerHandle: "@kael",
          amountCkb: 5,
          dareMessage:
            "Clear 12 targets cleanly and this 5 CKB Hold Invoice settles to you — miss and Fiber snaps it back.",
        },
        {
          viewerHandle: "@sora",
          amountCkb: 10,
          dareMessage:
            "Zero hesitation on the clutch spawns! Putting 10 CKB into the live Fiber pot.",
        },
      ];

      for (const s of seeds) {
        try {
          const res = await this.createPledge(created.id, {
            viewerHandle: s.viewerHandle,
            amountCkb: s.amountCkb,
            dareMessage: s.dareMessage,
            idempotencyKey: `demo_${created.id}_${s.viewerHandle}`,
          });
          seededPledges.push({
            pledge: res.pledge,
            receiptToken: res.receiptToken,
            receiptUrl: res.receiptUrl,
          });
        } catch {
          // If channel outbound balance is too low to seed demo holds, still return open challenge
          break;
        }
      }
    }

    return {
      challenge: this.getChallengeDetail(created.id),
      seededPledges,
    };
  }

  openChallenge(id: string): ChallengeDetail {
    const c = this.store.getChallenge(id);
    if (!c) {
      throw new AppHttpError(404, "CHALLENGE_NOT_FOUND", `Challenge "${id}" not found`);
    }
    if (c.status !== "draft") {
      throw new AppHttpError(
        409,
        "INVALID_STATE",
        `Only draft challenges can be opened (current status: ${c.status})`
      );
    }

    const now = Date.now();
    this.store.updateChallenge(id, {
      status: "open",
      openedAt: now,
      pledgeDeadlineAt: now + c.pledgeWindowSec * 1000,
    });
    this.store.appendEvent(id, "challenge_opened", {
      pledgeDeadlineAt: now + c.pledgeWindowSec * 1000,
    });

    const detail = this.getChallengeDetail(id);
    this.sse.broadcast(id, "challenge_update", detail);
    return detail;
  }

  async dryRunPledge(challengeId: string, input: CreatePledgeInput): Promise<DryRunResult> {
    const c = this.store.getChallenge(challengeId);
    if (!c) {
      throw new AppHttpError(404, "CHALLENGE_NOT_FOUND", `Challenge "${challengeId}" not found`);
    }

    const viewerHandle = (input.viewerHandle ?? "").trim() || "@viewer";
    const dareMessage = (input.dareMessage ?? "").trim();

    let amountShannons: bigint;
    try {
      amountShannons = ckbToShannons(input.amountCkb);
    } catch (err) {
      throw new AppHttpError(
        400,
        "INVALID_AMOUNT",
        err instanceof Error ? err.message : "Invalid CKB amount"
      );
    }

    if (amountShannons <= 0n) {
      throw new AppHttpError(400, "INVALID_AMOUNT", "Pledge amount must be greater than 0 CKB");
    }

    try {
      return await this.fiber.dryRunPledge({
        amountShannons,
        challengeId,
        viewerHandle,
        dareMessage,
      });
    } catch (err) {
      throw new AppHttpError(
        400,
        "INVALID_CUSTOM_RECORDS",
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  async createPledge(
    challengeId: string,
    input: CreatePledgeInput
  ): Promise<{
    pledge: PublicPledge;
    receiptToken: string;
    receiptUrl: string;
    idempotentReplay: boolean;
  }> {
    const idempotencyKey = input.idempotencyKey?.trim() || null;

    // 1. Idempotency check FIRST (prevents double-pay on retries)
    if (idempotencyKey) {
      const existing = this.store.getPledgeByIdempotencyKey(idempotencyKey);
      if (existing) {
        if (existing.challengeId !== challengeId) {
          throw new AppHttpError(
            409,
            "IDEMPOTENCY_KEY_CONFLICT",
            "Idempotency key was already used for a different challenge"
          );
        }
        return {
          pledge: toPublicPledge(existing),
          receiptToken: existing.receiptToken,
          receiptUrl: `/api/pledges/${existing.id}/receipt?token=${existing.receiptToken}`,
          idempotentReplay: true,
        };
      }
    }

    const challenge = this.store.getChallenge(challengeId);
    if (!challenge) {
      throw new AppHttpError(404, "CHALLENGE_NOT_FOUND", `Challenge "${challengeId}" not found`);
    }

    const now = Date.now();
    if (
      challenge.status !== "open" ||
      (challenge.pledgeDeadlineAt !== null && now > challenge.pledgeDeadlineAt)
    ) {
      throw new AppHttpError(
        409,
        "PLEDGE_WINDOW_CLOSED",
        `Pledge window is closed (challenge status: ${challenge.status})`,
        { status: challenge.status }
      );
    }

    const viewerHandle = (input.viewerHandle ?? "").trim();
    if (!viewerHandle) {
      throw new AppHttpError(400, "INVALID_INPUT", "viewerHandle is required");
    }

    let amountShannons: bigint;
    try {
      amountShannons = ckbToShannons(input.amountCkb);
    } catch (err) {
      throw new AppHttpError(
        400,
        "INVALID_AMOUNT",
        err instanceof Error ? err.message : "Invalid CKB amount"
      );
    }
    if (amountShannons <= 0n) {
      throw new AppHttpError(400, "INVALID_AMOUNT", "Pledge amount must be greater than 0 CKB");
    }

    const dareMessage = (input.dareMessage ?? "").trim();
    let encodedRecords;
    try {
      encodedRecords = encodeDareCustomRecords({
        viewerHandle,
        dareMessage,
        challengeId,
      });
    } catch (err) {
      throw new AppHttpError(
        400,
        "INVALID_CUSTOM_RECORDS",
        err instanceof Error ? err.message : String(err)
      );
    }

    // Execute Hold Invoice + send_payment via FiberEngine
    let holdResult;
    try {
      const expirySec = Math.max(
        600,
        challenge.pledgeWindowSec + challenge.durationSec + 300
      );
      holdResult = await this.fiber.createAndHoldPledge({
        amountShannons,
        expirySec,
        description: `Clutch Pot [${challenge.id}]: ${viewerHandle} pledges ${formatCkb(amountShannons)} CKB`,
        customRecords: encodedRecords.customRecords,
      });
    } catch (err) {
      throw new AppHttpError(
        422,
        "FIBER_HOLD_FAILED",
        err instanceof Error ? err.message : String(err)
      );
    }

    const pledgeId = makeId("plg");
    const receiptToken = crypto.randomBytes(32).toString("hex");
    const ts = Date.now();

    // Cutoff race-condition guard: re-verify challenge is still OPEN after async hold payment
    const freshChallenge = this.store.getChallenge(challengeId);
    const arrivedAfterCutoff =
      !freshChallenge ||
      freshChallenge.status !== "open" ||
      (freshChallenge.pledgeDeadlineAt !== null && ts > freshChallenge.pledgeDeadlineAt);

    if (arrivedAfterCutoff) {
      const latePledge: PledgeRecord = {
        id: pledgeId,
        challengeId,
        viewerHandle,
        dareMessage,
        amountShannons: amountShannons.toString(),
        feeShannons: holdResult.feeShannons.toString(),
        paymentHash: holdResult.paymentHash,
        paymentPreimage: holdResult.paymentPreimage,
        receiptToken,
        invoiceString: holdResult.invoiceAddress,
        invoiceStatus: holdResult.invoiceStatus,
        paymentStatus: holdResult.paymentStatus,
        status: "releasing",
        eligibleForPot: false,
        customRecordsJson: JSON.stringify(encodedRecords.customRecords),
        fiberMode: holdResult.mode,
        settlementMs: holdResult.settlementMs,
        errorMessage: "Arrived after pledge cutoff — auto-cancelling Hold Invoice",
        idempotencyKey,
        createdAt: ts,
        updatedAt: ts,
        settledAt: null,
      };
      this.store.insertPledge(latePledge);

      try {
        const cancelRes = await this.fiber.cancelHoldInvoice(
          holdResult.paymentHash,
          holdResult.mode
        );
        const updated = this.store.updatePledge(pledgeId, {
          status: cancelRes.confirmed ? "released" : "reconciling",
          invoiceStatus: cancelRes.invoiceStatus,
          paymentStatus: cancelRes.paymentStatus,
          settlementMs: cancelRes.settlementMs,
          ...(cancelRes.confirmed
            ? { settledAt: Date.now() }
            : {
                errorMessage:
                  "Cancellation not yet confirmed on both Fiber nodes (awaiting Cancelled/Failed)",
              }),
        })!;
        this.sse.broadcast(challengeId, "pledge_updated", toPublicPledge(updated));
        throw new AppHttpError(
          409,
          "PLEDGE_AFTER_CUTOFF",
          "Challenge locked before hold payment confirmed; Hold Invoice was automatically cancelled and refunded",
          { pledge: toPublicPledge(updated) }
        );
      } catch (cancelErr) {
        if (cancelErr instanceof AppHttpError) throw cancelErr;
        this.store.updatePledge(pledgeId, {
          status: "reconciling",
          errorMessage: `Late pledge auto-cancel queued for watchdog: ${cancelErr instanceof Error ? cancelErr.message : String(cancelErr)}`,
        });
        throw new AppHttpError(
          409,
          "PLEDGE_AFTER_CUTOFF",
          "Challenge locked before hold payment confirmed; auto-cancellation queued for watchdog"
        );
      }
    }

    const pledgeRecord: PledgeRecord = {
      id: pledgeId,
      challengeId,
      viewerHandle,
      dareMessage,
      amountShannons: amountShannons.toString(),
      feeShannons: holdResult.feeShannons.toString(),
      paymentHash: holdResult.paymentHash,
      paymentPreimage: holdResult.paymentPreimage,
      receiptToken,
      invoiceString: holdResult.invoiceAddress,
      invoiceStatus: holdResult.invoiceStatus,
      paymentStatus: holdResult.paymentStatus,
      status: "held",
      eligibleForPot: true,
      customRecordsJson: JSON.stringify(encodedRecords.customRecords),
      fiberMode: holdResult.mode,
      settlementMs: holdResult.settlementMs,
      errorMessage: null,
      idempotencyKey,
      createdAt: ts,
      updatedAt: ts,
      settledAt: null,
    };

    this.store.insertPledge(pledgeRecord);
    const pub = toPublicPledge(pledgeRecord);

    this.store.appendEvent(challengeId, "pledge_held", {
      pledgeId,
      viewerHandle,
      amountCkb: pub.amountCkb,
      paymentHash: pub.paymentHash,
      dareMessage,
    });

    this.sse.broadcast(challengeId, "pledge_held", pub);
    this.sse.broadcast(challengeId, "challenge_update", this.getChallengeDetail(challengeId));

    return {
      pledge: pub,
      receiptToken,
      receiptUrl: `/api/pledges/${pledgeId}/receipt?token=${receiptToken}`,
      idempotentReplay: false,
    };
  }

  startChallenge(id: string, options?: { countdownSec?: number }): ChallengeDetail {
    const c = this.store.getChallenge(id);
    if (!c) {
      throw new AppHttpError(404, "CHALLENGE_NOT_FOUND", `Challenge "${id}" not found`);
    }
    if (c.status !== "open") {
      throw new AppHttpError(
        409,
        "INVALID_STATE",
        `Challenge must be open to start (current status: ${c.status})`
      );
    }

    const countdownSec =
      options?.countdownSec !== undefined
        ? this.parsePositiveInt(options.countdownSec, 3, 0, 10)
        : 3;

    const now = Date.now();
    this.clearTimers(id);

    if (countdownSec === 0) {
      this.enterLiveState(id);
      return this.getChallengeDetail(id);
    }

    const countdownEndsAt = now + countdownSec * 1000;
    this.store.updateChallenge(id, {
      status: "countdown",
      countdownEndsAt,
    });
    this.store.appendEvent(id, "countdown_started", {
      countdownSec,
      countdownEndsAt,
    });

    const countdownTimer = setTimeout(() => {
      this.enterLiveState(id);
    }, countdownSec * 1000);
    countdownTimer.unref();

    this.timers.set(id, { countdownTimer });

    const detail = this.getChallengeDetail(id);
    this.sse.broadcast(id, "challenge_update", detail);
    return detail;
  }

  enterLiveState(id: string): void {
    const c = this.store.getChallenge(id);
    if (!c) return;
    if (c.status !== "countdown" && c.status !== "open") return;

    this.clearTimers(id);

    const now = Date.now();
    const endsAt = now + c.durationSec * 1000;

    const updated = this.store.updateChallenge(id, {
      status: "live",
      startedAt: now,
      endsAt,
    });
    if (!updated) return;

    if (updated.mode === "aim-rush") {
      this.aimSessions.set(id, new AimRushSession(updated.seed, now, updated.durationSec));
    }

    this.store.appendEvent(id, "challenge_live", {
      startedAt: now,
      endsAt,
      durationSec: updated.durationSec,
    });

    const roundExpiryTimer = setTimeout(() => {
      void this.handleRoundTimeout(id);
    }, updated.durationSec * 1000 + 50);
    roundExpiryTimer.unref();

    let targetTicker: NodeJS.Timeout | undefined;
    if (updated.mode === "aim-rush") {
      targetTicker = setInterval(() => {
        const curr = this.store.getChallenge(id);
        if (!curr || curr.status !== "live") {
          this.clearTimers(id);
          return;
        }
        const session = this.aimSessions.get(id);
        if (session) {
          this.sse.broadcast(id, "targets_update", {
            challengeId: id,
            activeTargets: session.getActiveTargets(Date.now()),
            serverTime: Date.now(),
          });
        }
      }, 400);
      targetTicker.unref();
    }

    this.timers.set(id, { roundExpiryTimer, targetTicker });
    this.sse.broadcast(id, "challenge_update", this.getChallengeDetail(id));
  }

  private async handleRoundTimeout(id: string): Promise<void> {
    const c = this.store.getChallenge(id);
    if (!c || c.status !== "live") return;
    await this.resolveChallenge(
      id,
      "failed",
      `Time expired (${c.score}/${c.targetGoal}) — cancelling Hold Invoices`
    );
  }

  async recordHit(
    id: string,
    input: { targetId: string; x: number; y: number }
  ): Promise<{
    accepted: boolean;
    reason?: string;
    score: number;
    combo: number;
    maxCombo: number;
    misses: number;
    won: boolean;
    activeTargets: AimTarget[];
    challenge: ChallengeDetail;
  }> {
    const c = this.store.getChallenge(id);
    if (!c) {
      throw new AppHttpError(404, "CHALLENGE_NOT_FOUND", `Challenge "${id}" not found`);
    }
    if (c.mode !== "aim-rush") {
      throw new AppHttpError(400, "WRONG_MODE", "Target hits are only valid for aim-rush challenges");
    }
    if (c.status !== "live") {
      throw new AppHttpError(
        409,
        "NOT_LIVE",
        `Challenge is not live (current status: ${c.status})`
      );
    }

    const now = Date.now();
    if (c.endsAt !== null && now > c.endsAt) {
      await this.resolveChallenge(id, "failed", "Timer expired before target hit");
      throw new AppHttpError(409, "ROUND_EXPIRED", "Round timer has expired");
    }

    const session = this.ensureAimSession(c);
    const result = session.validateHit({
      targetId: String(input.targetId ?? ""),
      x: Number(input.x),
      y: Number(input.y),
      nowMs: now,
    });

    if (!result.accepted) {
      const updated = this.store.updateChallenge(id, {
        combo: 0,
        misses: c.misses + 1,
      })!;
      const activeTargets = session.getActiveTargets(now);
      this.sse.broadcast(id, "hit_result", {
        challengeId: id,
        accepted: false,
        reason: result.reason,
        targetId: input.targetId,
        score: updated.score,
        combo: updated.combo,
        misses: updated.misses,
        activeTargets,
      });
      return {
        accepted: false,
        reason: result.reason,
        score: updated.score,
        combo: updated.combo,
        maxCombo: updated.maxCombo,
        misses: updated.misses,
        won: false,
        activeTargets,
        challenge: this.getChallengeDetail(id),
      };
    }

    const newScore = c.score + result.points;
    const newCombo = c.combo + 1;
    const newMaxCombo = Math.max(c.maxCombo, newCombo);

    this.store.updateChallenge(id, {
      score: newScore,
      combo: newCombo,
      maxCombo: newMaxCombo,
    });

    const won = newScore >= c.targetGoal;
    const activeTargets = won ? [] : session.getActiveTargets(now);

    this.sse.broadcast(id, "hit_result", {
      challengeId: id,
      accepted: true,
      targetId: input.targetId,
      score: newScore,
      combo: newCombo,
      maxCombo: newMaxCombo,
      misses: c.misses,
      won,
      activeTargets,
    });

    if (won) {
      await this.resolveChallenge(
        id,
        "won",
        `Reached ${newScore}/${c.targetGoal} server-verified targets in Aim Rush`
      );
    } else {
      this.sse.broadcast(id, "challenge_update", this.getChallengeDetail(id));
    }

    return {
      accepted: true,
      score: newScore,
      combo: newCombo,
      maxCombo: newMaxCombo,
      misses: c.misses,
      won,
      activeTargets,
      challenge: this.getChallengeDetail(id),
    };
  }

  async submitCode(
    id: string,
    input: { code: string }
  ): Promise<{
    evaluation: CodeEvaluationResult;
    won: boolean;
    challenge: ChallengeDetail;
  }> {
    const c = this.store.getChallenge(id);
    if (!c) {
      throw new AppHttpError(404, "CHALLENGE_NOT_FOUND", `Challenge "${id}" not found`);
    }
    if (c.mode !== "code-sprint") {
      throw new AppHttpError(
        400,
        "WRONG_MODE",
        "Code submissions are only valid for code-sprint challenges"
      );
    }
    if (c.status !== "live") {
      throw new AppHttpError(
        409,
        "NOT_LIVE",
        `Challenge is not live (current status: ${c.status})`
      );
    }

    const now = Date.now();
    if (c.endsAt !== null && now > c.endsAt) {
      await this.resolveChallenge(id, "failed", "Code Sprint timer expired");
      throw new AppHttpError(409, "ROUND_EXPIRED", "Round timer has expired");
    }

    const puzzle = selectPuzzle(c.seed, c.puzzleId);
    const evaluation = evaluateCodeSubmission(puzzle, input.code);

    const bestScore = Math.max(c.score, evaluation.passedCount);
    this.store.updateChallenge(id, {
      score: bestScore,
      codeSubmissions: c.codeSubmissions + 1,
      lastCodeResult: evaluation,
    });

    this.store.appendEvent(id, "code_submitted", {
      passed: evaluation.passed,
      passedCount: evaluation.passedCount,
      totalCount: evaluation.totalCount,
      runtimeMs: evaluation.runtimeMs,
      error: evaluation.error,
    });

    this.sse.broadcast(id, "code_result", {
      challengeId: id,
      evaluation,
    });

    if (evaluation.passed) {
      await this.resolveChallenge(
        id,
        "won",
        `All ${evaluation.totalCount}/${evaluation.totalCount} Code Sprint assertions passed`
      );
    } else {
      this.sse.broadcast(id, "challenge_update", this.getChallengeDetail(id));
    }

    return {
      evaluation,
      won: evaluation.passed,
      challenge: this.getChallengeDetail(id),
    };
  }

  async castQuorumVote(
    id: string,
    input: { modName: string; verdict: "won" | "failed" }
  ): Promise<{
    quorum: QuorumTally;
    resolved: boolean;
    challenge: ChallengeDetail;
  }> {
    const c = this.store.getChallenge(id);
    if (!c) {
      throw new AppHttpError(404, "CHALLENGE_NOT_FOUND", `Challenge "${id}" not found`);
    }
    if (c.mode !== "stream-quorum") {
      throw new AppHttpError(
        400,
        "WRONG_MODE",
        "Quorum votes are only valid for stream-quorum challenges"
      );
    }
    if (c.status !== "live" && c.status !== "verifying") {
      throw new AppHttpError(
        409,
        "NOT_VOTABLE",
        `Quorum voting requires challenge to be live or verifying (current status: ${c.status})`
      );
    }

    const modName = (input.modName ?? "").trim();
    if (!modName) {
      throw new AppHttpError(400, "INVALID_INPUT", "modName is required");
    }
    if (input.verdict !== "won" && input.verdict !== "failed") {
      throw new AppHttpError(400, "INVALID_INPUT", `verdict must be "won" or "failed"`);
    }

    try {
      this.store.insertQuorumVote(id, modName, input.verdict);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes("unique")) {
        throw new AppHttpError(
          409,
          "DUPLICATE_MOD_VOTE",
          `Moderator "${modName}" has already voted on this challenge`
        );
      }
      throw err;
    }

    const quorum = tallyQuorumVotes(this.store.listQuorumVotes(id));
    this.store.updateChallenge(id, {
      score: Math.max(quorum.wonVotes, quorum.failedVotes),
    });

    this.store.appendEvent(id, "quorum_vote", {
      modName,
      verdict: input.verdict,
      wonVotes: quorum.wonVotes,
      failedVotes: quorum.failedVotes,
    });

    this.sse.broadcast(id, "quorum_vote", {
      challengeId: id,
      modName,
      verdict: input.verdict,
      quorum,
    });

    let resolved = false;
    if (quorum.decidedVerdict === "won") {
      resolved = true;
      await this.resolveChallenge(
        id,
        "won",
        `2-of-3 Moderator Quorum verified WIN (${quorum.wonVotes} won / ${quorum.failedVotes} failed)`
      );
    } else if (quorum.decidedVerdict === "failed") {
      resolved = true;
      await this.resolveChallenge(
        id,
        "failed",
        `2-of-3 Moderator Quorum verified FAIL (${quorum.failedVotes} failed / ${quorum.wonVotes} won)`
      );
    } else {
      this.sse.broadcast(id, "challenge_update", this.getChallengeDetail(id));
    }

    return {
      quorum,
      resolved,
      challenge: this.getChallengeDetail(id),
    };
  }

  async forfeitChallenge(id: string): Promise<ChallengeDetail> {
    const c = this.store.getChallenge(id);
    if (!c) {
      throw new AppHttpError(404, "CHALLENGE_NOT_FOUND", `Challenge "${id}" not found`);
    }
    if (c.status === "won" || c.status === "failed" || c.status === "cancelled") {
      throw new AppHttpError(
        409,
        "ALREADY_RESOLVED",
        `Challenge is already finalized (${c.status})`
      );
    }

    await this.resolveChallenge(id, "failed", "Creator forfeited challenge");
    return this.getChallengeDetail(id);
  }

  /**
   * Serialized, idempotent verdict & Fiber Hold Invoice resolution entrypoint.
   * Safe to invoke from gameplay, timers, forfeit, or crash-recovery watchdog.
   */
  async resolveChallenge(
    id: string,
    verdict: "won" | "failed" | "cancelled",
    reason: string
  ): Promise<void> {
    const existingLock = this.resolutionLocks.get(id);
    if (existingLock) {
      await existingLock;
      return;
    }

    const work = this.executeResolution(id, verdict, reason).finally(() => {
      this.resolutionLocks.delete(id);
    });
    this.resolutionLocks.set(id, work);
    await work;
  }

  private async executeResolution(
    id: string,
    verdict: "won" | "failed" | "cancelled",
    reason: string
  ): Promise<void> {
    this.clearTimers(id);
    this.aimSessions.delete(id);

    const c = this.store.getChallenge(id);
    if (!c) return;

    // Preserve an already-decided terminal verdict (never overwrite won <-> failed!)
    let finalVerdict: "won" | "failed" | "cancelled" = verdict;
    if (c.status === "won" || c.status === "failed" || c.status === "cancelled") {
      finalVerdict = c.status;
    } else {
      const now = Date.now();
      this.store.updateChallenge(id, {
        status: finalVerdict,
        resolvedAt: now,
        verdictReason: reason,
        fiberMode: this.fiber.getActiveMode(),
      });
      this.store.appendEvent(id, "challenge_resolved", {
        verdict: finalVerdict,
        reason,
      });
      // Immediately broadcast verdict lock BEFORE per-invoice RPC settlement finishes
      this.sse.broadcast(id, "challenge_update", this.getChallengeDetail(id));
    }

    await this.reconcileChallengePledges(id, finalVerdict);
  }

  /**
   * Concurrently settles or cancels every pending Hold Invoice for a finalized challenge,
   * broadcasting `resolution_progress` after EACH individual invoice confirms.
   */
  async reconcileChallengePledges(
    challengeId: string,
    verdict: "won" | "failed" | "cancelled"
  ): Promise<{ settledCount: number; cancelledCount: number; failedCount: number }> {
    const pledges = this.store.listPledgesForChallenge(challengeId);
    const actionable = pledges.filter((p) =>
      p.status === "held" ||
      p.status === "settling" ||
      p.status === "releasing" ||
      p.status === "reconciling"
    );

    if (actionable.length === 0) {
      return { settledCount: 0, cancelledCount: 0, failedCount: 0 };
    }

    const totalCount = actionable.length;
    let completedCount = 0;
    let settledCount = 0;
    let cancelledCount = 0;
    let failedCount = 0;
    let settledShannons = 0n;
    let releasedShannons = 0n;

    // Mark in-flight state transition in SQLite before RPC calls
    for (const p of actionable) {
      const shouldSettle = verdict === "won" && p.eligibleForPot;
      this.store.updatePledge(p.id, {
        status: shouldSettle ? "settling" : "releasing",
      });
    }
    // Let connected UIs show "settling"/"releasing" immediately.
    this.sse.broadcast(challengeId, "challenge_update", this.getChallengeDetail(challengeId));

    await Promise.allSettled(
      actionable.map(async (p) => {
        const shouldSettle = verdict === "won" && p.eligibleForPot;
        try {
          if (shouldSettle) {
            const res = await this.fiber.settleHoldInvoice(
              p.paymentHash as HexString,
              p.paymentPreimage as HexString,
              p.fiberMode
            );
            if (!res.confirmed) {
              failedCount++;
              const reconciled = this.store.updatePledge(p.id, {
                status: "reconciling",
                invoiceStatus: res.invoiceStatus,
                paymentStatus: res.paymentStatus,
                errorMessage:
                  "Settlement not yet confirmed on both Fiber nodes (awaiting Paid/Success)",
              })!;
              this.sse.broadcast(challengeId, "pledge_updated", toPublicPledge(reconciled));
              return;
            }
            const updated = this.store.updatePledge(p.id, {
              status: "paid",
              invoiceStatus: res.invoiceStatus,
              paymentStatus: res.paymentStatus,
              settlementMs: res.settlementMs,
              errorMessage: null,
              settledAt: Date.now(),
            })!;

            completedCount++;
            settledCount++;
            settledShannons += BigInt(p.amountShannons);

            this.sse.broadcast(challengeId, "pledge_updated", toPublicPledge(updated));
            this.sse.broadcast(challengeId, "resolution_progress", {
              challengeId,
              verdict,
              pledgeId: p.id,
              viewerHandle: p.viewerHandle,
              paymentHash: p.paymentHash,
              status: "paid",
              invoiceStatus: updated.invoiceStatus,
              paymentStatus: updated.paymentStatus,
              amountCkb: shannonsToCkbNumber(p.amountShannons),
              settlementMs: res.settlementMs,
              completedCount,
              totalCount,
              settledShannons: settledShannons.toString(),
              settledCkb: shannonsToCkbNumber(settledShannons),
            });
          } else {
            const res = await this.fiber.cancelHoldInvoice(
              p.paymentHash as HexString,
              p.fiberMode
            );
            if (!res.confirmed) {
              failedCount++;
              const reconciled = this.store.updatePledge(p.id, {
                status: "reconciling",
                invoiceStatus: res.invoiceStatus,
                paymentStatus: res.paymentStatus,
                errorMessage:
                  "Cancellation not yet confirmed on both Fiber nodes (awaiting Cancelled/Failed)",
              })!;
              this.sse.broadcast(challengeId, "pledge_updated", toPublicPledge(reconciled));
              return;
            }
            const updated = this.store.updatePledge(p.id, {
              status: "released",
              invoiceStatus: res.invoiceStatus,
              paymentStatus: res.paymentStatus,
              settlementMs: res.settlementMs,
              errorMessage: null,
              settledAt: Date.now(),
            })!;

            completedCount++;
            cancelledCount++;
            releasedShannons += BigInt(p.amountShannons);

            this.sse.broadcast(challengeId, "pledge_updated", toPublicPledge(updated));
            this.sse.broadcast(challengeId, "resolution_progress", {
              challengeId,
              verdict,
              pledgeId: p.id,
              viewerHandle: p.viewerHandle,
              paymentHash: p.paymentHash,
              status: "released",
              invoiceStatus: updated.invoiceStatus,
              paymentStatus: updated.paymentStatus,
              amountCkb: shannonsToCkbNumber(p.amountShannons),
              settlementMs: res.settlementMs,
              completedCount,
              totalCount,
              releasedShannons: releasedShannons.toString(),
              releasedCkb: shannonsToCkbNumber(releasedShannons),
            });
          }
        } catch (err) {
          failedCount++;
          const msg = err instanceof Error ? err.message : String(err);
          this.store.updatePledge(p.id, {
            status: "reconciling",
            errorMessage: msg,
          });
        }
      })
    );

    this.store.appendEvent(challengeId, "resolution_complete", {
      verdict,
      settledCount,
      cancelledCount,
      failedCount,
      settledCkb: shannonsToCkbNumber(settledShannons),
      releasedCkb: shannonsToCkbNumber(releasedShannons),
    });

    const finalDetail = this.getChallengeDetail(challengeId);
    this.sse.broadcast(challengeId, "resolution_complete", {
      challengeId,
      verdict,
      settledCount,
      cancelledCount,
      failedCount,
      pot: finalDetail.pot,
    });
    this.sse.broadcast(challengeId, "challenge_update", finalDetail);

    return { settledCount, cancelledCount, failedCount };
  }

  getReceipt(pledgeId: string, providedToken: string | undefined): PrivatePledgeReceipt {
    const pledge = this.store.getPledge(pledgeId);
    if (!pledge) {
      throw new AppHttpError(404, "PLEDGE_NOT_FOUND", `Pledge "${pledgeId}" not found`);
    }
    if (!providedToken || !verifyReceiptToken(pledge.receiptToken, providedToken)) {
      throw new AppHttpError(
        403,
        "INVALID_RECEIPT_TOKEN",
        "Valid private receipt token is required to view this receipt"
      );
    }
    return toPrivatePledgeReceipt(pledge);
  }

  private parsePositiveInt(
    raw: number | undefined,
    fallback: number,
    min: number,
    max: number
  ): number {
    if (raw === undefined || raw === null) return fallback;
    const n = Math.trunc(Number(raw));
    if (!Number.isFinite(n) || n < min || n > max) {
      throw new AppHttpError(
        400,
        "INVALID_INPUT",
        `Expected integer between ${min} and ${max}, got ${raw}`
      );
    }
    return n;
  }

  private parsePledgeOptions(raw: number[] | undefined, fallback: number[]): number[] {
    if (!raw) return [...fallback];
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 8) {
      throw new AppHttpError(400, "INVALID_INPUT", "pledgeOptionsCkb must be a non-empty array");
    }
    return raw.map((v) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) {
        throw new AppHttpError(400, "INVALID_INPUT", `Invalid pledge option: ${v}`);
      }
      return n;
    });
  }
}

export type { ChallengeStatus };
