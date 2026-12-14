import {
  type FiberChannel,
  type FiberNodeInfo,
  type FiberPeerInfo,
  type GetInvoiceResult,
  type GetPaymentResult,
  type HexString,
  type NewInvoiceParams,
  type NewInvoiceResult,
  type ParseInvoiceResult,
  type SendPaymentParams,
  toFiberRpcCustomRecords,
} from "./types.js";

export interface FiberRpcClientOptions {
  url: string;
  nodeRole: "creator" | "viewer";
  authToken?: string;
  timeoutMs?: number;
  onRpcComplete?: (event: {
    node: "creator" | "viewer";
    method: string;
    durationMs: number;
    status: "ok" | "error";
    summary: string;
    paymentHash?: HexString;
  }) => void;
}

export class FiberRpcError extends Error {
  readonly code: number;
  readonly method: string;
  readonly node: "creator" | "viewer";
  readonly data?: unknown;

  constructor(params: {
    message: string;
    code: number;
    method: string;
    node: "creator" | "viewer";
    data?: unknown;
  }) {
    super(`Fiber RPC [${params.node}/${params.method}] (${params.code}): ${params.message}`);
    this.name = "FiberRpcError";
    this.code = params.code;
    this.method = params.method;
    this.node = params.node;
    this.data = params.data;
  }
}

interface JsonRpcResponse<T> {
  jsonrpc: string;
  id: number;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export class FiberRpcClient {
  readonly url: string;
  readonly nodeRole: "creator" | "viewer";
  private readonly authToken?: string;
  private readonly timeoutMs: number;
  private readonly onRpcComplete?: FiberRpcClientOptions["onRpcComplete"];
  private requestId = 1;

  constructor(options: FiberRpcClientOptions) {
    this.url = options.url;
    this.nodeRole = options.nodeRole;
    this.authToken = options.authToken;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.onRpcComplete = options.onRpcComplete;
  }

  async call<T>(
    method: string,
    params: unknown[],
    options?: { timeoutMs?: number; paymentHash?: HexString; summary?: string }
  ): Promise<T> {
    const started = performance.now();
    const id = this.requestId++;
    const timeoutMs = options?.timeoutMs ?? this.timeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.authToken) {
      headers["Authorization"] = `Bearer ${this.authToken}`;
    }

    try {
      const response = await fetch(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          params,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new FiberRpcError({
          message: `HTTP ${response.status} ${response.statusText}${text ? `: ${text.slice(0, 200)}` : ""}`,
          code: -32000,
          method,
          node: this.nodeRole,
        });
      }

      const body = (await response.json()) as JsonRpcResponse<T>;
      if (body.error) {
        throw new FiberRpcError({
          message: body.error.message,
          code: body.error.code,
          method,
          node: this.nodeRole,
          data: body.error.data,
        });
      }

      const durationMs = Math.max(1, Math.round(performance.now() - started));
      this.onRpcComplete?.({
        node: this.nodeRole,
        method,
        durationMs,
        status: "ok",
        summary: options?.summary ?? `${method} succeeded`,
        paymentHash: options?.paymentHash,
      });

      return body.result as T;
    } catch (err) {
      const durationMs = Math.max(1, Math.round(performance.now() - started));
      const message = err instanceof Error ? err.message : String(err);
      this.onRpcComplete?.({
        node: this.nodeRole,
        method,
        durationMs,
        status: "error",
        summary: `${method} failed: ${message.slice(0, 120)}`,
        paymentHash: options?.paymentHash,
      });
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async nodeInfo(timeoutMs?: number): Promise<FiberNodeInfo> {
    return this.call<FiberNodeInfo>("node_info", [], {
      timeoutMs,
      summary: "Fetched node_info",
    });
  }

  async listPeers(timeoutMs?: number): Promise<{ peers: FiberPeerInfo[] }> {
    return this.call<{ peers: FiberPeerInfo[] }>("list_peers", [], {
      timeoutMs,
      summary: "Listed connected peers",
    });
  }

  async listChannels(
    params?: { pubkey?: string; include_closed?: boolean; only_pending?: boolean },
    timeoutMs?: number
  ): Promise<{ channels: FiberChannel[] }> {
    return this.call<{ channels: FiberChannel[] }>("list_channels", [params ?? {}], {
      timeoutMs,
      summary: "Listed channels",
    });
  }

  /**
   * Creates a Fiber Hold Invoice: MUST provide `payment_hash` ONLY (no `payment_preimage`),
   * `hash_algorithm: "sha256"`, `currency: "Fibt"`.
   */
  async newInvoice(params: NewInvoiceParams): Promise<NewInvoiceResult> {
    if (params.payment_hash && params.payment_preimage) {
      throw new Error("Hold invoice cannot include both payment_hash and payment_preimage");
    }
    const payload: NewInvoiceParams = {
      ...params,
      currency: params.currency ?? "Fibt",
      hash_algorithm: params.hash_algorithm ?? "sha256",
    };
    return this.call<NewInvoiceResult>("new_invoice", [payload], {
      paymentHash: payload.payment_hash,
      summary: payload.payment_hash
        ? `Created Hold Invoice (${payload.amount} shannons)`
        : `Created standard invoice (${payload.amount} shannons)`,
    });
  }

  async parseInvoice(invoice: string): Promise<ParseInvoiceResult> {
    return this.call<ParseInvoiceResult>("parse_invoice", [{ invoice }], {
      summary: "Parsed encoded Fiber invoice",
    });
  }

  async getInvoice(paymentHash: HexString): Promise<GetInvoiceResult> {
    return this.call<GetInvoiceResult>("get_invoice", [{ payment_hash: paymentHash }], {
      paymentHash,
      summary: "Checked invoice status",
    });
  }

  async settleInvoice(
    paymentHash: HexString,
    paymentPreimage: HexString
  ): Promise<Record<string, never>> {
    return this.call<Record<string, never>>(
      "settle_invoice",
      [
        {
          payment_hash: paymentHash,
          payment_preimage: paymentPreimage,
        },
      ],
      {
        paymentHash,
        summary: "Settled Hold Invoice by revealing SHA-256 preimage",
      }
    );
  }

  async cancelInvoice(paymentHash: HexString): Promise<GetInvoiceResult> {
    return this.call<GetInvoiceResult>("cancel_invoice", [{ payment_hash: paymentHash }], {
      paymentHash,
      summary: "Cancelled Hold Invoice & released held TLC",
    });
  }

  async sendPayment(params: SendPaymentParams): Promise<GetPaymentResult> {
    const wireParams: SendPaymentParams = {
      ...params,
      custom_records: toFiberRpcCustomRecords(params.custom_records),
    };
    return this.call<GetPaymentResult>("send_payment", [wireParams], {
      paymentHash: params.payment_hash,
      summary: params.dry_run
        ? "Dry-run route & fee check"
        : "Sent off-chain HTLC/TLC payment",
    });
  }

  async getPayment(paymentHash: HexString): Promise<GetPaymentResult> {
    return this.call<GetPaymentResult>("get_payment", [{ payment_hash: paymentHash }], {
      paymentHash,
      summary: "Checked outbound payment status",
    });
  }
}
