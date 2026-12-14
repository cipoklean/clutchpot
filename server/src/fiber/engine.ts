import crypto from "node:crypto";
import { FiberRpcClient } from "./rpc.js";
import {
  SIMULATED_BASE_FEE_SHANNONS,
  SIMULATED_TOTAL_FUNDING_CKB,
  SIMULATED_V2_RESERVE_SHANNONS,
  SimulatedFiberAdapter,
  type SimulatedFiberAdapterOptions,
} from "./simulator.js";
import {
  encodeDareCustomRecords,
  type FiberChannel,
  type FiberCustomRecords,
  type FiberInvoiceStatus,
  type FiberMode,
  type FiberModeRequest,
  type FiberNodeInfo,
  type FiberPaymentStatus,
  type FiberRpcEventLog,
  formatCkb,
  fromHexBigInt,
  generatePreimageAndHash,
  type HexString,
  isChannelClosedState,
  isChannelReadyState,
  shannonsToCkbNumber,
  toHexU128,
  toHexU64,
} from "./types.js";

export interface FiberEngineOptions {
  creatorRpcUrl?: string;
  viewerRpcUrl?: string;
  creatorAuthToken?: string;
  viewerAuthToken?: string;
  initialMode?: FiberModeRequest;
  probeTimeoutMs?: number;
  skipLiveProbe?: boolean;
  simulatorOptions?: SimulatedFiberAdapterOptions;
}

export interface NodeInspectorSummary {
  role: "creator" | "viewer";
  rpcUrl: string;
  reachable: boolean;
  liveModeActive: boolean;
  version: string | null;
  nodeName: string | null;
  pubkey: string | null;
  peerCount: number;
  channels: FiberChannel[];
  localBalanceShannons: string;
  localBalanceCkb: number;
  remoteBalanceShannons: string;
  remoteBalanceCkb: number;
  offeredTlcShannons: string;
  offeredTlcCkb: number;
  receivedTlcShannons: string;
  receivedTlcCkb: number;
  v2ReserveCkb: number;
  error: string | null;
}

export interface FiberInspectorSnapshot {
  mode: FiberMode;
  requestedMode: FiberModeRequest;
  fallbackReason: string | null;
  liveNodesDetected: boolean;
  liveChannelReady: boolean;
  creator: NodeInspectorSummary;
  viewer: NodeInspectorSummary;
  channelSummary: {
    channelId: string | null;
    state: string;
    totalFundingCkb: number;
    v2ReservePerSideCkb: number;
    viewerAvailableCkb: number;
    viewerPendingHoldCkb: number;
    creatorBalanceCkb: number;
    estimatedBaseFeeCkb: number;
  };
  recentRpcEvents: FiberRpcEventLog[];
}

export interface DryRunResult {
  ok: boolean;
  mode: FiberMode;
  amountShannons: string;
  amountCkb: number;
  estimatedFeeShannons: string;
  estimatedFeeCkb: number;
  totalRequiredShannons: string;
  totalRequiredCkb: number;
  availableOutboundShannons: string;
  availableOutboundCkb: number;
  customRecords: FiberCustomRecords;
  customRecordsBytes: number;
  error?: string;
}

export interface HoldPledgeExecutionResult {
  paymentPreimage: HexString;
  paymentHash: HexString;
  invoiceAddress: string;
  invoiceStatus: FiberInvoiceStatus;
  paymentStatus: FiberPaymentStatus;
  feeShannons: bigint;
  settlementMs: number;
  mode: FiberMode;
}

export interface FinalizeHoldResult {
  alreadyFinal: boolean;
  confirmed: boolean;
  invoiceStatus: FiberInvoiceStatus;
  paymentStatus: FiberPaymentStatus;
  settlementMs: number;
  mode: FiberMode;
}

const RPC_EVENT_BUFFER_MAX = 40;

export class FiberEngine {
  readonly creatorRpc: FiberRpcClient;
  readonly viewerRpc: FiberRpcClient;
  private readonly simulator: SimulatedFiberAdapter;
  private readonly probeTimeoutMs: number;
  private readonly skipLiveProbe: boolean;

  private requestedMode: FiberModeRequest;
  private activeMode: FiberMode = "simulated-fiber-protocol";
  private fallbackReason: string | null =
    "Initializing Fiber v0.10.1 transport probe";
  private liveNodesDetected = false;
  private liveChannelReady = false;

  private lastLiveCreatorInfo: FiberNodeInfo | null = null;
  private lastLiveViewerInfo: FiberNodeInfo | null = null;
  private lastLiveCreatorChannels: FiberChannel[] = [];
  private lastLiveViewerChannels: FiberChannel[] = [];
  private lastLiveCreatorPeers = 0;
  private lastLiveViewerPeers = 0;
  private lastLiveCreatorError: string | null = null;
  private lastLiveViewerError: string | null = null;

  private readonly recentRpcEvents: FiberRpcEventLog[] = [];

  constructor(options: FiberEngineOptions = {}) {
    const creatorUrl =
      options.creatorRpcUrl ?? process.env.CREATOR_FNN_RPC ?? "http://127.0.0.1:8227";
    const viewerUrl =
      options.viewerRpcUrl ?? process.env.VIEWER_FNN_RPC ?? "http://127.0.0.1:8229";
    const creatorToken = options.creatorAuthToken ?? process.env.CREATOR_FNN_TOKEN;
    const viewerToken = options.viewerAuthToken ?? process.env.VIEWER_FNN_TOKEN;

    this.probeTimeoutMs = options.probeTimeoutMs ?? 1_500;
    this.skipLiveProbe = options.skipLiveProbe ?? false;
    this.requestedMode =
      options.initialMode ??
      ((process.env.FIBER_MODE as FiberModeRequest | undefined) ?? "auto");

    this.creatorRpc = new FiberRpcClient({
      url: creatorUrl,
      nodeRole: "creator",
      authToken: creatorToken,
      onRpcComplete: (ev) => this.recordRpcEvent({ ...ev, mode: "live-fiber-testnet" }),
    });

    this.viewerRpc = new FiberRpcClient({
      url: viewerUrl,
      nodeRole: "viewer",
      authToken: viewerToken,
      onRpcComplete: (ev) => this.recordRpcEvent({ ...ev, mode: "live-fiber-testnet" }),
    });

    this.simulator = new SimulatedFiberAdapter({
      ...options.simulatorOptions,
      onRpcComplete: (ev) =>
        this.recordRpcEvent({ ...ev, mode: "simulated-fiber-protocol" }),
    });

    if (this.requestedMode === "simulated-fiber-protocol") {
      this.activeMode = "simulated-fiber-protocol";
      this.fallbackReason =
        "Configured in disclosed Fiber v0.10.1 protocol simulator mode";
    }
  }

  getSimulator(): SimulatedFiberAdapter {
    return this.simulator;
  }

  getActiveMode(): FiberMode {
    return this.activeMode;
  }

  getFallbackReason(): string | null {
    return this.fallbackReason;
  }

  getModeStatus() {
    return {
      mode: this.activeMode,
      requestedMode: this.requestedMode,
      fallbackReason: this.fallbackReason,
      liveNodesDetected: this.liveNodesDetected,
      liveChannelReady: this.liveChannelReady,
    };
  }

  getRecentRpcEvents(): FiberRpcEventLog[] {
    return [...this.recentRpcEvents];
  }

  private isPaymentNotFoundError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return /not found/i.test(msg);
  }

  private recordRpcEvent(ev: Omit<FiberRpcEventLog, "id" | "timestamp">): void {
    const entry: FiberRpcEventLog = {
      id: `rpc_${crypto.randomBytes(4).toString("hex")}`,
      timestamp: Date.now(),
      ...ev,
    };
    this.recentRpcEvents.unshift(entry);
    if (this.recentRpcEvents.length > RPC_EVENT_BUFFER_MAX) {
      this.recentRpcEvents.length = RPC_EVENT_BUFFER_MAX;
    }
  }

  /**
   * Probes live Creator & Viewer `fnn` JSON-RPC endpoints.
   * Only sets `activeMode = "live-fiber-testnet"` when BOTH nodes are reachable
   * AND a funded `CHANNEL_READY` channel with Viewer outbound liquidity exists.
   */
  async detectLiveNodes(): Promise<void> {
    if (this.skipLiveProbe) {
      this.liveNodesDetected = false;
      this.liveChannelReady = false;
      this.activeMode = "simulated-fiber-protocol";
      this.fallbackReason =
        "Local fnn nodes not detected — running disclosed protocol simulator";
      return;
    }

    const [creatorProbe, viewerProbe] = await Promise.all([
      this.probeSingleNode(this.creatorRpc),
      this.probeSingleNode(this.viewerRpc),
    ]);

    this.lastLiveCreatorInfo = creatorProbe.info;
    this.lastLiveCreatorChannels = creatorProbe.channels;
    this.lastLiveCreatorPeers = creatorProbe.peerCount;
    this.lastLiveCreatorError = creatorProbe.error;

    this.lastLiveViewerInfo = viewerProbe.info;
    this.lastLiveViewerChannels = viewerProbe.channels;
    this.lastLiveViewerPeers = viewerProbe.peerCount;
    this.lastLiveViewerError = viewerProbe.error;

    const bothReachable = creatorProbe.reachable && viewerProbe.reachable;
    const anyReachable = creatorProbe.reachable || viewerProbe.reachable;
    this.liveNodesDetected = anyReachable;

    const viewerReadyChannel = viewerProbe.channels.find(
      (ch) =>
        isChannelReadyState(ch.state?.state_name) &&
        ch.enabled &&
        fromHexBigInt(ch.local_balance) > 0n
    );
    const creatorReadyChannel = creatorProbe.channels.find(
      (ch) => isChannelReadyState(ch.state?.state_name) && ch.enabled
    );

    this.liveChannelReady = Boolean(
      bothReachable && viewerReadyChannel && creatorReadyChannel
    );

    if (this.requestedMode === "simulated-fiber-protocol") {
      this.activeMode = "simulated-fiber-protocol";
      this.fallbackReason = this.liveChannelReady
        ? "Operator selected disclosed Fiber v0.10.1 protocol simulator (live nodes available)"
        : anyReachable
          ? "Live fnn v0.10.1 nodes detected; awaiting Testnet CKB channel funding — running disclosed protocol simulator"
          : "Operator selected disclosed Fiber v0.10.1 protocol simulator";
      return;
    }

    if (this.liveChannelReady) {
      this.activeMode = "live-fiber-testnet";
      this.fallbackReason = null;
      return;
    }

    this.activeMode = "simulated-fiber-protocol";
    if (bothReachable) {
      this.fallbackReason =
        "Live fnn v0.10.1 nodes detected; awaiting Testnet CKB channel funding — running disclosed protocol simulator";
    } else if (anyReachable) {
      this.fallbackReason =
        "Only one local fnn node reachable; awaiting dual-node Testnet channel setup — running disclosed protocol simulator";
    } else {
      this.fallbackReason =
        "Local fnn nodes not detected — running disclosed protocol simulator";
    }
  }

  private async probeSingleNode(client: FiberRpcClient): Promise<{
    reachable: boolean;
    info: FiberNodeInfo | null;
    channels: FiberChannel[];
    peerCount: number;
    error: string | null;
  }> {
    try {
      const info = await client.nodeInfo(this.probeTimeoutMs);
      const [channelsRes, peersRes] = await Promise.all([
        client.listChannels({}, this.probeTimeoutMs),
        client.listPeers(this.probeTimeoutMs).catch(() => ({ peers: [] })),
      ]);
      return {
        reachable: true,
        info,
        channels: channelsRes.channels ?? [],
        peerCount: peersRes.peers?.length ?? 0,
        error: null,
      };
    } catch (err) {
      return {
        reachable: false,
        info: null,
        channels: [],
        peerCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async setMode(
    mode: FiberModeRequest
  ): Promise<{
    ok: boolean;
    mode: FiberMode;
    requestedMode: FiberModeRequest;
    fallbackReason: string | null;
    error?: string;
  }> {
    if (mode !== "auto" && mode !== "live-fiber-testnet" && mode !== "simulated-fiber-protocol") {
      return {
        ok: false,
        mode: this.activeMode,
        requestedMode: this.requestedMode,
        fallbackReason: this.fallbackReason,
        error: `Unsupported mode "${String(mode)}"`,
      };
    }

    if (mode === "simulated-fiber-protocol") {
      this.requestedMode = "simulated-fiber-protocol";
      this.activeMode = "simulated-fiber-protocol";
      this.fallbackReason =
        "Operator switched to disclosed Fiber v0.10.1 protocol simulator";
      return {
        ok: true,
        mode: this.activeMode,
        requestedMode: this.requestedMode,
        fallbackReason: this.fallbackReason,
      };
    }

    // Re-probe live nodes for "auto" or "live-fiber-testnet"
    this.requestedMode = mode;
    await this.detectLiveNodes();

    if (mode === "live-fiber-testnet" && this.activeMode !== "live-fiber-testnet") {
      return {
        ok: false,
        mode: this.activeMode,
        requestedMode: this.requestedMode,
        fallbackReason: this.fallbackReason,
        error:
          this.fallbackReason ??
          "Live Fiber Testnet nodes with a funded CHANNEL_READY channel are not available",
      };
    }

    return {
      ok: true,
      mode: this.activeMode,
      requestedMode: this.requestedMode,
      fallbackReason: this.fallbackReason,
    };
  }

  async getInspectorSnapshot(refreshProbe = true): Promise<FiberInspectorSnapshot> {
    if (refreshProbe && !this.skipLiveProbe) {
      await this.detectLiveNodes();
    }

    const isLive = this.activeMode === "live-fiber-testnet";
    const reserveCkb = shannonsToCkbNumber(SIMULATED_V2_RESERVE_SHANNONS);

    let creatorSummary: NodeInspectorSummary;
    let viewerSummary: NodeInspectorSummary;

    if (isLive) {
      creatorSummary = this.summarizeChannels(
        "creator",
        this.creatorRpc.url,
        true,
        true,
        this.lastLiveCreatorInfo,
        this.lastLiveCreatorChannels,
        this.lastLiveCreatorPeers,
        this.lastLiveCreatorError,
        reserveCkb
      );
      viewerSummary = this.summarizeChannels(
        "viewer",
        this.viewerRpc.url,
        true,
        true,
        this.lastLiveViewerInfo,
        this.lastLiveViewerChannels,
        this.lastLiveViewerPeers,
        this.lastLiveViewerError,
        reserveCkb
      );
    } else {
      const [cInfo, vInfo, cCh, vCh, cPeers, vPeers] = await Promise.all([
        this.simulator.nodeInfo("creator"),
        this.simulator.nodeInfo("viewer"),
        this.simulator.listChannels("creator"),
        this.simulator.listChannels("viewer"),
        this.simulator.listPeers("creator"),
        this.simulator.listPeers("viewer"),
      ]);
      creatorSummary = this.summarizeChannels(
        "creator",
        this.creatorRpc.url,
        true,
        false,
        cInfo,
        cCh.channels,
        cPeers.peers.length,
        this.lastLiveCreatorError,
        reserveCkb
      );
      viewerSummary = this.summarizeChannels(
        "viewer",
        this.viewerRpc.url,
        true,
        false,
        vInfo,
        vCh.channels,
        vPeers.peers.length,
        this.lastLiveViewerError,
        reserveCkb
      );
    }

    const primaryChannel =
      viewerSummary.channels.find((c) => isChannelReadyState(c.state?.state_name)) ??
      viewerSummary.channels[0] ??
      null;

    const viewerAvailableCkb = isLive
      ? Math.max(
          0,
          Number((viewerSummary.localBalanceCkb - viewerSummary.offeredTlcCkb).toFixed(8))
        )
      : viewerSummary.localBalanceCkb;
    const viewerPendingHoldCkb = viewerSummary.offeredTlcCkb;
    const creatorBalanceCkb = creatorSummary.localBalanceCkb;
    const totalFundingCkb = Number(
      (viewerAvailableCkb + viewerPendingHoldCkb + creatorBalanceCkb + reserveCkb * 2).toFixed(4)
    );

    return {
      mode: this.activeMode,
      requestedMode: this.requestedMode,
      fallbackReason: this.fallbackReason,
      liveNodesDetected: this.liveNodesDetected,
      liveChannelReady: this.liveChannelReady,
      creator: creatorSummary,
      viewer: viewerSummary,
      channelSummary: {
        channelId: primaryChannel?.channel_id ?? null,
        state: primaryChannel?.state?.state_name ?? "NO_CHANNEL",
        totalFundingCkb,
        v2ReservePerSideCkb: reserveCkb,
        viewerAvailableCkb,
        viewerPendingHoldCkb,
        creatorBalanceCkb,
        estimatedBaseFeeCkb: isLive
          ? 0
          : shannonsToCkbNumber(SIMULATED_BASE_FEE_SHANNONS),
      },
      recentRpcEvents: this.getRecentRpcEvents(),
    };
  }

  private summarizeChannels(
    role: "creator" | "viewer",
    rpcUrl: string,
    reachable: boolean,
    liveModeActive: boolean,
    info: FiberNodeInfo | null,
    channels: FiberChannel[],
    peerCount: number,
    error: string | null,
    v2ReserveCkb: number
  ): NodeInspectorSummary {
    let local = 0n;
    let remote = 0n;
    let offered = 0n;
    let received = 0n;
    for (const ch of channels) {
      if (isChannelClosedState(ch.state?.state_name)) continue;
      local += fromHexBigInt(ch.local_balance);
      remote += fromHexBigInt(ch.remote_balance);
      offered += fromHexBigInt(ch.offered_tlc_balance);
      received += fromHexBigInt(ch.received_tlc_balance);
    }

    return {
      role,
      rpcUrl,
      reachable,
      liveModeActive,
      version: info?.version ?? null,
      nodeName: info?.node_name ?? null,
      pubkey: info?.pubkey ?? null,
      peerCount,
      channels,
      localBalanceShannons: local.toString(),
      localBalanceCkb: shannonsToCkbNumber(local),
      remoteBalanceShannons: remote.toString(),
      remoteBalanceCkb: shannonsToCkbNumber(remote),
      offeredTlcShannons: offered.toString(),
      offeredTlcCkb: shannonsToCkbNumber(offered),
      receivedTlcShannons: received.toString(),
      receivedTlcCkb: shannonsToCkbNumber(received),
      v2ReserveCkb,
      error,
    };
  }

  async getViewerAvailableOutboundShannons(): Promise<bigint> {
    if (this.activeMode === "live-fiber-testnet") {
      const { channels } = await this.viewerRpc.listChannels({});
      return channels
        .filter((ch) => isChannelReadyState(ch.state?.state_name) && ch.enabled)
        .reduce((acc, ch) => {
          const local = fromHexBigInt(ch.local_balance);
          const offered = fromHexBigInt(ch.offered_tlc_balance);
          const avail = local > offered ? local - offered : 0n;
          return acc + avail;
        }, 0n);
    }
    return this.simulator.getBalances().viewerLocalShannons;
  }

  async dryRunPledge(params: {
    amountShannons: bigint;
    challengeId: string;
    viewerHandle: string;
    dareMessage: string;
  }): Promise<DryRunResult> {
    const encoded = encodeDareCustomRecords({
      viewerHandle: params.viewerHandle,
      dareMessage: params.dareMessage,
      challengeId: params.challengeId,
    });

    const availableOutbound = await this.getViewerAvailableOutboundShannons();
    const dummyHash = `0x${crypto.randomBytes(32).toString("hex")}` as HexString;

    try {
      let feeShannons: bigint;
      if (this.activeMode === "live-fiber-testnet") {
        const creatorInfo = this.lastLiveCreatorInfo ?? (await this.creatorRpc.nodeInfo());
        const res = await this.viewerRpc.sendPayment({
          target_pubkey: creatorInfo.pubkey,
          amount: toHexU128(params.amountShannons),
          payment_hash: dummyHash,
          custom_records: encoded.rpcCustomRecords,
          dry_run: true,
        });
        feeShannons = fromHexBigInt(res.fee);
      } else {
        const creatorInfo = await this.simulator.nodeInfo("creator");
        const res = await this.simulator.sendPayment({
          target_pubkey: creatorInfo.pubkey,
          amount: toHexU128(params.amountShannons),
          payment_hash: dummyHash,
          custom_records: encoded.customRecords,
          dry_run: true,
        });
        feeShannons = fromHexBigInt(res.fee);
      }

      const totalRequired = params.amountShannons + feeShannons;
      return {
        ok: true,
        mode: this.activeMode,
        amountShannons: params.amountShannons.toString(),
        amountCkb: shannonsToCkbNumber(params.amountShannons),
        estimatedFeeShannons: feeShannons.toString(),
        estimatedFeeCkb: shannonsToCkbNumber(feeShannons),
        totalRequiredShannons: totalRequired.toString(),
        totalRequiredCkb: shannonsToCkbNumber(totalRequired),
        availableOutboundShannons: availableOutbound.toString(),
        availableOutboundCkb: shannonsToCkbNumber(availableOutbound),
        customRecords: encoded.customRecords,
        customRecordsBytes: encoded.byteLength,
      };
    } catch (err) {
      const feeEst = SIMULATED_BASE_FEE_SHANNONS;
      const totalRequired = params.amountShannons + feeEst;
      return {
        ok: false,
        mode: this.activeMode,
        amountShannons: params.amountShannons.toString(),
        amountCkb: shannonsToCkbNumber(params.amountShannons),
        estimatedFeeShannons: feeEst.toString(),
        estimatedFeeCkb: shannonsToCkbNumber(feeEst),
        totalRequiredShannons: totalRequired.toString(),
        totalRequiredCkb: shannonsToCkbNumber(totalRequired),
        availableOutboundShannons: availableOutbound.toString(),
        availableOutboundCkb: shannonsToCkbNumber(availableOutbound),
        customRecords: encoded.customRecords,
        customRecordsBytes: encoded.byteLength,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Executes the complete Hold Invoice funding flow:
   * 1. Generate 32-byte preimage + SHA-256 payment_hash (preimage kept strictly server-side)
   * 2. Creator `new_invoice` with `payment_hash` ONLY (`hash_algorithm: "sha256"`, `currency: "Fibt"`)
   * 3. Viewer `send_payment` with `invoice` + TLV `custom_records`
   * 4. Confirm Creator `get_invoice` reaches `Received` (HTLC/TLC held off-chain!)
   */
  async createAndHoldPledge(params: {
    amountShannons: bigint;
    expirySec: number;
    description: string;
    customRecords: FiberCustomRecords;
  }): Promise<HoldPledgeExecutionResult> {
    const started = performance.now();
    const { paymentPreimage, paymentHash } = generatePreimageAndHash();
    const mode = this.activeMode;

    if (mode === "live-fiber-testnet") {
      const invRes = await this.creatorRpc.newInvoice({
        amount: toHexU128(params.amountShannons),
        currency: "Fibt",
        payment_hash: paymentHash,
        hash_algorithm: "sha256",
        expiry: toHexU64(params.expirySec),
        description: params.description,
      });

      const payRes = await this.viewerRpc.sendPayment({
        invoice: invRes.invoice_address,
        custom_records: params.customRecords,
        dry_run: false,
      });

      // Poll Creator node briefly until Hold Invoice transitions Open -> Received
      let invoiceStatus: FiberInvoiceStatus = "Open";
      let paymentStatus: FiberPaymentStatus = payRes.status;
      const deadline = Date.now() + 8_000;

      while (Date.now() < deadline) {
        const invCheck = await this.creatorRpc.getInvoice(paymentHash);
        invoiceStatus = invCheck.status;
        if (invoiceStatus === "Received") break;

        const payCheck = await this.viewerRpc.getPayment(paymentHash);
        paymentStatus = payCheck.status;
        if (paymentStatus === "Failed") {
          throw new Error(
            `Hold payment failed while routing: ${payCheck.failed_error ?? "unknown error"}`
          );
        }
        await new Promise((r) => setTimeout(r, 150));
      }

      if (invoiceStatus !== "Received") {
        throw new Error(
          `Hold invoice did not reach Received status in time (current: ${invoiceStatus})`
        );
      }

      return {
        paymentPreimage,
        paymentHash,
        invoiceAddress: invRes.invoice_address,
        invoiceStatus,
        paymentStatus,
        feeShannons: fromHexBigInt(payRes.fee),
        settlementMs: Math.max(1, Math.round(performance.now() - started)),
        mode,
      };
    }

    // Simulated Fiber v0.10.1 protocol mode
    const invRes = await this.simulator.newInvoice({
      amount: toHexU128(params.amountShannons),
      currency: "Fibt",
      payment_hash: paymentHash,
      hash_algorithm: "sha256",
      expiry: toHexU64(params.expirySec),
      description: params.description,
    });

    const payRes = await this.simulator.sendPayment({
      invoice: invRes.invoice_address,
      custom_records: params.customRecords,
      dry_run: false,
    });

    const invCheck = await this.simulator.getInvoice(paymentHash);
    if (invCheck.status !== "Received") {
      throw new Error(`Expected simulated hold invoice to be Received, got ${invCheck.status}`);
    }

    return {
      paymentPreimage,
      paymentHash,
      invoiceAddress: invRes.invoice_address,
      invoiceStatus: invCheck.status,
      paymentStatus: payRes.status,
      feeShannons: fromHexBigInt(payRes.fee),
      settlementMs: Math.max(1, Math.round(performance.now() - started)),
      mode,
    };
  }

  /**
   * Idempotently settles a Hold Invoice by revealing the SHA-256 preimage.
   */
  async settleHoldInvoice(
    paymentHash: HexString,
    paymentPreimage: HexString,
    targetMode?: FiberMode
  ): Promise<FinalizeHoldResult> {
    const started = performance.now();
    // Pin settlement to the pledge's original transport — never silently fall
    // back from live to simulator.
    const mode = targetMode ?? this.activeMode;

    if (mode === "live-fiber-testnet") {
      const existing = await this.creatorRpc.getInvoice(paymentHash);
      if (existing.status === "Paid") {
        const pay = await this.viewerRpc
          .getPayment(paymentHash)
          .catch(() => null);
        if (pay?.status === "Success") {
          return {
            alreadyFinal: true,
            confirmed: true,
            invoiceStatus: "Paid",
            paymentStatus: "Success",
            settlementMs: Math.max(1, Math.round(performance.now() - started)),
            mode,
          };
        }
        // Invoice Paid but viewer payment still inflight — skip settleInvoice
        // and fall into the polling loop to wait for viewer "Success".
      } else {
        await this.creatorRpc.settleInvoice(paymentHash, paymentPreimage);
      }

      // Confirm Paid on Creator & Success on Viewer
      let invoiceStatus: FiberInvoiceStatus = "Received";
      let paymentStatus: FiberPaymentStatus = "Inflight";
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const [inv, pay] = await Promise.all([
          this.creatorRpc.getInvoice(paymentHash),
          this.viewerRpc.getPayment(paymentHash).catch(() => null),
        ]);
        invoiceStatus = inv.status;
        if (pay) paymentStatus = pay.status;
        if (invoiceStatus === "Paid" && paymentStatus === "Success") break;
        await new Promise((r) => setTimeout(r, 150));
      }

      return {
        alreadyFinal: false,
        confirmed: invoiceStatus === "Paid" && paymentStatus === "Success",
        invoiceStatus,
        paymentStatus,
        settlementMs: Math.max(1, Math.round(performance.now() - started)),
        mode,
      };
    }

    // Simulated mode
    const existing = await this.simulator.getInvoice(paymentHash);
    if (existing.status === "Paid") {
      const pay = await this.simulator.getPayment(paymentHash).catch(() => null);
      return {
        alreadyFinal: true,
        confirmed: pay?.status === "Success",
        invoiceStatus: "Paid",
        paymentStatus: pay?.status ?? "Success",
        settlementMs: Math.max(1, Math.round(performance.now() - started)),
        mode,
      };
    }

    await this.simulator.settleInvoice(paymentHash, paymentPreimage);
    const inv = await this.simulator.getInvoice(paymentHash);
    const pay = await this.simulator.getPayment(paymentHash);

    return {
      alreadyFinal: false,
      confirmed: inv.status === "Paid" && pay.status === "Success",
      invoiceStatus: inv.status,
      paymentStatus: pay.status,
      settlementMs: Math.max(1, Math.round(performance.now() - started)),
      mode,
    };
  }

  /**
   * Idempotently cancels a Hold Invoice, rejecting the held TLC and restoring Viewer balance.
   */
  async cancelHoldInvoice(
    paymentHash: HexString,
    targetMode?: FiberMode
  ): Promise<FinalizeHoldResult> {
    const started = performance.now();
    const mode = targetMode ?? this.activeMode;

    if (mode === "live-fiber-testnet") {
      const existing = await this.creatorRpc.getInvoice(paymentHash);
      if (existing.status === "Cancelled") {
        let pay: { status: FiberPaymentStatus } | null = null;
        let notFound = false;
        try {
          pay = await this.viewerRpc.getPayment(paymentHash);
        } catch (err) {
          // Only a genuine "not found" means no payment ever reached the viewer;
          // a transport error must not be mistaken for it — fall into polling.
          notFound = this.isPaymentNotFoundError(err);
        }
        if (notFound || pay?.status === "Failed") {
          return {
            alreadyFinal: true,
            confirmed: true,
            invoiceStatus: "Cancelled",
            paymentStatus: pay?.status ?? "Failed",
            settlementMs: Math.max(1, Math.round(performance.now() - started)),
            mode,
          };
        }
        // Invoice cancelled but viewer payment still inflight (or viewer RPC
        // unreachable) — fall into the polling loop to wait for "Failed".
      } else {
        await this.creatorRpc.cancelInvoice(paymentHash);
      }

      let invoiceStatus: FiberInvoiceStatus = "Cancelled";
      let paymentStatus: FiberPaymentStatus = "Inflight";
      let paymentNotFound = false;
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const [inv, payResult] = await Promise.all([
          this.creatorRpc.getInvoice(paymentHash),
          this.viewerRpc
            .getPayment(paymentHash)
            .then((p) => ({ pay: p, notFound: false }))
            .catch((err: unknown) => ({ pay: null, notFound: this.isPaymentNotFoundError(err) })),
        ]);
        invoiceStatus = inv.status;
        if (payResult.pay) {
          paymentStatus = payResult.pay.status;
          paymentNotFound = false;
        } else if (payResult.notFound) {
          paymentNotFound = true;
        }
        // A transport error leaves paymentNotFound/paymentStatus unchanged, so
        // an unreachable viewer RPC never falsely confirms "released".
        if (invoiceStatus === "Cancelled" && (paymentStatus === "Failed" || paymentNotFound)) break;
        await new Promise((r) => setTimeout(r, 150));
      }

      return {
        alreadyFinal: false,
        confirmed:
          invoiceStatus === "Cancelled" &&
          (paymentStatus === "Failed" || paymentNotFound),
        invoiceStatus,
        paymentStatus,
        settlementMs: Math.max(1, Math.round(performance.now() - started)),
        mode,
      };
    }

    // Simulated mode
    const existing = await this.simulator.getInvoice(paymentHash);
    if (existing.status === "Cancelled") {
      const pay = await this.simulator.getPayment(paymentHash).catch(() => null);
      return {
        alreadyFinal: true,
        confirmed: !pay || pay.status === "Failed",
        invoiceStatus: "Cancelled",
        paymentStatus: pay?.status ?? "Failed",
        settlementMs: Math.max(1, Math.round(performance.now() - started)),
        mode,
      };
    }

    await this.simulator.cancelInvoice(paymentHash);
    const inv = await this.simulator.getInvoice(paymentHash);
    const pay = await this.simulator.getPayment(paymentHash).catch(() => null);

    return {
      alreadyFinal: false,
      confirmed: inv.status === "Cancelled" && (!pay || pay.status === "Failed"),
      invoiceStatus: inv.status,
      paymentStatus: pay?.status ?? "Failed",
      settlementMs: Math.max(1, Math.round(performance.now() - started)),
      mode,
    };
  }

  /**
   * Restores persisted SQLite holds into simulator memory after a process restart
   * so crash-recovery watchdog can settle or cancel them cleanly.
   */
  rehydrateSimulatedHolds(
    holds: Array<{
      paymentHash: HexString;
      invoiceAddress: string;
      amountShannons: bigint;
      feeShannons: bigint;
      customRecords?: FiberCustomRecords | null;
      createdAtMs?: number;
    }>
  ): void {
    for (const h of holds) {
      this.simulator.restoreHeldInvoice(h);
    }
  }
}

export { formatCkb };
