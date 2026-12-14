import crypto from "node:crypto";

export type Asset = "CKB";
export type HexString = `0x${string}`;

export const SHANNONS_PER_CKB = 100_000_000n;
export const DARE_TLV_TYPE_ID = 4097; // 0x1001
export const DARE_TLV_KEY_DEC = "4097";
export const DARE_TLV_KEY_HEX = "0x1001";
export const DARE_TLV_MAX_BYTES = 1800; // Strictly below Fiber's 2,048-byte custom_records limit
export const FIBER_CUSTOM_RECORDS_HARD_LIMIT_BYTES = 2048;

export type FiberMode = "live-fiber-testnet" | "simulated-fiber-protocol";
export type FiberModeRequest = FiberMode | "auto";

export type ChallengeMode = "aim-rush" | "code-sprint" | "stream-quorum";

export type ChallengeStatus =
  | "draft"
  | "open"
  | "countdown"
  | "live"
  | "verifying"
  | "won"
  | "failed"
  | "cancelled";

export type PledgeStatus =
  | "checking"
  | "inflight"
  | "held"
  | "settling"
  | "paid"
  | "releasing"
  | "released"
  | "failed"
  | "reconciling";

export type FiberCurrency = "Fibb" | "Fibt" | "Fibd";
export type FiberHashAlgorithm = "ckb_hash" | "sha256";
export type FiberInvoiceStatus = "Open" | "Received" | "Paid" | "Cancelled" | "Expired";
export type FiberPaymentStatus = "Created" | "Inflight" | "Success" | "Failed";

export type FiberChannelStateName =
  | "NEGOTIATING_FUNDING"
  | "COLLABORATING_FUNDING_TX"
  | "SIGNING_COMMITMENT"
  | "AWAITING_TX_SIGNATURES"
  | "AWAITING_CHANNEL_READY"
  | "CHANNEL_READY"
  | "ChannelReady"
  | "SHUTTING_DOWN"
  | "ShuttingDown"
  | "CLOSED"
  | "Closed";

export function isChannelReadyState(stateName: string | undefined | null): boolean {
  return stateName === "ChannelReady" || stateName === "CHANNEL_READY";
}

export function isChannelClosedState(stateName: string | undefined | null): boolean {
  return stateName === "Closed" || stateName === "CLOSED";
}

export interface DarePayload {
  viewerHandle: string;
  dareMessage: string;
  challengeId: string;
}

export type FiberCustomRecords = Record<string, HexString>;

export interface FiberNodeInfo {
  version: string;
  commit_hash: string;
  pubkey: string;
  features?: string[];
  node_name: string | null;
  addresses: string[];
  chain_hash: HexString;
  open_channel_auto_accept_min_ckb_funding_amount?: HexString;
  auto_accept_channel_ckb_funding_amount?: HexString;
  tlc_expiry_delta?: HexString;
  tlc_min_value?: HexString;
  tlc_fee_proportional_millionths?: HexString;
  channel_count?: HexString;
  pending_channel_count?: HexString;
  peers_count?: HexString;
}

export interface FiberPeerInfo {
  pubkey: string;
  peer_id?: string;
  address: string;
}

export interface FiberChannelState {
  state_name: FiberChannelStateName | string;
  state_flags: string[];
}

export interface FiberChannel {
  channel_id: HexString;
  is_public: boolean;
  is_acceptor?: boolean;
  is_one_way?: boolean;
  channel_outpoint: HexString | null;
  peer_id?: string;
  pubkey?: string;
  funding_udt_type_script: unknown | null;
  state: FiberChannelState;
  local_balance: HexString;
  offered_tlc_balance: HexString;
  remote_balance: HexString;
  received_tlc_balance: HexString;
  latest_commitment_transaction_hash?: HexString | null;
  created_at: HexString;
  enabled: boolean;
  tlc_expiry_delta: HexString;
  tlc_fee_proportional_millionths: HexString;
  shutdown_transaction_hash?: HexString | null;
}

export interface FiberInvoiceData {
  timestamp: HexString;
  payment_hash: HexString;
  attrs: Array<Record<string, unknown>>;
}

export interface FiberCkbInvoice {
  currency: FiberCurrency;
  amount: HexString;
  signature?: string | null;
  data: FiberInvoiceData;
}

export interface NewInvoiceParams {
  amount: HexString;
  currency: FiberCurrency;
  description?: string;
  payment_hash?: HexString;
  payment_preimage?: HexString;
  expiry?: HexString;
  fallback_address?: string;
  final_expiry_delta?: HexString;
  udt_type_script?: unknown;
  hash_algorithm?: FiberHashAlgorithm;
  allow_mpp?: boolean;
  allow_trampoline_routing?: boolean;
}

export interface NewInvoiceResult {
  invoice_address: string;
  invoice: FiberCkbInvoice;
}

export interface GetInvoiceResult {
  invoice_address: string;
  invoice: FiberCkbInvoice;
  status: FiberInvoiceStatus;
}

export interface ParseInvoiceResult {
  invoice: FiberCkbInvoice;
}

export interface SendPaymentParams {
  target_pubkey?: string;
  amount?: HexString;
  payment_hash?: HexString;
  final_tlc_expiry_delta?: HexString;
  tlc_expiry_limit?: HexString;
  invoice?: string;
  timeout?: HexString;
  max_fee_amount?: HexString;
  max_fee_rate?: HexString;
  max_parts?: HexString;
  keysend?: boolean;
  udt_type_script?: unknown;
  allow_self_payment?: boolean;
  custom_records?: FiberCustomRecords;
  dry_run?: boolean;
}

export interface GetPaymentResult {
  payment_hash: HexString;
  payment_preimage?: HexString | null;
  status: FiberPaymentStatus;
  created_at: HexString;
  last_updated_at: HexString;
  failed_error: string | null;
  fee: HexString;
  custom_records?: FiberCustomRecords | null;
}

export interface FiberRpcEventLog {
  id: string;
  timestamp: number;
  node: "creator" | "viewer";
  method: string;
  mode: FiberMode;
  durationMs: number;
  status: "ok" | "error";
  summary: string;
  paymentHash?: HexString;
}

// ---------- Precision & Hex Helpers ----------

export function toHexU64(value: bigint | number): HexString {
  const bi = typeof value === "bigint" ? value : BigInt(Math.trunc(value));
  if (bi < 0n) {
    throw new Error(`Expected non-negative u64 value, got ${bi.toString()}`);
  }
  return `0x${bi.toString(16)}`;
}

export function toHexU128(value: bigint | number): HexString {
  const bi = typeof value === "bigint" ? value : BigInt(Math.trunc(value));
  if (bi < 0n) {
    throw new Error(`Expected non-negative u128 value, got ${bi.toString()}`);
  }
  return `0x${bi.toString(16)}`;
}

export function fromHexBigInt(hex: string | undefined | null): bigint {
  if (!hex) return 0n;
  const trimmed = hex.trim();
  if (!trimmed.startsWith("0x") && !trimmed.startsWith("0X")) {
    return BigInt(trimmed);
  }
  return BigInt(trimmed);
}

/**
 * Converts a CKB amount (number or decimal string, up to 8 decimal places)
 * into exact shannons (1 CKB = 100_000_000n shannons) with zero float drift.
 */
export function ckbToShannons(amountCkb: number | string): bigint {
  const raw = typeof amountCkb === "number" ? amountCkb.toFixed(8) : amountCkb.trim();
  if (!/^\d+(\.\d+)?$/.test(raw)) {
    throw new Error(`Invalid CKB amount: "${amountCkb}"`);
  }
  const [wholePart, fracPart = ""] = raw.split(".");
  if (fracPart.length > 8) {
    throw new Error(`CKB precision cannot exceed 8 decimal places: "${amountCkb}"`);
  }
  const paddedFrac = fracPart.padEnd(8, "0");
  const shannons = BigInt(wholePart) * SHANNONS_PER_CKB + BigInt(paddedFrac);
  return shannons;
}

export function shannonsToCkbNumber(shannons: bigint | string): number {
  const bi = typeof shannons === "bigint" ? shannons : BigInt(shannons);
  return Number(bi) / Number(SHANNONS_PER_CKB);
}

export function formatCkb(shannons: bigint | string): string {
  const bi = typeof shannons === "bigint" ? shannons : BigInt(shannons);
  const negative = bi < 0n;
  const abs = negative ? -bi : bi;
  const whole = abs / SHANNONS_PER_CKB;
  const frac = abs % SHANNONS_PER_CKB;
  if (frac === 0n) {
    return `${negative ? "-" : ""}${whole.toString()}`;
  }
  const fracStr = frac.toString().padStart(8, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.toString()}.${fracStr}`;
}

export function isValidHash256(value: string): value is HexString {
  return /^0x[0-9a-fA-F]{64}$/.test(value);
}

export function sha256Hex(preimageHex: HexString): HexString {
  if (!isValidHash256(preimageHex)) {
    throw new Error(`Invalid 32-byte preimage hex: ${preimageHex}`);
  }
  const rawBytes = Buffer.from(preimageHex.slice(2), "hex");
  const digest = crypto.createHash("sha256").update(rawBytes).digest("hex");
  return `0x${digest}`;
}

export function generatePreimageAndHash(): {
  paymentPreimage: HexString;
  paymentHash: HexString;
} {
  const raw = crypto.randomBytes(32);
  const paymentPreimage: HexString = `0x${raw.toString("hex")}`;
  const paymentHash = sha256Hex(paymentPreimage);
  return { paymentPreimage, paymentHash };
}

// ---------- TLV Custom Records Helpers ----------

export interface EncodedDareRecords {
  customRecords: FiberCustomRecords;
  rpcCustomRecords: FiberCustomRecords;
  byteLength: number;
}

/**
 * Encodes `{ viewerHandle, dareMessage, challengeId }` as UTF-8 hex under key `"4097"` (`0x1001`).
 * Strictly validates byte length <= 1800 bytes (well inside Fiber's 2,048-byte limit).
 */
export function encodeDareCustomRecords(payload: DarePayload): EncodedDareRecords {
  const normalized: DarePayload = {
    viewerHandle: payload.viewerHandle.trim(),
    dareMessage: payload.dareMessage.trim(),
    challengeId: payload.challengeId.trim(),
  };

  if (!normalized.viewerHandle) {
    throw new Error("viewerHandle is required for TLV custom records");
  }
  if (!normalized.challengeId) {
    throw new Error("challengeId is required for TLV custom records");
  }

  const json = JSON.stringify(normalized);
  const utf8Buf = Buffer.from(json, "utf8");
  if (utf8Buf.byteLength > DARE_TLV_MAX_BYTES) {
    throw new Error(
      `TLV custom_records payload is ${utf8Buf.byteLength} bytes, exceeding the ${DARE_TLV_MAX_BYTES}-byte limit (Fiber cap: ${FIBER_CUSTOM_RECORDS_HARD_LIMIT_BYTES} bytes)`
    );
  }

  const hexValue: HexString = `0x${utf8Buf.toString("hex")}`;
  return {
    customRecords: { [DARE_TLV_KEY_DEC]: hexValue },
    rpcCustomRecords: { [DARE_TLV_KEY_HEX]: hexValue },
    byteLength: utf8Buf.byteLength,
  };
}

/**
 * Normalizes custom record keys (decimal like `"4097"` or hex like `"0x1001"`)
 * into Fiber v0.10.1 RPC `U32Hex` wire format (`"0x1001"`).
 */
export function toFiberRpcCustomRecords(
  records: FiberCustomRecords | undefined
): FiberCustomRecords | undefined {
  if (!records) return undefined;
  const out: FiberCustomRecords = {};
  for (const [key, val] of Object.entries(records)) {
    let keyNum: number;
    if (key.startsWith("0x") || key.startsWith("0X")) {
      keyNum = Number.parseInt(key.slice(2), 16);
    } else {
      keyNum = Number.parseInt(key, 10);
    }
    if (!Number.isInteger(keyNum) || keyNum < 0 || keyNum > 65535) {
      throw new Error(`Invalid Fiber custom_records key "${key}" (must be u32 in 0..65535)`);
    }
    const hexKey = `0x${keyNum.toString(16)}`;
    out[hexKey] = val;
  }
  return out;
}

/**
 * Computes total byte length of all values in a Fiber custom_records map.
 */
export function customRecordsTotalBytes(records: FiberCustomRecords | undefined): number {
  if (!records) return 0;
  let total = 0;
  for (const val of Object.values(records)) {
    if (!val.startsWith("0x") || val.length % 2 !== 0) {
      throw new Error(`Invalid hex value in custom_records: ${val}`);
    }
    total += (val.length - 2) / 2;
  }
  return total;
}

/**
 * Decodes `{ viewerHandle, dareMessage, challengeId }` back from key `"4097"` or `"0x1001"`.
 */
export function decodeDareCustomRecords(
  records: FiberCustomRecords | null | undefined
): DarePayload | null {
  if (!records) return null;

  let hexValue: HexString | undefined;
  for (const [key, value] of Object.entries(records)) {
    const parsedKey =
      key.startsWith("0x") || key.startsWith("0X")
        ? Number.parseInt(key.slice(2), 16)
        : Number.parseInt(key, 10);
    if (parsedKey === DARE_TLV_TYPE_ID) {
      hexValue = value;
      break;
    }
  }

  if (!hexValue || !hexValue.startsWith("0x")) return null;
  const buf = Buffer.from(hexValue.slice(2), "hex");
  if (buf.byteLength > FIBER_CUSTOM_RECORDS_HARD_LIMIT_BYTES) {
    throw new Error("TLV custom_records payload exceeds Fiber 2048-byte limit");
  }

  const parsed = JSON.parse(buf.toString("utf8")) as Partial<DarePayload>;
  if (
    typeof parsed.viewerHandle !== "string" ||
    typeof parsed.dareMessage !== "string" ||
    typeof parsed.challengeId !== "string"
  ) {
    throw new Error("Malformed TLV dare payload");
  }

  return {
    viewerHandle: parsed.viewerHandle,
    dareMessage: parsed.dareMessage,
    challengeId: parsed.challengeId,
  };
}
