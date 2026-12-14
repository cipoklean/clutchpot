import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClutchPotApp, type ClutchPotRuntime } from "../app.js";
import {
  ckbToShannons,
  DARE_TLV_KEY_DEC,
  decodeDareCustomRecords,
  encodeDareCustomRecords,
  generatePreimageAndHash,
  type HexString,
  sha256Hex,
  toFiberRpcCustomRecords,
  toHexU128,
} from "../fiber/types.js";
import { SIMULATED_BASE_FEE_SHANNONS } from "../fiber/simulator.js";
import { evaluateCodeSubmission, selectPuzzle } from "../challenge/codeSprint.js";

interface TestServer {
  runtime: ClutchPotRuntime;
  server: http.Server;
  baseUrl: string;
}

async function startTestServer(): Promise<TestServer> {
  const runtime = createClutchPotApp({
    dbPath: ":memory:",
    enableWatchdog: false,
    fiberOptions: {
      initialMode: "simulated-fiber-protocol",
      skipLiveProbe: true,
      simulatorOptions: {
        minLatencyMs: 5,
        maxLatencyMs: 12,
      },
    },
  });
  await runtime.initialize();

  const server = http.createServer(runtime.app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return {
    runtime,
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
  };
}

async function stopTestServer(ts: TestServer): Promise<void> {
  ts.runtime.close();
  await new Promise<void>((resolve) => {
    ts.server.close(() => resolve());
  });
}

async function apiJson<T = Record<string, any>>(
  baseUrl: string,
  method: string,
  pathname: string,
  body?: unknown,
  headers?: Record<string, string>
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

describe("Clutch Pot Backend — Fiber v0.10.1 Hold Invoice & Challenge Engine", () => {
  let ts: TestServer;

  beforeEach(async () => {
    ts = await startTestServer();
  });

  afterEach(async () => {
    await stopTestServer(ts);
  });

  it("1. Dry-run fee & liquidity check (valid amount + insufficient outbound error)", async () => {
    const createRes = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@ace",
      title: "Dry-Run Liquidity Test",
      mode: "aim-rush",
      openImmediately: true,
    });
    expect(createRes.status).toBe(201);
    const chId = createRes.data.challenge.id;

    // Valid dry-run (10 CKB)
    const okDry = await apiJson(
      ts.baseUrl,
      "POST",
      `/api/challenges/${chId}/pledges/dry-run`,
      {
        viewerHandle: "@viewer1",
        amountCkb: 10,
        dareMessage: "Hit 12 in a row!",
      }
    );
    expect(okDry.status).toBe(200);
    expect(okDry.data.ok).toBe(true);
    expect(okDry.data.mode).toBe("simulated-fiber-protocol");
    expect(okDry.data.amountCkb).toBe(10);
    expect(okDry.data.estimatedFeeShannons).toBe(SIMULATED_BASE_FEE_SHANNONS.toString());
    expect(okDry.data.availableOutboundCkb).toBe(400);
    expect(okDry.data.customRecordsBytes).toBeGreaterThan(0);

    // Insufficient outbound balance dry-run (450 CKB > 400 CKB available)
    const badDry = await apiJson(
      ts.baseUrl,
      "POST",
      `/api/challenges/${chId}/pledges/dry-run`,
      {
        viewerHandle: "@whale",
        amountCkb: 450,
        dareMessage: "All in!",
      }
    );
    expect(badDry.status).toBe(422);
    expect(badDry.data.ok).toBe(false);
    expect(String(badDry.data.error)).toMatch(/Insufficient outbound/i);
  });

  it("2. Hold invoice creation, preimage secrecy while held, TLV custom_records round-trip & Fiber protocol invariants", async () => {
    // 2a. TLV Custom Records encode/decode & 1800-byte validation
    const encoded = encodeDareCustomRecords({
      viewerHandle: "@kael",
      dareMessage: "Zero misses on clutch spawns 🔥",
      challengeId: "ch_test123",
    });
    expect(encoded.customRecords[DARE_TLV_KEY_DEC]).toMatch(/^0x[0-9a-f]+$/);
    expect(encoded.rpcCustomRecords["0x1001"]).toBe(encoded.customRecords[DARE_TLV_KEY_DEC]);

    const decoded = decodeDareCustomRecords(encoded.customRecords);
    expect(decoded).toEqual({
      viewerHandle: "@kael",
      dareMessage: "Zero misses on clutch spawns 🔥",
      challengeId: "ch_test123",
    });

    // Also decodes from hex wire key 0x1001
    const wire = toFiberRpcCustomRecords(encoded.customRecords);
    expect(wire).toEqual({ "0x1001": encoded.customRecords["4097"] });
    expect(decodeDareCustomRecords(wire)).toEqual(decoded);

    // Strictly rejects payloads > 1800 bytes
    expect(() =>
      encodeDareCustomRecords({
        viewerHandle: "@kael",
        dareMessage: "x".repeat(1850),
        challengeId: "ch_test123",
      })
    ).toThrow(/exceeding the 1800-byte limit/i);

    // 2b. Direct Simulator Fiber v0.10.1 Hold Invoice protocol invariants
    const sim = ts.runtime.fiber.getSimulator();
    const { paymentPreimage, paymentHash } = generatePreimageAndHash();
    const inv = await sim.newInvoice({
      amount: toHexU128(ckbToShannons(5)),
      currency: "Fibt",
      payment_hash: paymentHash,
      hash_algorithm: "sha256",
    });

    // Rejects settling Open invoice (not Received yet!)
    await expect(sim.settleInvoice(paymentHash, paymentPreimage)).rejects.toThrow(
      /must be Received/i
    );

    // Pay into Hold Invoice -> transitions to Received
    await sim.sendPayment({ invoice: inv.invoice_address, custom_records: encoded.customRecords });
    expect((await sim.getInvoice(paymentHash)).status).toBe("Received");

    // Rejects wrong preimage hash mismatch!
    const wrongPreimage = `0x${crypto.randomBytes(32).toString("hex")}` as HexString;
    await expect(sim.settleInvoice(paymentHash, wrongPreimage)).rejects.toThrow(
      /Preimage hash mismatch/i
    );

    // Settle with genuine preimage -> Paid, then cancel_invoice MUST fail!
    await sim.settleInvoice(paymentHash, paymentPreimage);
    expect((await sim.getInvoice(paymentHash)).status).toBe("Paid");
    await expect(sim.cancelInvoice(paymentHash)).rejects.toThrow(/can not be canceled/i);

    // 2c. API Hold Invoice hides preimage on public pledge & receipt while `held`
    const created = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@nova",
      title: "Preimage Secrecy Test",
      mode: "aim-rush",
      openImmediately: true,
    });
    const chId = created.data.challenge.id;

    const pledgeRes = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/pledges`, {
      viewerHandle: "@sora",
      amountCkb: 5,
      dareMessage: "Keep the preimage locked until win!",
    });
    expect(pledgeRes.status).toBe(201);
    const { pledge, receiptToken, receiptUrl } = pledgeRes.data;
    expect(pledge.status).toBe("held");
    expect(pledge.invoiceStatus).toBe("Received");
    expect(pledge.paymentStatus).toBe("Inflight");
    expect(pledge.decodedDare).toEqual({
      viewerHandle: "@sora",
      dareMessage: "Keep the preimage locked until win!",
      challengeId: chId,
    });
    expect("paymentPreimage" in pledge).toBe(false);
    expect("receiptToken" in pledge).toBe(false);

    // Public GET challenge also never exposes paymentPreimage or receiptToken
    const detail = await apiJson(ts.baseUrl, "GET", `/api/challenges/${chId}`);
    expect("paymentPreimage" in detail.data.challenge.pledges[0]).toBe(false);
    expect("receiptToken" in detail.data.challenge.pledges[0]).toBe(false);

    // Receipt requires valid token
    const forbidden = await apiJson(
      ts.baseUrl,
      "GET",
      `/api/pledges/${pledge.id}/receipt?token=wrong`
    );
    expect(forbidden.status).toBe(403);

    // Receipt while `held` MUST NOT reveal paymentPreimage!
    const heldReceipt = await apiJson(ts.baseUrl, "GET", receiptUrl);
    expect(heldReceipt.status).toBe(200);
    expect(heldReceipt.data.receipt.status).toBe("held");
    expect(heldReceipt.data.receipt.paymentPreimage).toBeNull();
    expect(heldReceipt.data.receipt.preimageRevealed).toBe(false);
    expect(receiptToken).toHaveLength(64);
  });

  it("3. Full WIN path (Aim Rush) + SSE resolution_progress + channel shift + SHA-256 preimage reveal", async () => {
    const inspectorBefore = await apiJson(ts.baseUrl, "GET", "/api/fiber/inspector");
    const creatorStartCkb = inspectorBefore.data.channelSummary.creatorBalanceCkb;
    const viewerStartCkb = inspectorBefore.data.channelSummary.viewerAvailableCkb;

    // Create draft -> open
    const created = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@nova",
      title: "3-Target Rapid Clutch",
      mode: "aim-rush",
      targetGoal: 3,
      durationSec: 15,
      openImmediately: false,
    });
    const chId = created.data.challenge.id;
    expect(created.data.challenge.status).toBe("draft");

    const opened = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/open`);
    expect(opened.status).toBe(200);
    expect(opened.data.challenge.status).toBe("open");

    // Two distinct viewers pledge 5 CKB and 10 CKB (total 15 CKB)
    const p1 = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/pledges`, {
      viewerHandle: "@kael",
      amountCkb: 5,
      dareMessage: "5 CKB on the line",
    });
    const p2 = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/pledges`, {
      viewerHandle: "@sora",
      amountCkb: 10,
      dareMessage: "10 CKB double down",
    });
    expect(p1.status).toBe(201);
    expect(p2.status).toBe(201);

    // Subscribe to SSE stream to observe live snapshot + per-invoice resolution_progress!
    const sseEvents: Array<{ event: string; data: any }> = [];
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${ts.baseUrl}/api/challenges/${chId}/events`, {
      signal: sseAbort.signal,
    });
    expect(sseRes.status).toBe(200);

    const sseReader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuf = "";
    const readSseLoop = (async () => {
      try {
        while (true) {
          const { done, value } = await sseReader.read();
          if (done) break;
          sseBuf += decoder.decode(value, { stream: true });
          const frames = sseBuf.split("\n\n");
          sseBuf = frames.pop() ?? "";
          for (const frame of frames) {
            let evName = "message";
            let dataStr = "";
            for (const line of frame.split("\n")) {
              if (line.startsWith("event:")) evName = line.slice(6).trim();
              if (line.startsWith("data:")) dataStr += line.slice(5).trim();
            }
            if (dataStr) {
              sseEvents.push({ event: evName, data: JSON.parse(dataStr) });
            }
          }
        }
      } catch {
        // stream aborted on cleanup
      }
    })();

    // Start immediately (countdownSec: 0 for crisp test timing)
    const started = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/start`, {
      countdownSec: 0,
    });
    expect(started.status).toBe(200);
    expect(started.data.challenge.status).toBe("live");
    expect(started.data.challenge.activeTargets.length).toBeGreaterThanOrEqual(2);

    // Verify bogus coordinates are rejected as miss
    const firstTarget = started.data.challenge.activeTargets[0];
    const bogusX = firstTarget.x > 0.5 ? 0.05 : 0.95;
    const bogusY = firstTarget.y > 0.5 ? 0.05 : 0.95;
    const missRes = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/hit`, {
      targetId: firstTarget.id,
      x: bogusX,
      y: bogusY,
    });
    expect(missRes.status).toBe(200);
    expect(missRes.data.accepted).toBe(false);
    expect(missRes.data.misses).toBe(1);

    // Hit 3 valid server-authoritative targets to reach targetGoal = 3
    let activeTargets = missRes.data.activeTargets;
    let lastHitRes: any = null;
    for (let i = 0; i < 3; i++) {
      const target = activeTargets[0];
      expect(target).toBeDefined();
      lastHitRes = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/hit`, {
        targetId: target.id,
        x: target.x,
        y: target.y,
      });
      expect(lastHitRes.status).toBe(200);
      expect(lastHitRes.data.accepted).toBe(true);
      activeTargets = lastHitRes.data.activeTargets;
    }

    expect(lastHitRes.data.won).toBe(true);
    expect(lastHitRes.data.challenge.status).toBe("won");
    expect(lastHitRes.data.challenge.pot.paidCount).toBe(2);
    expect(lastHitRes.data.challenge.pot.totalSettledCkb).toBe(15);

    for (const plg of lastHitRes.data.challenge.pledges) {
      expect(plg.status).toBe("paid");
      expect(plg.invoiceStatus).toBe("Paid");
      expect(plg.paymentStatus).toBe("Success");
    }

    // Verify channel balance shifted +15 CKB to Creator and -(15 + 0.002 fee) CKB from Viewer!
    const inspectorAfter = await apiJson(ts.baseUrl, "GET", "/api/fiber/inspector");
    expect(inspectorAfter.data.channelSummary.creatorBalanceCkb).toBeCloseTo(
      creatorStartCkb + 15,
      6
    );
    expect(inspectorAfter.data.channelSummary.viewerAvailableCkb).toBeCloseTo(
      viewerStartCkb - 15 - 0.002,
      6
    );
    expect(inspectorAfter.data.channelSummary.viewerPendingHoldCkb).toBe(0);

    // Private receipts NOW reveal preimage AND SHA-256(preimage) === paymentHash!
    for (const p of [p1.data, p2.data]) {
      const rec = await apiJson(ts.baseUrl, "GET", p.receiptUrl);
      expect(rec.status).toBe(200);
      expect(rec.data.receipt.status).toBe("paid");
      expect(rec.data.receipt.preimageRevealed).toBe(true);
      expect(rec.data.receipt.paymentPreimage).toMatch(/^0x[0-9a-f]{64}$/);
      expect(sha256Hex(rec.data.receipt.paymentPreimage)).toBe(p.pledge.paymentHash);
      expect(rec.data.receipt.preimageVerification.matchesPaymentHash).toBe(true);
    }

    // Give SSE stream a tiny tick to flush final frames, then assert SSE events!
    await new Promise((r) => setTimeout(r, 40));
    sseAbort.abort();
    await readSseLoop;

    const eventNames = sseEvents.map((e) => e.event);
    expect(eventNames).toContain("snapshot");
    expect(eventNames.filter((n) => n === "resolution_progress")).toHaveLength(2);
    expect(eventNames).toContain("resolution_complete");
  });

  it("4. Full FAIL / Forfeit path cancels Hold Invoices, restores 100% Viewer balance & NEVER reveals preimage", async () => {
    const inspectorBefore = await apiJson(ts.baseUrl, "GET", "/api/fiber/inspector");
    const viewerStartCkb = inspectorBefore.data.channelSummary.viewerAvailableCkb;
    const creatorStartCkb = inspectorBefore.data.channelSummary.creatorBalanceCkb;

    const created = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@nova",
      title: "Forfeit Refund Verification",
      mode: "aim-rush",
      openImmediately: true,
    });
    const chId = created.data.challenge.id;

    const p1 = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/pledges`, {
      viewerHandle: "@kael",
      amountCkb: 25,
      dareMessage: "Don't choke!",
    });
    expect(p1.status).toBe(201);

    // While held: Viewer outbound dropped by 25 + 0.001 CKB fee, pending TLC = 25 CKB
    const inspectorHeld = await apiJson(ts.baseUrl, "GET", "/api/fiber/inspector");
    expect(inspectorHeld.data.channelSummary.viewerAvailableCkb).toBeCloseTo(
      viewerStartCkb - 25.001,
      6
    );
    expect(inspectorHeld.data.channelSummary.viewerPendingHoldCkb).toBe(25);

    // Start then forfeit!
    await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/start`, { countdownSec: 0 });
    const forfeitRes = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/forfeit`);
    expect(forfeitRes.status).toBe(200);
    expect(forfeitRes.data.challenge.status).toBe("failed");
    expect(forfeitRes.data.challenge.pot.releasedCount).toBe(1);
    expect(forfeitRes.data.challenge.pledges[0].status).toBe("released");
    expect(forfeitRes.data.challenge.pledges[0].invoiceStatus).toBe("Cancelled");
    expect(forfeitRes.data.challenge.pledges[0].paymentStatus).toBe("Failed");

    // Viewer available balance 100% restored; Creator gained 0!
    const inspectorAfter = await apiJson(ts.baseUrl, "GET", "/api/fiber/inspector");
    expect(inspectorAfter.data.channelSummary.viewerAvailableCkb).toBeCloseTo(viewerStartCkb, 6);
    expect(inspectorAfter.data.channelSummary.viewerPendingHoldCkb).toBe(0);
    expect(inspectorAfter.data.channelSummary.creatorBalanceCkb).toBeCloseTo(creatorStartCkb, 6);

    // Preimage is NEVER revealed on a cancelled/released pledge!
    const rec = await apiJson(ts.baseUrl, "GET", p1.data.receiptUrl);
    expect(rec.status).toBe(200);
    expect(rec.data.receipt.status).toBe("released");
    expect(rec.data.receipt.paymentPreimage).toBeNull();
    expect(rec.data.receipt.preimageRevealed).toBe(false);
  });

  it("5. Cutoff & Idempotency: duplicate idempotencyKey avoids double-pay; pledge after start rejected cleanly", async () => {
    const inspectorBefore = await apiJson(ts.baseUrl, "GET", "/api/fiber/inspector");
    const viewerStartCkb = inspectorBefore.data.channelSummary.viewerAvailableCkb;

    const created = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@nova",
      title: "Idempotency & Cutoff Test",
      mode: "aim-rush",
      openImmediately: true,
    });
    const chId = created.data.challenge.id;

    // Duplicate idempotencyKey -> returns existing pledge, charges Viewer only ONCE!
    const idemKey = "idem-unique-pledge-001";
    const first = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/pledges`, {
      viewerHandle: "@kael",
      amountCkb: 10,
      dareMessage: "First try",
      idempotencyKey: idemKey,
    });
    expect(first.status).toBe(201);
    expect(first.data.idempotentReplay).toBe(false);

    const replay = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/pledges`, {
      viewerHandle: "@kael",
      amountCkb: 10,
      dareMessage: "Retry same key",
      idempotencyKey: idemKey,
    });
    expect(replay.status).toBe(200);
    expect(replay.data.idempotentReplay).toBe(true);
    expect(replay.data.pledge.id).toBe(first.data.pledge.id);
    expect(replay.data.pledge.paymentHash).toBe(first.data.pledge.paymentHash);

    const inspectorAfterReplay = await apiJson(ts.baseUrl, "GET", "/api/fiber/inspector");
    expect(inspectorAfterReplay.data.channelSummary.viewerPendingHoldCkb).toBe(10);
    expect(inspectorAfterReplay.data.channelSummary.viewerAvailableCkb).toBeCloseTo(
      viewerStartCkb - 10.001,
      6
    );

    // Start challenge (default 3s countdown locks pot immediately)
    const startRes = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/start`);
    expect(startRes.status).toBe(200);
    expect(startRes.data.challenge.status).toBe("countdown");

    // Pledge attempted after start MUST be rejected cleanly with 409!
    const late = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/pledges`, {
      viewerHandle: "@latecomer",
      amountCkb: 5,
      dareMessage: "Too late!",
    });
    expect(late.status).toBe(409);
    expect(late.data.code).toBe("PLEDGE_WINDOW_CLOSED");
  });

  it("6. Crash/Restart Reconciliation Watchdog resolves expired live/open challenges & stuck pledges directly from SQLite", async () => {
    const db = ts.runtime.store.getRawDb();
    const now = Date.now();
    const expiredLiveId = "ch_crash_live_1";
    const expiredOpenId = "ch_crash_open_2";
    const stuckWonId = "ch_crash_won_3";

    const pLive = generatePreimageAndHash();
    const pOpen = generatePreimageAndHash();
    const pWon = generatePreimageAndHash();

    // 6a. Insert expired `live` challenge with a `held` pledge directly into SQLite
    db.prepare(
      `INSERT INTO challenges (
        id, creator_handle, title, mode, status, verifier_label,
        target_goal, score, combo, max_combo, misses,
        duration_sec, pledge_window_sec, pledge_options_ckb_json,
        seed, created_at, opened_at, started_at, ends_at, fiber_mode
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 15, 180, '[1,5,10,25]', 'seed1', ?, ?, ?, ?, ?)`
    ).run(
      expiredLiveId,
      "@crashed_creator",
      "Expired Live Crash Test",
      "aim-rush",
      "live",
      "Server-Authoritative Aim Rush Engine",
      12,
      now - 60_000,
      now - 50_000,
      now - 30_000,
      now - 15_000,
      "simulated-fiber-protocol"
    );

    db.prepare(
      `INSERT INTO pledges (
        id, challenge_id, viewer_handle, dare_message,
        amount_shannons, fee_shannons, payment_hash, payment_preimage,
        receipt_token, invoice_string, invoice_status, payment_status,
        status, eligible_for_pot, custom_records_json, fiber_mode,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Received', 'Inflight', 'held', 1, '{}', 'simulated-fiber-protocol', ?, ?)`
    ).run(
      "plg_crash_live",
      expiredLiveId,
      "@kael",
      "Recovered after crash",
      ckbToShannons(5).toString(),
      SIMULATED_BASE_FEE_SHANNONS.toString(),
      pLive.paymentHash,
      pLive.paymentPreimage,
      "tok_live_1",
      "fibt5000000001pcrashlive",
      now - 45_000,
      now - 45_000
    );

    // 6b. Insert expired `open` challenge past pledge_deadline_at with `held` pledge
    db.prepare(
      `INSERT INTO challenges (
        id, creator_handle, title, mode, status, verifier_label,
        target_goal, score, combo, max_combo, misses,
        duration_sec, pledge_window_sec, pledge_options_ckb_json,
        seed, created_at, opened_at, pledge_deadline_at, fiber_mode
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 15, 180, '[1,5,10,25]', 'seed2', ?, ?, ?, ?)`
    ).run(
      expiredOpenId,
      "@afk_creator",
      "Expired Open Window Test",
      "aim-rush",
      "open",
      "Server-Authoritative Aim Rush Engine",
      12,
      now - 200_000,
      now - 190_000,
      now - 10_000,
      "simulated-fiber-protocol"
    );

    db.prepare(
      `INSERT INTO pledges (
        id, challenge_id, viewer_handle, dare_message,
        amount_shannons, fee_shannons, payment_hash, payment_preimage,
        receipt_token, invoice_string, invoice_status, payment_status,
        status, eligible_for_pot, custom_records_json, fiber_mode,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Received', 'Inflight', 'held', 1, '{}', 'simulated-fiber-protocol', ?, ?)`
    ).run(
      "plg_crash_open",
      expiredOpenId,
      "@sora",
      "Refund if never started",
      ckbToShannons(10).toString(),
      SIMULATED_BASE_FEE_SHANNONS.toString(),
      pOpen.paymentHash,
      pOpen.paymentPreimage,
      "tok_open_1",
      "fibt10000000001pcrashopen",
      now - 180_000,
      now - 180_000
    );

    // 6c. Insert already-`won` challenge with a stuck `settling` pledge
    db.prepare(
      `INSERT INTO challenges (
        id, creator_handle, title, mode, status, verifier_label,
        target_goal, score, combo, max_combo, misses,
        duration_sec, pledge_window_sec, pledge_options_ckb_json,
        seed, created_at, resolved_at, verdict_reason, fiber_mode
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 12, 12, 12, 0, 15, 180, '[1,5,10,25]', 'seed3', ?, ?, 'Won before restart', ?)`
    ).run(
      stuckWonId,
      "@winner",
      "Stuck Settlement Recovery",
      "aim-rush",
      "won",
      "Server-Authoritative Aim Rush Engine",
      12,
      now - 40_000,
      now - 10_000,
      "simulated-fiber-protocol"
    );

    db.prepare(
      `INSERT INTO pledges (
        id, challenge_id, viewer_handle, dare_message,
        amount_shannons, fee_shannons, payment_hash, payment_preimage,
        receipt_token, invoice_string, invoice_status, payment_status,
        status, eligible_for_pot, custom_records_json, fiber_mode,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Received', 'Inflight', 'settling', 1, '{}', 'simulated-fiber-protocol', ?, ?)`
    ).run(
      "plg_crash_won",
      stuckWonId,
      "@mira",
      "Resume settlement",
      ckbToShannons(7).toString(),
      SIMULATED_BASE_FEE_SHANNONS.toString(),
      pWon.paymentHash,
      pWon.paymentPreimage,
      "tok_won_1",
      "fibt7000000001pcrashwon",
      now - 35_000,
      now - 10_000
    );

    // Run watchdog reconciliation!
    const summary = await ts.runtime.watchdog.reconcileAll();
    expect(summary.failedLive).toBe(1);
    expect(summary.cancelledOpen).toBe(1);
    expect(summary.resumedSettlements).toBe(1);

    // Verify expired `live` -> `failed` & pledge -> `released`
    const liveCh = ts.runtime.store.getChallenge(expiredLiveId)!;
    const livePlg = ts.runtime.store.getPledge("plg_crash_live")!;
    expect(liveCh.status).toBe("failed");
    expect(livePlg.status).toBe("released");
    expect(livePlg.invoiceStatus).toBe("Cancelled");

    // Verify expired `open` -> `cancelled` & pledge -> `released`
    const openCh = ts.runtime.store.getChallenge(expiredOpenId)!;
    const openPlg = ts.runtime.store.getPledge("plg_crash_open")!;
    expect(openCh.status).toBe("cancelled");
    expect(openPlg.status).toBe("released");
    expect(openPlg.invoiceStatus).toBe("Cancelled");

    // Verify stuck `won` pledge resumed and settled to `paid`!
    const wonPlg = ts.runtime.store.getPledge("plg_crash_won")!;
    expect(wonPlg.status).toBe("paid");
    expect(wonPlg.invoiceStatus).toBe("Paid");
  });

  it("7a. code-sprint sandboxed VM verifier (bad code, infinite-loop timeout, winning solution -> Paid)", async () => {
    const created = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@coder",
      title: "Balanced Brackets Speedrun",
      mode: "code-sprint",
      puzzleId: "balanced-brackets",
      openImmediately: true,
    });
    expect(created.status).toBe(201);
    const chId = created.data.challenge.id;
    expect(created.data.challenge.puzzle.id).toBe("balanced-brackets");
    expect(created.data.challenge.puzzle.totalTests).toBe(6);

    const p1 = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/pledges`, {
      viewerHandle: "@devfan",
      amountCkb: 5,
      dareMessage: "Ship bug-free JS!",
    });
    expect(p1.status).toBe(201);

    await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/start`, { countdownSec: 0 });

    // Failing submission keeps challenge live
    const bad = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/submit-code`, {
      code: `function solve(s) { return true; }`,
    });
    expect(bad.status).toBe(200);
    expect(bad.data.won).toBe(false);
    expect(bad.data.evaluation.passedCount).toBeLessThan(6);
    expect(bad.data.challenge.status).toBe("live");

    // Infinite loop is bounded cleanly by 500ms VM timeout!
    const loop = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/submit-code`, {
      code: `function solve(s) { while (true) {} }`,
    });
    expect(loop.status).toBe(200);
    expect(loop.data.won).toBe(false);
    expect(loop.data.evaluation.caseResults[0].error).toMatch(/timed out/i);

    // Correct solution passes all sample + hidden tests -> wins & settles Hold Invoice!
    const good = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/submit-code`, {
      code: `
        function solve(s) {
          const stack = [];
          const pairs = { ')': '(', ']': '[', '}': '{' };
          for (const ch of s) {
            if (ch === '(' || ch === '[' || ch === '{') stack.push(ch);
            else if (pairs[ch]) {
              if (stack.pop() !== pairs[ch]) return false;
            }
          }
          return stack.length === 0;
        }
      `,
    });
    expect(good.status).toBe(200);
    expect(good.data.won).toBe(true);
    expect(good.data.evaluation.passedCount).toBe(6);
    expect(good.data.challenge.status).toBe("won");
    expect(good.data.challenge.pledges[0].status).toBe("paid");
  });

  it("7c. code-sprint sandbox blocks host-process access (process, require, Function) and fails safely", async () => {
    const puzzle = selectPuzzle("sandbox-security", "balanced-brackets");
    const attempts = [
      `function solve(s) { return typeof process !== "undefined" && process.version ? process.version : "no-process"; }`,
      `function solve(s) { return typeof require === "function" ? require("node:fs").readdirSync("/") : "no-require"; }`,
      `function solve(s) { return Function("return process.version")(); }`,
      `function solve(s) { const g = globalThis; return g.process ? "escaped" : "contained"; }`,
    ];
    for (const code of attempts) {
      const res = evaluateCodeSubmission(puzzle, code);
      expect(res.passed).toBe(false);
      // Nothing malicious may pass a case: every case is failed or skipped.
      expect(res.caseResults.every((c) => c.passed === false)).toBe(true);
    }
    // Infamous vm escape hatch via constructor also stays contained.
    const escape = evaluateCodeSubmission(
      puzzle,
      `function solve(s) { return this.constructor.constructor("return process.version")(); }`
    );
    expect(escape.passed).toBe(false);
  });

  it("7b. stream-quorum 2-of-3 Moderator Quorum (dedupes modName, resolves on 2 agreeing votes)", async () => {
    const created = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@elden_pro",
      title: "Beat Malenia No-Hit",
      mode: "stream-quorum",
      openImmediately: true,
    });
    expect(created.status).toBe(201);
    const chId = created.data.challenge.id;
    expect(created.data.challenge.verifierLabel).toBe("2-of-3 Moderator Quorum (Manual)");

    await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/pledges`, {
      viewerHandle: "@chat_vip",
      amountCkb: 10,
      dareMessage: "No summons!",
    });

    await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/start`, { countdownSec: 0 });

    // 1st vote: mod_alpha votes won -> still live (1/2)
    const v1 = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/quorum-vote`, {
      modName: "mod_alpha",
      verdict: "won",
    });
    expect(v1.status).toBe(200);
    expect(v1.data.resolved).toBe(false);
    expect(v1.data.quorum.wonVotes).toBe(1);
    expect(v1.data.challenge.status).toBe("live");

    // Duplicate vote from mod_alpha rejected with 409!
    const dup = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/quorum-vote`, {
      modName: "mod_alpha",
      verdict: "won",
    });
    expect(dup.status).toBe(409);
    expect(dup.data.code).toBe("DUPLICATE_MOD_VOTE");

    // Split vote: mod_beta votes failed -> still live (1 won, 1 failed)
    const v2 = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/quorum-vote`, {
      modName: "mod_beta",
      verdict: "failed",
    });
    expect(v2.status).toBe(200);
    expect(v2.data.resolved).toBe(false);
    expect(v2.data.challenge.status).toBe("live");

    // Deciding 2nd agreeing vote: mod_gamma votes won -> resolves WON & settles pledge!
    const v3 = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/quorum-vote`, {
      modName: "mod_gamma",
      verdict: "won",
    });
    expect(v3.status).toBe(200);
    expect(v3.data.resolved).toBe(true);
    expect(v3.data.quorum.wonVotes).toBe(2);
    expect(v3.data.challenge.status).toBe("won");
    expect(v3.data.challenge.pledges[0].status).toBe("paid");
  });

  it("8. Demo session seeding, Health, Fiber Inspector & honest mode-switching guardrails", async () => {
    const health = await apiJson(ts.baseUrl, "GET", "/api/health");
    expect(health.status).toBe(200);
    expect(health.data.ok).toBe(true);
    expect(health.data.mode).toBe("simulated-fiber-protocol");

    // Demo session seeds open Aim Rush with 2 real held pledges (@kael 5 CKB, @sora 10 CKB)
    const demo = await apiJson(ts.baseUrl, "POST", "/api/challenges/demo-session", {});
    expect(demo.status).toBe(201);
    expect(demo.data.challenge.status).toBe("open");
    expect(demo.data.challenge.mode).toBe("aim-rush");
    expect(demo.data.challenge.pledges).toHaveLength(2);
    expect(demo.data.challenge.pot.totalHeldCkb).toBe(15);
    expect(demo.data.challenge.pledges.map((p: any) => p.viewerHandle)).toEqual([
      "@kael",
      "@sora",
    ]);

    // Inspector tracks RPC ring buffer & honest fallbackReason
    const insp = await apiJson(ts.baseUrl, "GET", "/api/fiber/inspector");
    expect(insp.status).toBe(200);
    expect(insp.data.mode).toBe("simulated-fiber-protocol");
    expect(typeof insp.data.fallbackReason).toBe("string");
    expect(insp.data.recentRpcEvents.length).toBeGreaterThan(0);

    // Refuses to mislabel simulated mode as live-fiber-testnet when live nodes are absent!
    const switchLive = await apiJson(ts.baseUrl, "POST", "/api/fiber/mode", {
      mode: "live-fiber-testnet",
    });
    expect(switchLive.status).toBe(409);
    expect(switchLive.data.ok).toBe(false);
    expect(switchLive.data.mode).toBe("simulated-fiber-protocol");

    // Switching explicitly to simulated mode succeeds
    const switchSim = await apiJson(ts.baseUrl, "POST", "/api/fiber/mode", {
      mode: "simulated-fiber-protocol",
    });
    expect(switchSim.status).toBe(200);
    expect(switchSim.data.ok).toBe(true);
    expect(switchSim.data.mode).toBe("simulated-fiber-protocol");
  });

  it("9. Additional code-sprint puzzles (two-sum & run-length-encode), stream-quorum FAIL path & server countdown timer", async () => {
    // 9a. two-sum-indices puzzle
    const twoSum = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@coder2",
      title: "Two Sum Sprint",
      mode: "code-sprint",
      puzzleId: "two-sum-indices",
      openImmediately: true,
    });
    const tsId = twoSum.data.challenge.id;
    await apiJson(ts.baseUrl, "POST", `/api/challenges/${tsId}/start`, { countdownSec: 0 });
    const tsRes = await apiJson(ts.baseUrl, "POST", `/api/challenges/${tsId}/submit-code`, {
      code: `
        function solve(nums, target) {
          const seen = new Map();
          for (let i = 0; i < nums.length; i++) {
            const need = target - nums[i];
            if (seen.has(need)) return [seen.get(need), i];
            seen.set(nums[i], i);
          }
          return null;
        }
      `,
    });
    expect(tsRes.data.won).toBe(true);

    // 9b. run-length-encode puzzle
    const rle = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@coder3",
      title: "RLE Sprint",
      mode: "code-sprint",
      puzzleId: "run-length-encode",
      openImmediately: true,
    });
    const rleId = rle.data.challenge.id;
    await apiJson(ts.baseUrl, "POST", `/api/challenges/${rleId}/start`, { countdownSec: 0 });
    const rleRes = await apiJson(ts.baseUrl, "POST", `/api/challenges/${rleId}/submit-code`, {
      code: `
        function solve(s) {
          if (!s) return "";
          let out = "", count = 1;
          for (let i = 1; i <= s.length; i++) {
            if (s[i] === s[i - 1]) count++;
            else { out += s[i - 1] + count; count = 1; }
          }
          return out;
        }
      `,
    });
    expect(rleRes.data.won).toBe(true);

    // 9c. stream-quorum FAIL path refunds viewer & server countdown transitions countdown -> live
    const inspStart = await apiJson(ts.baseUrl, "GET", "/api/fiber/inspector");
    const viewerBefore = inspStart.data.channelSummary.viewerAvailableCkb;

    const sq = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@streamer",
      title: "Victory Royale Solo",
      mode: "stream-quorum",
      openImmediately: true,
    });
    const sqId = sq.data.challenge.id;
    await apiJson(ts.baseUrl, "POST", `/api/challenges/${sqId}/pledges`, {
      viewerHandle: "@fan",
      amountCkb: 15,
      dareMessage: "Win or refund!",
    });

    // Real 1s countdown timer -> transitions automatically to live
    const started = await apiJson(ts.baseUrl, "POST", `/api/challenges/${sqId}/start`, {
      countdownSec: 1,
    });
    expect(started.data.challenge.status).toBe("countdown");
    await new Promise((r) => setTimeout(r, 1150));

    const liveDetail = await apiJson(ts.baseUrl, "GET", `/api/challenges/${sqId}`);
    expect(liveDetail.data.challenge.status).toBe("live");

    // 2 moderators vote failed -> releases Hold Invoice & restores 100% Viewer balance
    await apiJson(ts.baseUrl, "POST", `/api/challenges/${sqId}/quorum-vote`, {
      modName: "mod_1",
      verdict: "failed",
    });
    const failVote = await apiJson(ts.baseUrl, "POST", `/api/challenges/${sqId}/quorum-vote`, {
      modName: "mod_2",
      verdict: "failed",
    });
    expect(failVote.data.resolved).toBe(true);
    expect(failVote.data.challenge.status).toBe("failed");
    expect(failVote.data.challenge.pledges[0].status).toBe("released");

    const inspEnd = await apiJson(ts.baseUrl, "GET", "/api/fiber/inspector");
    expect(inspEnd.data.channelSummary.viewerAvailableCkb).toBeCloseTo(viewerBefore, 6);
  });

  it("11/12. Partial / unconfirmed settlement keeps pledge in reconciling (never prematurely paid)", async () => {
    const created = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@coder",
      title: "Partial settle check",
      mode: "aim-rush",
      targetGoal: 1,
      durationSec: 30,
      openImmediately: true,
    });
    expect(created.status).toBe(201);
    const chId = created.data.challenge.id;

    const p1 = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/pledges`, {
      viewerHandle: "@fan_a", amountCkb: 5, dareMessage: "d1",
    });
    const p2 = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/pledges`, {
      viewerHandle: "@fan_b", amountCkb: 10, dareMessage: "d2",
    });
    expect(p1.status).toBe(201);
    expect(p2.status).toBe(201);
    const p2Hash = p2.data.pledge.paymentHash;

    // Simulate a second pledge whose settlement stays unconfirmed (Paid on
    // creator invoice but viewer payment still Inflight).
    const orig = ts.runtime.fiber.settleHoldInvoice.bind(ts.runtime.fiber);
    const stub = vi
      .spyOn(ts.runtime.fiber, "settleHoldInvoice")
      .mockImplementation(async (hash: any, pre: any, mode?: any) => {
        const res = await orig(hash, pre, mode);
        if (hash === p2Hash) {
          return { ...res, confirmed: false, paymentStatus: "Inflight" };
        }
        return res;
      });

    await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/start`, { countdownSec: 0 });
    const liveDetail = await apiJson(ts.baseUrl, "GET", `/api/challenges/${chId}`);
    const target = liveDetail.data.challenge.activeTargets[0];
    const hit = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/hit`, {
      targetId: target.id, x: target.x, y: target.y,
    });
    expect(hit.data.won).toBe(true);

    await new Promise((r) => setTimeout(r, 100));
    const detail = await apiJson(ts.baseUrl, "GET", `/api/challenges/${chId}`);
    stub.mockRestore();

    expect(detail.data.challenge.status).toBe("won");
    const pledges = detail.data.challenge.pledges;
    const rec1 = pledges.find((p: any) => p.id === p1.data.pledge.id);
    const rec2 = pledges.find((p: any) => p.id === p2.data.pledge.id);
    expect(rec1.status).toBe("paid");
    expect(rec2.status).toBe("reconciling");
    expect(detail.data.challenge.pot.paymentState).toBe("partial");
    expect(detail.data.challenge.pot.paidCount).toBe(1);
    expect(detail.data.challenge.pot.reconcilingCount).toBe(1);
  });

  it("13. Per-pledge transport pinning: sim pledge settles on simulator; live-tagged pledge refuses simulator fallback", async () => {
    const created = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@coder",
      title: "Transport pinning",
      mode: "aim-rush",
      targetGoal: 1,
      durationSec: 30,
      openImmediately: true,
    });
    const chId = created.data.challenge.id;
    const p = await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/pledges`, {
      viewerHandle: "@pinner", amountCkb: 5, dareMessage: "pin",
    });
    expect(p.status).toBe(201);
    const rec = ts.runtime.store.listPledgesForChallenge(chId)[0];
    expect(rec.fiberMode).toBe("simulated-fiber-protocol");

    // Simulated pledge settles cleanly when pinned to its original transport.
    const settled = await ts.runtime.fiber.settleHoldInvoice(
      rec.paymentHash as any,
      rec.paymentPreimage as any,
      "simulated-fiber-protocol"
    );
    expect(settled.confirmed).toBe(true);
    expect(settled.invoiceStatus).toBe("Paid");

    // A pledge tagged live-fiber-testnet must NEVER fall back to the
    // simulator: the live RPC call throws (no fnn reachable in tests).
    const ch2 = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@coder",
      title: "Pinned live pledge",
      mode: "aim-rush",
      targetGoal: 1,
      durationSec: 30,
      openImmediately: true,
    });
    const ch2Id = ch2.data.challenge.id;
    const p2 = await apiJson(ts.baseUrl, "POST", `/api/challenges/${ch2Id}/pledges`, {
      viewerHandle: "@livepin", amountCkb: 5, dareMessage: "pin",
    });
    expect(p2.status).toBe(201);
    const liveRec = ts.runtime.store.listPledgesForChallenge(ch2Id)[0];
    (ts.runtime.store as any).db
      .prepare("UPDATE pledges SET fiber_mode = ? WHERE id = ?")
      .run("live-fiber-testnet", liveRec.id);

    await expect(
      ts.runtime.fiber.settleHoldInvoice(
        liveRec.paymentHash as any,
        liveRec.paymentPreimage as any,
        "live-fiber-testnet"
      )
    ).rejects.toThrow();

    // Through the reconciler it ends up 'reconciling', not 'paid'.
    await ts.runtime.service.reconcileChallengePledges(ch2Id, "won");
    const after = ts.runtime.store.listPledgesForChallenge(ch2Id)[0];
    expect(after.status).toBe("reconciling");
  });

  it("14. Simulator ledger accounting invariant: available + pendingHold + creator + 2×reserve === totalFunding (750) across the lifecycle", async () => {
    const invariant = async (label: string) => {
      const insp = await apiJson(ts.baseUrl, "GET", "/api/fiber/inspector");
      const s = insp.data.channelSummary;
      const sum = s.viewerAvailableCkb + s.viewerPendingHoldCkb + s.creatorBalanceCkb + 2 * s.v2ReservePerSideCkb;
      expect({ label, sum }).toEqual({ label, sum: s.totalFundingCkb });
      expect(s.totalFundingCkb).toBeCloseTo(750, 2);
    };

    await invariant("before pledging");

    const created = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@coder",
      title: "Ledger invariant",
      mode: "aim-rush",
      targetGoal: 1,
      durationSec: 30,
      openImmediately: true,
    });
    const chId = created.data.challenge.id;
    await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/pledges`, {
      viewerHandle: "@ledger", amountCkb: 10, dareMessage: "inv",
    });
    await invariant("hold active");

    await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/start`, { countdownSec: 0 });
    const liveDetail = await apiJson(ts.baseUrl, "GET", `/api/challenges/${chId}`);
    const target = liveDetail.data.challenge.activeTargets[0];
    await apiJson(ts.baseUrl, "POST", `/api/challenges/${chId}/hit`, {
      targetId: target.id, x: target.x, y: target.y,
    });
    await new Promise((r) => setTimeout(r, 100));
    await invariant("after win settlement");

    const ch2 = await apiJson(ts.baseUrl, "POST", "/api/challenges", {
      creatorHandle: "@coder",
      title: "Ledger invariant 2",
      mode: "aim-rush",
      targetGoal: 1,
      durationSec: 30,
      openImmediately: true,
    });
    const ch2Id = ch2.data.challenge.id;
    await apiJson(ts.baseUrl, "POST", `/api/challenges/${ch2Id}/pledges`, {
      viewerHandle: "@ledger2", amountCkb: 10, dareMessage: "inv2",
    });
    await apiJson(ts.baseUrl, "POST", `/api/challenges/${ch2Id}/forfeit`);
    await new Promise((r) => setTimeout(r, 100));
    await invariant("after cancel/release");
  });
});
