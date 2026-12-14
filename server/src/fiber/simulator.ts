import crypto from "node:crypto";
import { FiberRpcError } from "./rpc.js";
import {
  customRecordsTotalBytes,
  FIBER_CUSTOM_RECORDS_HARD_LIMIT_BYTES,
  type FiberChannel,
  type FiberCkbInvoice,
  type FiberCurrency,
  type FiberCustomRecords,
  type FiberHashAlgorithm,
  type FiberInvoiceStatus,
  type FiberNodeInfo,
  type FiberPaymentStatus,
  type FiberPeerInfo,
  formatCkb,
  fromHexBigInt,
  type GetInvoiceResult,
  type GetPaymentResult,
  type HexString,
  isValidHash256,
  type NewInvoiceParams,
  type NewInvoiceResult,
  type ParseInvoiceResult,
  type SendPaymentParams,
  sha256Hex,
  SHANNONS_PER_CKB,
  toFiberRpcCustomRecords,
  toHexU128,
  toHexU64,
} from "./types.js";

export const SIMULATED_BASE_FEE_SHANNONS = 100_000n; // 0.001 CKB
export const SIMULATED_V2_RESERVE_SHANNONS = 100n * SHANNONS_PER_CKB; // 100 CKB per side
export const SIMULATED_INITIAL_VIEWER_OUTBOUND = 400n * SHANNONS_PER_CKB; // 400 CKB spendable (500 CKB funded - 100 CKB V2 reserve)
export const SIMULATED_INITIAL_CREATOR_LOCAL = 150n * SHANNONS_PER_CKB; // 150 CKB Creator inbound/local balance
export const SIMULATED_TOTAL_FUNDING_CKB = Number(
  (SIMULATED_INITIAL_VIEWER_OUTBOUND + SIMULATED_INITIAL_CREATOR_LOCAL + 2n * SIMULATED_V2_RESERVE_SHANNONS) /
    SHANNONS_PER_CKB
); // 750 CKB total funding (400 + 150 + 200 reserves)

const CKB_TESTNET_CHAIN_HASH: HexString =
  "0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606";

const CREATOR_PUBKEY =
  "02b9c718f4d62a19d5a0134c7a92be63f1148f70e3b6a42b9d18e44c5f2e77a319";
const VIEWER_PUBKEY =
  "03e4a912c871f02b94d3861a55e2c07b49f128a63d0c95e8714ab2f063d91c52a4";
const SIM_CHANNEL_ID: HexString =
  "0x7f4c91e3a028b65d4109f23c8e74a15b6d2093f8e1a4c7b5902d6e3f8a14c201";
const SIM_CHANNEL_OUTPOINT: HexString =
  "0x9bb2a8a4bebaf793a235ba2ec87051ae0018b58736b6741df74009ca8101cb8d000000000";

interface SimulatedInvoiceRecord {
  invoiceAddress: string;
  invoice: FiberCkbInvoice;
  paymentHash: HexString;
  amountShannons: bigint;
  currency: FiberCurrency;
  description: string;
  hashAlgorithm: FiberHashAlgorithm;
  expirySec: number;
  createdAtMs: number;
  status: FiberInvoiceStatus;
  paymentPreimage: HexString | null;
  heldFeeShannons: bigint;
}

interface SimulatedPaymentRecord {
  paymentHash: HexString;
  paymentPreimage: HexString | null;
  status: FiberPaymentStatus;
  amountShannons: bigint;
  feeShannons: bigint;
  createdAtMs: number;
  lastUpdatedAtMs: number;
  failedError: string | null;
  customRecords: FiberCustomRecords | null;
}

export interface SimulatedFiberAdapterOptions {
  minLatencyMs?: number;
  maxLatencyMs?: number;
  initialViewerOutboundShannons?: bigint;
  initialCreatorLocalShannons?: bigint;
  onRpcComplete?: (event: {
    node: "creator" | "viewer";
    method: string;
    durationMs: number;
    status: "ok" | "error";
    summary: string;
    paymentHash?: HexString;
  }) => void;
}

export class SimulatedFiberAdapter {
  private readonly minLatencyMs: number;
  private readonly maxLatencyMs: number;
  private readonly initialViewerOutbound: bigint;
  private readonly initialCreatorLocal: bigint;
  private readonly onRpcComplete?: SimulatedFiberAdapterOptions["onRpcComplete"];

  private viewerLocalBalance: bigint;
  private creatorLocalBalance: bigint;
  private offeredTlcBalance: bigint = 0n;
  private totalRoutingFeesPaid: bigint = 0n;
  private readonly channelCreatedAtMs: number = Date.now() - 3_600_000;

  private readonly invoicesByHash = new Map<string, SimulatedInvoiceRecord>();
  private readonly invoicesByAddress = new Map<string, SimulatedInvoiceRecord>();
  private readonly paymentsByHash = new Map<string, SimulatedPaymentRecord>();

  constructor(options: SimulatedFiberAdapterOptions = {}) {
    this.minLatencyMs = options.minLatencyMs ?? 40;
    this.maxLatencyMs = options.maxLatencyMs ?? 110;
    this.initialViewerOutbound =
      options.initialViewerOutboundShannons ?? SIMULATED_INITIAL_VIEWER_OUTBOUND;
    this.initialCreatorLocal =
      options.initialCreatorLocalShannons ?? SIMULATED_INITIAL_CREATOR_LOCAL;
    this.viewerLocalBalance = this.initialViewerOutbound;
    this.creatorLocalBalance = this.initialCreatorLocal;
    this.onRpcComplete = options.onRpcComplete;
  }

  reset(): void {
    this.viewerLocalBalance = this.initialViewerOutbound;
    this.creatorLocalBalance = this.initialCreatorLocal;
    this.offeredTlcBalance = 0n;
    this.totalRoutingFeesPaid = 0n;
    this.invoicesByHash.clear();
    this.invoicesByAddress.clear();
    this.paymentsByHash.clear();
  }

  private async simulateLatency(): Promise<number> {
    const span = Math.max(0, this.maxLatencyMs - this.minLatencyMs);
    const delay =
      this.minLatencyMs + (span > 0 ? Math.floor(Math.random() * (span + 1)) : 0);
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    return Math.max(1, delay);
  }

  private logRpc(
    node: "creator" | "viewer",
    method: string,
    durationMs: number,
    status: "ok" | "error",
    summary: string,
    paymentHash?: HexString
  ): void {
    this.onRpcComplete?.({
      node,
      method,
      durationMs,
      status,
      summary,
      paymentHash,
    });
  }

  private isExpired(record: SimulatedInvoiceRecord): boolean {
    return Date.now() > record.createdAtMs + record.expirySec * 1000;
  }

  private effectiveInvoiceStatus(record: SimulatedInvoiceRecord): FiberInvoiceStatus {
    if (record.status === "Open" && this.isExpired(record)) {
      return "Expired";
    }
    return record.status;
  }

  private encodeSimulatedInvoiceAddress(
    currency: FiberCurrency,
    amountShannons: bigint,
    paymentHash: HexString
  ): string {
    const prefix = currency.toLowerCase();
    const tag = crypto
      .createHash("sha256")
      .update(`${currency}:${amountShannons.toString()}:${paymentHash}`)
      .digest("hex")
      .slice(0, 36);
    return `${prefix}${amountShannons.toString()}1p${paymentHash.slice(2, 26)}${tag}`;
  }

  private buildChannel(role: "creator" | "viewer"): FiberChannel {
    const isViewer = role === "viewer";
    return {
      channel_id: SIM_CHANNEL_ID,
      is_public: true,
      is_acceptor: !isViewer,
      is_one_way: false,
      channel_outpoint: SIM_CHANNEL_OUTPOINT,
      peer_id: isViewer ? "QmCreatorSimNodeV0101" : "QmViewerSimNodeV0101",
      pubkey: isViewer ? CREATOR_PUBKEY : VIEWER_PUBKEY,
      funding_udt_type_script: null,
      state: {
        state_name: "CHANNEL_READY",
        state_flags: [],
      },
      local_balance: toHexU128(isViewer ? this.viewerLocalBalance : this.creatorLocalBalance),
      offered_tlc_balance: toHexU128(isViewer ? this.offeredTlcBalance : 0n),
      remote_balance: toHexU128(isViewer ? this.creatorLocalBalance : this.viewerLocalBalance),
      received_tlc_balance: toHexU128(isViewer ? 0n : this.offeredTlcBalance),
      latest_commitment_transaction_hash:
        "0x18ef541a5a195c0ea4715a7783964b3c4be8fba6bd25542e626f91ef1673e3e4",
      created_at: toHexU64(this.channelCreatedAtMs),
      enabled: true,
      tlc_expiry_delta: toHexU64(14_400_000), // 4 hours in ms
      tlc_fee_proportional_millionths: toHexU128(1000n),
      shutdown_transaction_hash: null,
    };
  }

  getBalances() {
    return {
      viewerLocalShannons: this.viewerLocalBalance,
      creatorLocalShannons: this.creatorLocalBalance,
      offeredTlcShannons: this.offeredTlcBalance,
      v2ReservePerSideShannons: SIMULATED_V2_RESERVE_SHANNONS,
      totalRoutingFeesPaidShannons: this.totalRoutingFeesPaid,
    };
  }

  /**
   * Rehydrates a persisted SQLite held pledge into simulator memory on server restart
   * so crash-recovery settlement/cancellation runs identically to an uninterrupted run.
   */
  restoreHeldInvoice(params: {
    paymentHash: HexString;
    invoiceAddress: string;
    amountShannons: bigint;
    feeShannons: bigint;
    customRecords?: FiberCustomRecords | null;
    createdAtMs?: number;
  }): void {
    const key = params.paymentHash.toLowerCase();
    if (this.invoicesByHash.has(key)) return;

    const createdAtMs = params.createdAtMs ?? Date.now();
    const invoice: FiberCkbInvoice = {
      currency: "Fibt",
      amount: toHexU128(params.amountShannons),
      data: {
        timestamp: toHexU64(createdAtMs),
        payment_hash: params.paymentHash,
        attrs: [
          { description: "Restored Hold Invoice" },
          { hash_algorithm: "sha256" },
          { expiry_time: toHexU64(3600) },
          { payee_public_key: CREATOR_PUBKEY },
        ],
      },
    };

    const invoiceRec: SimulatedInvoiceRecord = {
      invoiceAddress: params.invoiceAddress,
      invoice,
      paymentHash: params.paymentHash,
      amountShannons: params.amountShannons,
      currency: "Fibt",
      description: "Restored Hold Invoice",
      hashAlgorithm: "sha256",
      expirySec: 3600,
      createdAtMs,
      status: "Received",
      paymentPreimage: null,
      heldFeeShannons: params.feeShannons,
    };

    const paymentRec: SimulatedPaymentRecord = {
      paymentHash: params.paymentHash,
      paymentPreimage: null,
      status: "Inflight",
      amountShannons: params.amountShannons,
      feeShannons: params.feeShannons,
      createdAtMs,
      lastUpdatedAtMs: Date.now(),
      failedError: null,
      customRecords: params.customRecords ?? null,
    };

    // Deduct pending TLC from viewer outbound balance if available
    const totalHold = params.amountShannons + params.feeShannons;
    if (this.viewerLocalBalance >= totalHold) {
      this.viewerLocalBalance -= totalHold;
    } else {
      this.viewerLocalBalance = 0n;
    }
    this.offeredTlcBalance += params.amountShannons;

    this.invoicesByHash.set(key, invoiceRec);
    this.invoicesByAddress.set(params.invoiceAddress, invoiceRec);
    this.paymentsByHash.set(key, paymentRec);
  }

  async nodeInfo(role: "creator" | "viewer"): Promise<FiberNodeInfo> {
    const durationMs = Math.max(1, Math.min(8, this.minLatencyMs));
    const isCreator = role === "creator";
    const result: FiberNodeInfo = {
      version: "v0.10.1 (simulated-fiber-protocol)",
      commit_hash: "sim-v0.10.1",
      pubkey: isCreator ? CREATOR_PUBKEY : VIEWER_PUBKEY,
      features: ["basic_mpp", "hold_invoice", "custom_records_tlv"],
      node_name: isCreator ? "clutch-pot-creator-sim" : "clutch-pot-viewer-sim",
      addresses: [
        isCreator
          ? "/ip4/127.0.0.1/tcp/8228/p2p/QmCreatorSimNodeV0101"
          : "/ip4/127.0.0.1/tcp/8230/p2p/QmViewerSimNodeV0101",
      ],
      chain_hash: CKB_TESTNET_CHAIN_HASH,
      open_channel_auto_accept_min_ckb_funding_amount: toHexU64(100n * SHANNONS_PER_CKB),
      auto_accept_channel_ckb_funding_amount: toHexU64(100n * SHANNONS_PER_CKB),
      tlc_expiry_delta: toHexU64(14_400_000),
      tlc_min_value: toHexU128(0n),
      tlc_fee_proportional_millionths: toHexU128(1000n),
      channel_count: "0x1",
      pending_channel_count: "0x0",
      peers_count: "0x1",
    };
    this.logRpc(role, "node_info", durationMs, "ok", `Fetched simulated ${role} node_info`);
    return result;
  }

  async listPeers(role: "creator" | "viewer"): Promise<{ peers: FiberPeerInfo[] }> {
    const isCreator = role === "creator";
    return {
      peers: [
        {
          pubkey: isCreator ? VIEWER_PUBKEY : CREATOR_PUBKEY,
          peer_id: isCreator ? "QmViewerSimNodeV0101" : "QmCreatorSimNodeV0101",
          address: isCreator
            ? "/ip4/127.0.0.1/tcp/8230/p2p/QmViewerSimNodeV0101"
            : "/ip4/127.0.0.1/tcp/8228/p2p/QmCreatorSimNodeV0101",
        },
      ],
    };
  }

  async listChannels(role: "creator" | "viewer"): Promise<{ channels: FiberChannel[] }> {
    return { channels: [this.buildChannel(role)] };
  }

  async newInvoice(params: NewInvoiceParams): Promise<NewInvoiceResult> {
    const durationMs = await this.simulateLatency();

    if (params.payment_hash && params.payment_preimage) {
      this.logRpc(
        "creator",
        "new_invoice",
        durationMs,
        "error",
        "Both payment_hash and payment_preimage supplied"
      );
      throw new FiberRpcError({
        message: "payment_hash and payment_preimage are mutually exclusive",
        code: -32602,
        method: "new_invoice",
        node: "creator",
      });
    }

    const amountShannons = fromHexBigInt(params.amount);
    if (amountShannons <= 0n) {
      throw new FiberRpcError({
        message: "Invoice amount must be greater than zero",
        code: -32602,
        method: "new_invoice",
        node: "creator",
      });
    }

    const hashAlgorithm: FiberHashAlgorithm = params.hash_algorithm ?? "sha256";
    let paymentHash: HexString;
    let paymentPreimage: HexString | null = null;

    if (params.payment_hash) {
      if (!isValidHash256(params.payment_hash)) {
        throw new FiberRpcError({
          message: "Invalid payment_hash format (expected 32-byte 0x hex)",
          code: -32602,
          method: "new_invoice",
          node: "creator",
        });
      }
      paymentHash = params.payment_hash;
    } else {
      const rawPreimage = params.payment_preimage
        ? params.payment_preimage
        : (`0x${crypto.randomBytes(32).toString("hex")}` as HexString);
      paymentPreimage = rawPreimage;
      paymentHash = sha256Hex(rawPreimage);
    }

    const key = paymentHash.toLowerCase();
    if (this.invoicesByHash.has(key)) {
      throw new FiberRpcError({
        message: `Invoice with payment_hash ${paymentHash} already exists`,
        code: -32000,
        method: "new_invoice",
        node: "creator",
      });
    }

    const currency: FiberCurrency = params.currency ?? "Fibt";
    const expirySec = params.expiry ? Number(fromHexBigInt(params.expiry)) : 3600;
    const createdAtMs = Date.now();
    const invoiceAddress = this.encodeSimulatedInvoiceAddress(
      currency,
      amountShannons,
      paymentHash
    );

    const invoice: FiberCkbInvoice = {
      currency,
      amount: toHexU128(amountShannons),
      data: {
        timestamp: toHexU64(createdAtMs),
        payment_hash: paymentHash,
        attrs: [
          ...(params.description ? [{ description: params.description }] : []),
          { hash_algorithm: hashAlgorithm },
          { expiry_time: toHexU64(expirySec) },
          { payee_public_key: CREATOR_PUBKEY },
        ],
      },
    };

    const record: SimulatedInvoiceRecord = {
      invoiceAddress,
      invoice,
      paymentHash,
      amountShannons,
      currency,
      description: params.description ?? "",
      hashAlgorithm,
      expirySec,
      createdAtMs,
      status: "Open",
      paymentPreimage,
      heldFeeShannons: 0n,
    };

    this.invoicesByHash.set(key, record);
    this.invoicesByAddress.set(invoiceAddress, record);

    this.logRpc(
      "creator",
      "new_invoice",
      durationMs,
      "ok",
      `Hold Invoice created for ${formatCkb(amountShannons)} CKB (${paymentPreimage ? "standard" : "hold/no-preimage"})`,
      paymentHash
    );

    return {
      invoice_address: invoiceAddress,
      invoice,
    };
  }

  async parseInvoice(invoiceAddress: string): Promise<ParseInvoiceResult> {
    const durationMs = Math.max(1, Math.round(this.minLatencyMs / 4));
    const rec = this.invoicesByAddress.get(invoiceAddress);
    if (!rec) {
      this.logRpc("viewer", "parse_invoice", durationMs, "error", "Unknown invoice address");
      throw new FiberRpcError({
        message: "Failed to parse invoice",
        code: -32602,
        method: "parse_invoice",
        node: "viewer",
      });
    }
    this.logRpc(
      "viewer",
      "parse_invoice",
      durationMs,
      "ok",
      `Parsed invoice (${formatCkb(rec.amountShannons)} CKB)`,
      rec.paymentHash
    );
    return { invoice: rec.invoice };
  }

  async getInvoice(paymentHash: HexString): Promise<GetInvoiceResult> {
    const durationMs = Math.max(1, Math.round(this.minLatencyMs / 4));
    const rec = this.invoicesByHash.get(paymentHash.toLowerCase());
    if (!rec) {
      this.logRpc("creator", "get_invoice", durationMs, "error", "Invoice not found", paymentHash);
      throw new FiberRpcError({
        message: "invoice not found",
        code: -32000,
        method: "get_invoice",
        node: "creator",
        data: paymentHash,
      });
    }
    const status = this.effectiveInvoiceStatus(rec);
    this.logRpc(
      "creator",
      "get_invoice",
      durationMs,
      "ok",
      `Invoice status=${status}`,
      paymentHash
    );
    return {
      invoice_address: rec.invoiceAddress,
      invoice: rec.invoice,
      status,
    };
  }

  async sendPayment(params: SendPaymentParams): Promise<GetPaymentResult> {
    const durationMs = await this.simulateLatency();

    // Validate custom_records against Fiber's 2,048-byte limit
    if (params.custom_records) {
      const normalized = toFiberRpcCustomRecords(params.custom_records);
      const byteSize = customRecordsTotalBytes(normalized);
      if (byteSize > FIBER_CUSTOM_RECORDS_HARD_LIMIT_BYTES) {
        this.logRpc(
          "viewer",
          "send_payment",
          durationMs,
          "error",
          `custom_records size ${byteSize} exceeds 2048 bytes`
        );
        throw new FiberRpcError({
          message: `custom_records total size ${byteSize} bytes exceeds 2048-byte Fiber limit`,
          code: -32602,
          method: "send_payment",
          node: "viewer",
        });
      }
    }

    let targetInvoice: SimulatedInvoiceRecord | undefined;
    let amountShannons: bigint;
    let paymentHash: HexString;

    if (params.invoice) {
      targetInvoice = this.invoicesByAddress.get(params.invoice);
      if (!targetInvoice) {
        this.logRpc("viewer", "send_payment", durationMs, "error", "Invoice not found");
        throw new FiberRpcError({
          message: "Invoice not found or unparsable",
          code: -32602,
          method: "send_payment",
          node: "viewer",
        });
      }
      amountShannons = targetInvoice.amountShannons;
      paymentHash = targetInvoice.paymentHash;
    } else {
      amountShannons = fromHexBigInt(params.amount);
      paymentHash =
        params.payment_hash ?? (`0x${crypto.randomBytes(32).toString("hex")}` as HexString);
    }

    if (amountShannons <= 0n) {
      throw new FiberRpcError({
        message: "Payment amount must be greater than zero",
        code: -32602,
        method: "send_payment",
        node: "viewer",
      });
    }

    const feeShannons = SIMULATED_BASE_FEE_SHANNONS;
    const totalRequired = amountShannons + feeShannons;
    const now = Date.now();

    if (this.viewerLocalBalance < totalRequired) {
      const msg = `Insufficient outbound channel liquidity: need ${formatCkb(totalRequired)} CKB (incl. ${formatCkb(feeShannons)} CKB fee), available ${formatCkb(this.viewerLocalBalance)} CKB`;
      this.logRpc(
        "viewer",
        "send_payment",
        durationMs,
        "error",
        params.dry_run ? `dry_run rejected: ${msg}` : msg,
        paymentHash
      );
      throw new FiberRpcError({
        message: msg,
        code: -32000,
        method: "send_payment",
        node: "viewer",
      });
    }

    // Dry-run returns valid route & fee estimation without mutating balances or TLCs
    if (params.dry_run) {
      this.logRpc(
        "viewer",
        "send_payment",
        durationMs,
        "ok",
        `dry_run OK: ${formatCkb(amountShannons)} CKB + ${formatCkb(feeShannons)} CKB fee`,
        paymentHash
      );
      return {
        payment_hash: paymentHash,
        payment_preimage: null,
        status: "Created",
        created_at: toHexU64(now),
        last_updated_at: toHexU64(now),
        failed_error: null,
        fee: toHexU128(feeShannons),
        custom_records: toFiberRpcCustomRecords(params.custom_records) ?? null,
      };
    }

    if (!targetInvoice) {
      throw new FiberRpcError({
        message: "Non-dry-run payment requires a valid Hold Invoice",
        code: -32602,
        method: "send_payment",
        node: "viewer",
      });
    }

    const invStatus = this.effectiveInvoiceStatus(targetInvoice);
    if (invStatus !== "Open") {
      throw new FiberRpcError({
        message: `Cannot pay invoice in status ${invStatus}`,
        code: -32000,
        method: "send_payment",
        node: "viewer",
      });
    }

    // Lock pending TLC on Viewer <-> Creator channel!
    this.viewerLocalBalance -= totalRequired;
    this.offeredTlcBalance += amountShannons;
    targetInvoice.heldFeeShannons = feeShannons;

    const wireCustomRecords = toFiberRpcCustomRecords(params.custom_records) ?? null;

    if (targetInvoice.paymentPreimage) {
      // Standard (non-hold) invoice settles immediately
      targetInvoice.status = "Paid";
      this.offeredTlcBalance -= amountShannons;
      this.creatorLocalBalance += amountShannons;
      this.totalRoutingFeesPaid += feeShannons;

      const paymentRec: SimulatedPaymentRecord = {
        paymentHash,
        paymentPreimage: targetInvoice.paymentPreimage,
        status: "Success",
        amountShannons,
        feeShannons,
        createdAtMs: now,
        lastUpdatedAtMs: now,
        failedError: null,
        customRecords: wireCustomRecords,
      };
      this.paymentsByHash.set(paymentHash.toLowerCase(), paymentRec);
      this.logRpc(
        "viewer",
        "send_payment",
        durationMs,
        "ok",
        `Standard payment settled (${formatCkb(amountShannons)} CKB)`,
        paymentHash
      );
      return this.formatPayment(paymentRec);
    }

    // Hold Invoice: TLC is accepted & HELD (`Received` on Creator, `Inflight` on Viewer)
    targetInvoice.status = "Received";
    const paymentRec: SimulatedPaymentRecord = {
      paymentHash,
      paymentPreimage: null,
      status: "Inflight",
      amountShannons,
      feeShannons,
      createdAtMs: now,
      lastUpdatedAtMs: now,
      failedError: null,
      customRecords: wireCustomRecords,
    };
    this.paymentsByHash.set(paymentHash.toLowerCase(), paymentRec);

    this.logRpc(
      "viewer",
      "send_payment",
      durationMs,
      "ok",
      `Hold TLC locked (${formatCkb(amountShannons)} CKB, fee ${formatCkb(feeShannons)} CKB -> Inflight/Received)`,
      paymentHash
    );
    return this.formatPayment(paymentRec);
  }

  /**
   * Matches `nervosnetwork/fiber v0.10.1` `network.rs` lines 4860-4955:
   * - Rejects unknown invoice
   * - Rejects if invoice status is not `Received`
   * - Validates SHA-256(payment_preimage) === payment_hash strictly
   */
  async settleInvoice(
    paymentHash: HexString,
    paymentPreimage: HexString
  ): Promise<Record<string, never>> {
    const durationMs = await this.simulateLatency();
    const key = paymentHash.toLowerCase();
    const rec = this.invoicesByHash.get(key);

    if (!rec) {
      this.logRpc(
        "creator",
        "settle_invoice",
        durationMs,
        "error",
        "invoice not found",
        paymentHash
      );
      throw new FiberRpcError({
        message: "invoice not found",
        code: -32000,
        method: "settle_invoice",
        node: "creator",
        data: paymentHash,
      });
    }

    const currentStatus = this.effectiveInvoiceStatus(rec);
    if (currentStatus !== "Received") {
      const msg = `Cannot settle invoice in status ${currentStatus} (must be Received)`;
      this.logRpc("creator", "settle_invoice", durationMs, "error", msg, paymentHash);
      throw new FiberRpcError({
        message: msg,
        code: -32000,
        method: "settle_invoice",
        node: "creator",
        data: paymentHash,
      });
    }

    if (!isValidHash256(paymentPreimage)) {
      const msg = "Invalid payment_preimage format";
      this.logRpc("creator", "settle_invoice", durationMs, "error", msg, paymentHash);
      throw new FiberRpcError({
        message: msg,
        code: -32602,
        method: "settle_invoice",
        node: "creator",
      });
    }

    const computedHash = sha256Hex(paymentPreimage);
    if (computedHash.toLowerCase() !== key) {
      const msg = `Preimage hash mismatch: SHA-256(preimage)=${computedHash} !== ${paymentHash}`;
      this.logRpc("creator", "settle_invoice", durationMs, "error", msg, paymentHash);
      throw new FiberRpcError({
        message: msg,
        code: -32000,
        method: "settle_invoice",
        node: "creator",
      });
    }

    // Atomic state update: release pending TLC into Creator's channel balance!
    rec.paymentPreimage = paymentPreimage;
    rec.status = "Paid";
    this.offeredTlcBalance =
      this.offeredTlcBalance >= rec.amountShannons
        ? this.offeredTlcBalance - rec.amountShannons
        : 0n;
    this.creatorLocalBalance += rec.amountShannons;
    this.totalRoutingFeesPaid += rec.heldFeeShannons;

    const paymentRec = this.paymentsByHash.get(key);
    if (paymentRec) {
      paymentRec.status = "Success";
      paymentRec.paymentPreimage = paymentPreimage;
      paymentRec.lastUpdatedAtMs = Date.now();
    }

    this.logRpc(
      "creator",
      "settle_invoice",
      durationMs,
      "ok",
      `Settled ${formatCkb(rec.amountShannons)} CKB via SHA-256 preimage -> Paid`,
      paymentHash
    );
    return {};
  }

  /**
   * Matches `nervosnetwork/fiber v0.10.1` `network.rs` lines 4860-4955:
   * - Rejects unknown invoice
   * - Rejects if invoice is already `Paid` or `Cancelled`
   * - Rejects if a `payment_preimage` is already stored on the invoice
   * - Releases pending TLC back to Viewer's outbound balance when cancelling a `Received` hold invoice
   */
  async cancelInvoice(paymentHash: HexString): Promise<GetInvoiceResult> {
    const durationMs = await this.simulateLatency();
    const key = paymentHash.toLowerCase();
    const rec = this.invoicesByHash.get(key);

    if (!rec) {
      this.logRpc(
        "creator",
        "cancel_invoice",
        durationMs,
        "error",
        "invoice not found",
        paymentHash
      );
      throw new FiberRpcError({
        message: "invoice not found",
        code: -32000,
        method: "cancel_invoice",
        node: "creator",
        data: paymentHash,
      });
    }

    const currentStatus = this.effectiveInvoiceStatus(rec);
    if (currentStatus === "Paid" || currentStatus === "Cancelled") {
      const msg = `invoice can not be canceled, current status: ${currentStatus}`;
      this.logRpc("creator", "cancel_invoice", durationMs, "error", msg, paymentHash);
      throw new FiberRpcError({
        message: msg,
        code: -32000,
        method: "cancel_invoice",
        node: "creator",
        data: paymentHash,
      });
    }

    if (rec.paymentPreimage !== null) {
      const msg = "invoice can not be canceled because payment preimage already exists";
      this.logRpc("creator", "cancel_invoice", durationMs, "error", msg, paymentHash);
      throw new FiberRpcError({
        message: msg,
        code: -32000,
        method: "cancel_invoice",
        node: "creator",
        data: paymentHash,
      });
    }

    const wasHeld = currentStatus === "Received";
    rec.status = "Cancelled";

    if (wasHeld) {
      this.offeredTlcBalance =
        this.offeredTlcBalance >= rec.amountShannons
          ? this.offeredTlcBalance - rec.amountShannons
          : 0n;
      // Restore full amount + fee back to Viewer's outbound liquidity!
      this.viewerLocalBalance += rec.amountShannons + rec.heldFeeShannons;

      const paymentRec = this.paymentsByHash.get(key);
      if (paymentRec) {
        paymentRec.status = "Failed";
        paymentRec.failedError = "Hold invoice cancelled by recipient";
        paymentRec.lastUpdatedAtMs = Date.now();
      }
    }

    this.logRpc(
      "creator",
      "cancel_invoice",
      durationMs,
      "ok",
      wasHeld
        ? `Cancelled Hold Invoice & restored ${formatCkb(rec.amountShannons + rec.heldFeeShannons)} CKB to Viewer`
        : "Cancelled Open invoice",
      paymentHash
    );

    return {
      invoice_address: rec.invoiceAddress,
      invoice: rec.invoice,
      status: "Cancelled",
    };
  }

  async getPayment(paymentHash: HexString): Promise<GetPaymentResult> {
    const durationMs = Math.max(1, Math.round(this.minLatencyMs / 4));
    const rec = this.paymentsByHash.get(paymentHash.toLowerCase());
    if (!rec) {
      this.logRpc("viewer", "get_payment", durationMs, "error", "payment not found", paymentHash);
      throw new FiberRpcError({
        message: "payment not found",
        code: -32000,
        method: "get_payment",
        node: "viewer",
        data: paymentHash,
      });
    }
    this.logRpc(
      "viewer",
      "get_payment",
      durationMs,
      "ok",
      `Payment status=${rec.status}`,
      paymentHash
    );
    return this.formatPayment(rec);
  }

  private formatPayment(rec: SimulatedPaymentRecord): GetPaymentResult {
    return {
      payment_hash: rec.paymentHash,
      payment_preimage: rec.paymentPreimage,
      status: rec.status,
      created_at: toHexU64(rec.createdAtMs),
      last_updated_at: toHexU64(rec.lastUpdatedAtMs),
      failed_error: rec.failedError,
      fee: toHexU128(rec.feeShannons),
      custom_records: rec.customRecords,
    };
  }
}
