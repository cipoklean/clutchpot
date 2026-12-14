import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  type ChallengeMode,
  type ChallengeStatus,
  DARE_TLV_KEY_DEC,
  DARE_TLV_KEY_HEX,
  type DarePayload,
  decodeDareCustomRecords,
  type FiberCustomRecords,
  type FiberInvoiceStatus,
  type FiberMode,
  type FiberPaymentStatus,
  formatCkb,
  type HexString,
  type PledgeStatus,
  sha256Hex,
  shannonsToCkbNumber,
} from "../fiber/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DB_PATH = path.resolve(__dirname, "../../data/clutch-pot.db");

export interface ChallengeRecord {
  id: string;
  creatorHandle: string;
  title: string;
  mode: ChallengeMode;
  status: ChallengeStatus;
  verifierLabel: string;
  targetGoal: number;
  score: number;
  combo: number;
  maxCombo: number;
  misses: number;
  durationSec: number;
  pledgeWindowSec: number;
  pledgeOptionsCkb: number[];
  seed: string;
  puzzleId: string | null;
  codeSubmissions: number;
  lastCodeResult: unknown | null;
  createdAt: number;
  openedAt: number | null;
  pledgeDeadlineAt: number | null;
  countdownEndsAt: number | null;
  startedAt: number | null;
  endsAt: number | null;
  resolvedAt: number | null;
  verdictReason: string | null;
  fiberMode: FiberMode;
}

export interface PledgeRecord {
  id: string;
  challengeId: string;
  viewerHandle: string;
  dareMessage: string;
  amountShannons: string;
  feeShannons: string;
  paymentHash: HexString;
  paymentPreimage: HexString; // SERVER-SIDE ONLY — NEVER serialized in PublicPledge
  receiptToken: string; // SERVER-SIDE ONLY — returned once at creation
  invoiceString: string;
  invoiceStatus: FiberInvoiceStatus;
  paymentStatus: FiberPaymentStatus;
  status: PledgeStatus;
  eligibleForPot: boolean;
  customRecordsJson: string;
  fiberMode: FiberMode;
  settlementMs: number | null;
  errorMessage: string | null;
  idempotencyKey: string | null;
  createdAt: number;
  updatedAt: number;
  settledAt: number | null;
}

export interface PublicPledge {
  id: string;
  challengeId: string;
  viewerHandle: string;
  dareMessage: string;
  amountShannons: string;
  amountCkb: number;
  amountDisplay: string;
  feeShannons: string;
  feeCkb: number;
  paymentHash: HexString;
  invoiceString: string;
  invoiceStatus: FiberInvoiceStatus;
  paymentStatus: FiberPaymentStatus;
  status: PledgeStatus;
  eligibleForPot: boolean;
  customRecords: FiberCustomRecords;
  customRecordsKeyDecimal: string;
  customRecordsKeyHex: string;
  decodedDare: DarePayload | null;
  fiberMode: FiberMode;
  settlementMs: number | null;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
  settledAt: number | null;
}

export interface PrivatePledgeReceipt extends PublicPledge {
  paymentPreimage: HexString | null;
  preimageRevealed: boolean;
  preimageVerification: {
    algorithm: "sha256";
    computedPaymentHash: HexString;
    matchesPaymentHash: boolean;
  } | null;
}

export interface ChallengeEventRecord {
  id: number;
  challengeId: string;
  eventType: string;
  payload: unknown;
  createdAt: number;
}

export interface QuorumVoteRecord {
  id: number;
  challengeId: string;
  modName: string;
  verdict: "won" | "failed";
  createdAt: number;
}

export function toPublicPledge(row: PledgeRecord): PublicPledge {
  let customRecords: FiberCustomRecords = {};
  try {
    customRecords = JSON.parse(row.customRecordsJson) as FiberCustomRecords;
  } catch {
    customRecords = {};
  }

  let decodedDare: DarePayload | null = null;
  try {
    decodedDare = decodeDareCustomRecords(customRecords);
  } catch {
    decodedDare = null;
  }

  return {
    id: row.id,
    challengeId: row.challengeId,
    viewerHandle: row.viewerHandle,
    dareMessage: row.dareMessage,
    amountShannons: row.amountShannons,
    amountCkb: shannonsToCkbNumber(row.amountShannons),
    amountDisplay: formatCkb(row.amountShannons),
    feeShannons: row.feeShannons,
    feeCkb: shannonsToCkbNumber(row.feeShannons),
    paymentHash: row.paymentHash,
    invoiceString: row.invoiceString,
    invoiceStatus: row.invoiceStatus,
    paymentStatus: row.paymentStatus,
    status: row.status,
    eligibleForPot: row.eligibleForPot,
    customRecords,
    customRecordsKeyDecimal: DARE_TLV_KEY_DEC,
    customRecordsKeyHex: DARE_TLV_KEY_HEX,
    decodedDare,
    fiberMode: row.fiberMode,
    settlementMs: row.settlementMs,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    settledAt: row.settledAt,
  };
}

/**
 * Private viewer receipt serializer.
 * CRITICAL PROTOCOL INVARIANT: ONLY reveals `paymentPreimage` when `status === "paid"`,
 * NEVER while `held`, `settling`, `releasing`, `released`, or any other status.
 */
export function toPrivatePledgeReceipt(row: PledgeRecord): PrivatePledgeReceipt {
  const pub = toPublicPledge(row);
  const revealed = row.status === "paid";

  if (!revealed) {
    return {
      ...pub,
      paymentPreimage: null,
      preimageRevealed: false,
      preimageVerification: null,
    };
  }

  const computedHash = sha256Hex(row.paymentPreimage);
  return {
    ...pub,
    paymentPreimage: row.paymentPreimage,
    preimageRevealed: true,
    preimageVerification: {
      algorithm: "sha256",
      computedPaymentHash: computedHash,
      matchesPaymentHash: computedHash.toLowerCase() === row.paymentHash.toLowerCase(),
    },
  };
}

export function verifyReceiptToken(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

interface ChallengeDbRow {
  id: string;
  creator_handle: string;
  title: string;
  mode: string;
  status: string;
  verifier_label: string;
  target_goal: number;
  score: number;
  combo: number;
  max_combo: number;
  misses: number;
  duration_sec: number;
  pledge_window_sec: number;
  pledge_options_ckb_json: string;
  seed: string;
  puzzle_id: string | null;
  code_submissions: number;
  last_code_result_json: string | null;
  created_at: number;
  opened_at: number | null;
  pledge_deadline_at: number | null;
  countdown_ends_at: number | null;
  started_at: number | null;
  ends_at: number | null;
  resolved_at: number | null;
  verdict_reason: string | null;
  fiber_mode: string;
}

interface PledgeDbRow {
  id: string;
  challenge_id: string;
  viewer_handle: string;
  dare_message: string;
  amount_shannons: string;
  fee_shannons: string;
  payment_hash: string;
  payment_preimage: string;
  receipt_token: string;
  invoice_string: string;
  invoice_status: string;
  payment_status: string;
  status: string;
  eligible_for_pot: number;
  custom_records_json: string;
  fiber_mode: string;
  settlement_ms: number | null;
  error_message: string | null;
  idempotency_key: string | null;
  created_at: number;
  updated_at: number;
  settled_at: number | null;
}

export class ClutchPotStore {
  readonly dbPath: string;
  private readonly db: DatabaseSync;

  constructor(dbPath: string = DEFAULT_DB_PATH) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  getRawDb(): DatabaseSync {
    return this.db;
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS challenges (
        id TEXT PRIMARY KEY,
        creator_handle TEXT NOT NULL,
        title TEXT NOT NULL,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        verifier_label TEXT NOT NULL,
        target_goal INTEGER NOT NULL,
        score INTEGER NOT NULL DEFAULT 0,
        combo INTEGER NOT NULL DEFAULT 0,
        max_combo INTEGER NOT NULL DEFAULT 0,
        misses INTEGER NOT NULL DEFAULT 0,
        duration_sec INTEGER NOT NULL,
        pledge_window_sec INTEGER NOT NULL,
        pledge_options_ckb_json TEXT NOT NULL,
        seed TEXT NOT NULL,
        puzzle_id TEXT,
        code_submissions INTEGER NOT NULL DEFAULT 0,
        last_code_result_json TEXT,
        created_at INTEGER NOT NULL,
        opened_at INTEGER,
        pledge_deadline_at INTEGER,
        countdown_ends_at INTEGER,
        started_at INTEGER,
        ends_at INTEGER,
        resolved_at INTEGER,
        verdict_reason TEXT,
        fiber_mode TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pledges (
        id TEXT PRIMARY KEY,
        challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
        viewer_handle TEXT NOT NULL,
        dare_message TEXT NOT NULL DEFAULT '',
        amount_shannons TEXT NOT NULL,
        fee_shannons TEXT NOT NULL DEFAULT '0',
        payment_hash TEXT NOT NULL UNIQUE,
        payment_preimage TEXT NOT NULL,
        receipt_token TEXT NOT NULL,
        invoice_string TEXT NOT NULL,
        invoice_status TEXT NOT NULL,
        payment_status TEXT NOT NULL,
        status TEXT NOT NULL,
        eligible_for_pot INTEGER NOT NULL DEFAULT 1,
        custom_records_json TEXT NOT NULL DEFAULT '{}',
        fiber_mode TEXT NOT NULL,
        settlement_ms INTEGER,
        error_message TEXT,
        idempotency_key TEXT UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        settled_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS challenge_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS quorum_votes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        challenge_id TEXT NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
        mod_name TEXT NOT NULL,
        verdict TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(challenge_id, mod_name)
      );

      CREATE INDEX IF NOT EXISTS idx_challenges_status ON challenges(status);
      CREATE INDEX IF NOT EXISTS idx_pledges_challenge ON pledges(challenge_id);
      CREATE INDEX IF NOT EXISTS idx_pledges_status ON pledges(status);
      CREATE INDEX IF NOT EXISTS idx_events_challenge ON challenge_events(challenge_id);
      CREATE INDEX IF NOT EXISTS idx_quorum_challenge ON quorum_votes(challenge_id);
    `);
  }

  private mapChallenge(row: ChallengeDbRow): ChallengeRecord {
    return {
      id: row.id,
      creatorHandle: row.creator_handle,
      title: row.title,
      mode: row.mode as ChallengeMode,
      status: row.status as ChallengeStatus,
      verifierLabel: row.verifier_label,
      targetGoal: row.target_goal,
      score: row.score,
      combo: row.combo,
      maxCombo: row.max_combo,
      misses: row.misses,
      durationSec: row.duration_sec,
      pledgeWindowSec: row.pledge_window_sec,
      pledgeOptionsCkb: JSON.parse(row.pledge_options_ckb_json) as number[],
      seed: row.seed,
      puzzleId: row.puzzle_id,
      codeSubmissions: row.code_submissions,
      lastCodeResult: row.last_code_result_json
        ? (JSON.parse(row.last_code_result_json) as unknown)
        : null,
      createdAt: row.created_at,
      openedAt: row.opened_at,
      pledgeDeadlineAt: row.pledge_deadline_at,
      countdownEndsAt: row.countdown_ends_at,
      startedAt: row.started_at,
      endsAt: row.ends_at,
      resolvedAt: row.resolved_at,
      verdictReason: row.verdict_reason,
      fiberMode: row.fiber_mode as FiberMode,
    };
  }

  private mapPledge(row: PledgeDbRow): PledgeRecord {
    return {
      id: row.id,
      challengeId: row.challenge_id,
      viewerHandle: row.viewer_handle,
      dareMessage: row.dare_message,
      amountShannons: row.amount_shannons,
      feeShannons: row.fee_shannons,
      paymentHash: row.payment_hash as HexString,
      paymentPreimage: row.payment_preimage as HexString,
      receiptToken: row.receipt_token,
      invoiceString: row.invoice_string,
      invoiceStatus: row.invoice_status as FiberInvoiceStatus,
      paymentStatus: row.payment_status as FiberPaymentStatus,
      status: row.status as PledgeStatus,
      eligibleForPot: row.eligible_for_pot === 1,
      customRecordsJson: row.custom_records_json,
      fiberMode: row.fiber_mode as FiberMode,
      settlementMs: row.settlement_ms,
      errorMessage: row.error_message,
      idempotencyKey: row.idempotency_key,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      settledAt: row.settled_at,
    };
  }

  // ---------- Challenges ----------

  insertChallenge(c: ChallengeRecord): ChallengeRecord {
    this.db
      .prepare(
        `INSERT INTO challenges (
          id, creator_handle, title, mode, status, verifier_label,
          target_goal, score, combo, max_combo, misses,
          duration_sec, pledge_window_sec, pledge_options_ckb_json,
          seed, puzzle_id, code_submissions, last_code_result_json,
          created_at, opened_at, pledge_deadline_at, countdown_ends_at,
          started_at, ends_at, resolved_at, verdict_reason, fiber_mode
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?, ?
        )`
      )
      .run(
        c.id,
        c.creatorHandle,
        c.title,
        c.mode,
        c.status,
        c.verifierLabel,
        c.targetGoal,
        c.score,
        c.combo,
        c.maxCombo,
        c.misses,
        c.durationSec,
        c.pledgeWindowSec,
        JSON.stringify(c.pledgeOptionsCkb),
        c.seed,
        c.puzzleId,
        c.codeSubmissions,
        c.lastCodeResult ? JSON.stringify(c.lastCodeResult) : null,
        c.createdAt,
        c.openedAt,
        c.pledgeDeadlineAt,
        c.countdownEndsAt,
        c.startedAt,
        c.endsAt,
        c.resolvedAt,
        c.verdictReason,
        c.fiberMode
      );
    return c;
  }

  getChallenge(id: string): ChallengeRecord | null {
    const row = this.db
      .prepare("SELECT * FROM challenges WHERE id = ?")
      .get(id) as ChallengeDbRow | undefined;
    return row ? this.mapChallenge(row) : null;
  }

  listChallenges(limit = 50): ChallengeRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM challenges ORDER BY created_at DESC LIMIT ?")
      .all(limit) as unknown as ChallengeDbRow[];
    return rows.map((r) => this.mapChallenge(r));
  }

  updateChallenge(
    id: string,
    patch: Partial<{
      status: ChallengeStatus;
      score: number;
      combo: number;
      maxCombo: number;
      misses: number;
      codeSubmissions: number;
      lastCodeResult: unknown | null;
      openedAt: number | null;
      pledgeDeadlineAt: number | null;
      countdownEndsAt: number | null;
      startedAt: number | null;
      endsAt: number | null;
      resolvedAt: number | null;
      verdictReason: string | null;
      fiberMode: FiberMode;
    }>
  ): ChallengeRecord | null {
    const existing = this.getChallenge(id);
    if (!existing) return null;

    const merged: ChallengeRecord = {
      ...existing,
      ...patch,
    };

    this.db
      .prepare(
        `UPDATE challenges SET
          status = ?, score = ?, combo = ?, max_combo = ?, misses = ?,
          code_submissions = ?, last_code_result_json = ?,
          opened_at = ?, pledge_deadline_at = ?, countdown_ends_at = ?,
          started_at = ?, ends_at = ?, resolved_at = ?,
          verdict_reason = ?, fiber_mode = ?
        WHERE id = ?`
      )
      .run(
        merged.status,
        merged.score,
        merged.combo,
        merged.maxCombo,
        merged.misses,
        merged.codeSubmissions,
        merged.lastCodeResult ? JSON.stringify(merged.lastCodeResult) : null,
        merged.openedAt,
        merged.pledgeDeadlineAt,
        merged.countdownEndsAt,
        merged.startedAt,
        merged.endsAt,
        merged.resolvedAt,
        merged.verdictReason,
        merged.fiberMode,
        id
      );

    return merged;
  }

  findChallengesByStatuses(statuses: ChallengeStatus[]): ChallengeRecord[] {
    if (statuses.length === 0) return [];
    const placeholders = statuses.map(() => "?").join(", ");
    const rows = this.db
      .prepare(`SELECT * FROM challenges WHERE status IN (${placeholders})`)
      .all(...statuses) as unknown as ChallengeDbRow[];
    return rows.map((r) => this.mapChallenge(r));
  }

  // ---------- Pledges ----------

  insertPledge(p: PledgeRecord): PledgeRecord {
    this.db
      .prepare(
        `INSERT INTO pledges (
          id, challenge_id, viewer_handle, dare_message,
          amount_shannons, fee_shannons, payment_hash, payment_preimage,
          receipt_token, invoice_string, invoice_status, payment_status,
          status, eligible_for_pot, custom_records_json, fiber_mode,
          settlement_ms, error_message, idempotency_key,
          created_at, updated_at, settled_at
        ) VALUES (
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?
        )`
      )
      .run(
        p.id,
        p.challengeId,
        p.viewerHandle,
        p.dareMessage,
        p.amountShannons,
        p.feeShannons,
        p.paymentHash,
        p.paymentPreimage,
        p.receiptToken,
        p.invoiceString,
        p.invoiceStatus,
        p.paymentStatus,
        p.status,
        p.eligibleForPot ? 1 : 0,
        p.customRecordsJson,
        p.fiberMode,
        p.settlementMs,
        p.errorMessage,
        p.idempotencyKey,
        p.createdAt,
        p.updatedAt,
        p.settledAt
      );
    return p;
  }

  getPledge(id: string): PledgeRecord | null {
    const row = this.db
      .prepare("SELECT * FROM pledges WHERE id = ?")
      .get(id) as PledgeDbRow | undefined;
    return row ? this.mapPledge(row) : null;
  }

  getPledgeByIdempotencyKey(key: string): PledgeRecord | null {
    const row = this.db
      .prepare("SELECT * FROM pledges WHERE idempotency_key = ?")
      .get(key) as PledgeDbRow | undefined;
    return row ? this.mapPledge(row) : null;
  }

  listPledgesForChallenge(challengeId: string): PledgeRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM pledges WHERE challenge_id = ? ORDER BY created_at ASC")
      .all(challengeId) as unknown as PledgeDbRow[];
    return rows.map((r) => this.mapPledge(r));
  }

  findActiveUnfinalizedPledges(): PledgeRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM pledges WHERE status IN ('held', 'settling', 'releasing', 'reconciling')`
      )
      .all() as unknown as PledgeDbRow[];
    return rows.map((r) => this.mapPledge(r));
  }

  updatePledge(
    id: string,
    patch: Partial<{
      invoiceStatus: FiberInvoiceStatus;
      paymentStatus: FiberPaymentStatus;
      status: PledgeStatus;
      eligibleForPot: boolean;
      settlementMs: number | null;
      errorMessage: string | null;
      settledAt: number | null;
    }>
  ): PledgeRecord | null {
    const existing = this.getPledge(id);
    if (!existing) return null;

    const now = Date.now();
    const merged: PledgeRecord = {
      ...existing,
      ...patch,
      updatedAt: now,
    };

    this.db
      .prepare(
        `UPDATE pledges SET
          invoice_status = ?, payment_status = ?, status = ?,
          eligible_for_pot = ?, settlement_ms = ?, error_message = ?,
          updated_at = ?, settled_at = ?
        WHERE id = ?`
      )
      .run(
        merged.invoiceStatus,
        merged.paymentStatus,
        merged.status,
        merged.eligibleForPot ? 1 : 0,
        merged.settlementMs,
        merged.errorMessage,
        merged.updatedAt,
        merged.settledAt,
        id
      );

    return merged;
  }

  // ---------- Challenge Events ----------

  appendEvent(challengeId: string, eventType: string, payload: unknown): ChallengeEventRecord {
    const createdAt = Date.now();
    const info = this.db
      .prepare(
        `INSERT INTO challenge_events (challenge_id, event_type, payload_json, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(challengeId, eventType, JSON.stringify(payload), createdAt);
    return {
      id: Number(info.lastInsertRowid),
      challengeId,
      eventType,
      payload,
      createdAt,
    };
  }

  listEventsForChallenge(challengeId: string, limit = 60): ChallengeEventRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, challenge_id, event_type, payload_json, created_at
         FROM challenge_events
         WHERE challenge_id = ?
         ORDER BY id DESC LIMIT ?`
      )
      .all(challengeId, limit) as unknown as Array<{
      id: number;
      challenge_id: string;
      event_type: string;
      payload_json: string;
      created_at: number;
    }>;

    return rows.reverse().map((r) => ({
      id: r.id,
      challengeId: r.challenge_id,
      eventType: r.event_type,
      payload: JSON.parse(r.payload_json) as unknown,
      createdAt: r.created_at,
    }));
  }

  // ---------- Quorum Votes ----------

  insertQuorumVote(
    challengeId: string,
    modName: string,
    verdict: "won" | "failed"
  ): QuorumVoteRecord {
    const createdAt = Date.now();
    const info = this.db
      .prepare(
        `INSERT INTO quorum_votes (challenge_id, mod_name, verdict, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(challengeId, modName, verdict, createdAt);
    return {
      id: Number(info.lastInsertRowid),
      challengeId,
      modName,
      verdict,
      createdAt,
    };
  }

  listQuorumVotes(challengeId: string): QuorumVoteRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, challenge_id, mod_name, verdict, created_at
         FROM quorum_votes
         WHERE challenge_id = ?
         ORDER BY created_at ASC`
      )
      .all(challengeId) as unknown as Array<{
      id: number;
      challenge_id: string;
      mod_name: string;
      verdict: string;
      created_at: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      challengeId: r.challenge_id,
      modName: r.mod_name,
      verdict: r.verdict as "won" | "failed",
      createdAt: r.created_at,
    }));
  }
}
