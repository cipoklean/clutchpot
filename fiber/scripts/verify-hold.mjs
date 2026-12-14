#!/usr/bin/env node
import crypto from "node:crypto";
import {
  CREATOR_RPC_URL,
  FAUCET_URL,
  VIEWER_RPC_URL,
  bytesToHex,
  encodeCkbTestnetAddress,
  getOnChainCapacity,
  isChannelReady,
  rpcCall,
  shannonsToCkb,
  sleep,
} from "./lib.mjs";

const TEST_AMOUNT_HEX = "0x5f5e100"; // 1 CKB = 100,000,000 shannons
const TEST_AMOUNT_SHANNONS = 100_000_000n;
const MIN_OUTBOUND_FOR_BOTH_PATHS = 2n * TEST_AMOUNT_SHANNONS; // 2 CKB headroom for win + fail proofs
// fnn v0.10.1 PaymentCustomRecords requires U32Hex keys: 4097 === 0x1001
const DARE_CUSTOM_RECORD_KEY = "0x1001";

function generatePreimageAndHash() {
  const preimageBytes = crypto.randomBytes(32);
  const hashBytes = crypto.createHash("sha256").update(preimageBytes).digest();
  return {
    payment_preimage: bytesToHex(preimageBytes, true),
    payment_hash: bytesToHex(hashBytes, true),
  };
}

function encodeDareRecord(payload) {
  return `0x${Buffer.from(JSON.stringify(payload), "utf8").toString("hex")}`;
}

async function pollUntil(fn, predicate, { timeoutMs = 30_000, intervalMs = 500, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await fn();
    if (predicate(last)) {
      return last;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}. Last value: ${JSON.stringify(last)}`);
}

async function getChannelById(rpcUrl, channelId) {
  const res = await rpcCall(rpcUrl, "list_channels", [{}]);
  return (res?.channels ?? []).find((c) => c.channel_id === channelId) ?? null;
}

async function runUnfundedHoldInvoiceChecks(creatorInfo, viewerInfo, creatorBal, viewerBal, channels, peers) {
  const { payment_hash } = generatePreimageAndHash();

  // 1. Live hold invoice creation (payment_hash only, no payment_preimage)
  const created = await rpcCall(CREATOR_RPC_URL, "new_invoice", [
    {
      payment_hash,
      hash_algorithm: "sha256",
      amount: TEST_AMOUNT_HEX,
      currency: "Fibt",
      description: "Clutch Pot Win Proof (Hold Invoice RPC Verification)",
    },
  ]);

  // 2. Live parse_invoice
  const parsed = await rpcCall(CREATOR_RPC_URL, "parse_invoice", [
    { invoice: created.invoice_address },
  ]);

  // 3. Live get_invoice -> expect Open
  const fetchedOpen = await rpcCall(CREATOR_RPC_URL, "get_invoice", [
    { payment_hash },
  ]);
  if (fetchedOpen.status !== "Open") {
    throw new Error(`Expected hold invoice status Open, got ${fetchedOpen.status}`);
  }

  // 4. Live cancel_invoice -> expect Cancelled
  const cancelled = await rpcCall(CREATOR_RPC_URL, "cancel_invoice", [
    { payment_hash },
  ]);
  if (cancelled.status !== "Cancelled") {
    throw new Error(`Expected hold invoice status Cancelled after cancel_invoice, got ${cancelled.status}`);
  }

  // 5. Live get_invoice after cancel -> confirm persisted Cancelled
  const fetchedCancelled = await rpcCall(CREATOR_RPC_URL, "get_invoice", [
    { payment_hash },
  ]);
  if (fetchedCancelled.status !== "Cancelled") {
    throw new Error(`Expected persisted status Cancelled, got ${fetchedCancelled.status}`);
  }

  const creatorAddr = encodeCkbTestnetAddress(creatorInfo.default_funding_lock_script);
  const viewerAddr = encodeCkbTestnetAddress(viewerInfo.default_funding_lock_script);

  return {
    mode: "rpc_verified_awaiting_faucet_funding",
    funded_channel_ready: false,
    nodes: {
      creator: {
        rpc_url: CREATOR_RPC_URL,
        version: creatorInfo.version,
        node_name: creatorInfo.node_name,
        pubkey: creatorInfo.pubkey,
        ckb_testnet_address: creatorAddr,
        onchain_ckb: creatorBal.ckb,
      },
      viewer: {
        rpc_url: VIEWER_RPC_URL,
        version: viewerInfo.version,
        node_name: viewerInfo.node_name,
        pubkey: viewerInfo.pubkey,
        ckb_testnet_address: viewerAddr,
        onchain_ckb: viewerBal.ckb,
        connected_to_creator: peers.some((p) => p.pubkey === creatorInfo.pubkey),
        channel_count: channels.length,
      },
    },
    verified_live_rpcs: {
      node_info: "PASS (creator 8227 & viewer 8229)",
      list_peers: `PASS (${peers.length} peer(s) on viewer)`,
      list_channels: `PASS (${channels.length} channel(s) between viewer and creator)`,
      new_invoice_hold: {
        status: "PASS",
        payment_hash,
        currency: created.invoice.currency,
        amount: created.invoice.amount,
        hash_algorithm: "sha256",
        invoice_address: created.invoice_address,
      },
      parse_invoice: {
        status: "PASS",
        parsed_payment_hash: parsed.invoice.data.payment_hash,
        parsed_amount: parsed.invoice.amount,
        matches_created: parsed.invoice.data.payment_hash === payment_hash,
      },
      get_invoice_open: {
        status: "PASS",
        invoice_status: fetchedOpen.status,
      },
      cancel_invoice: {
        status: "PASS",
        invoice_status: cancelled.status,
        verified_after_cancel: fetchedCancelled.status,
      },
    },
    funding_required: {
      faucet_url: FAUCET_URL,
      viewer_address: viewerAddr,
      viewer_needed_ckb: "501+ CKB (500 CKB channel funding + tx fee)",
      creator_address: creatorAddr,
      creator_needed_ckb: "101+ CKB (100 CKB auto-accept channel reserve + tx fee)",
      next_steps: [
        "1. Claim Testnet CKB at https://faucet.nervos.org/ for both addresses above.",
        "2. Run `node fiber/scripts/open-channel.mjs --wait` to open the 500 CKB private Viewer -> Creator channel.",
        "3. Re-run `node fiber/scripts/verify-hold.mjs` to execute the full funded Win (settle_invoice) & Fail/Release (cancel_invoice) HTLC lifecycles.",
      ],
    },
  };
}

async function runFundedHoldLifecycle(creatorInfo, viewerInfo, readyChannel) {
  const channelId = readyChannel.channel_id;

  // === WIN PATH: Hold Invoice -> Pay -> Received -> Settle (reveal preimage) -> Paid / Success ===
  const winSecret = generatePreimageAndHash();
  const winCreated = await rpcCall(CREATOR_RPC_URL, "new_invoice", [
    {
      payment_hash: winSecret.payment_hash,
      hash_algorithm: "sha256",
      amount: TEST_AMOUNT_HEX,
      currency: "Fibt",
      description: "Clutch Pot Win Proof",
    },
  ]);

  const winParsed = await rpcCall(CREATOR_RPC_URL, "parse_invoice", [
    { invoice: winCreated.invoice_address },
  ]);

  const viewerBeforeWin = await getChannelById(VIEWER_RPC_URL, channelId);
  const creatorBeforeWin = await getChannelById(CREATOR_RPC_URL, channelId);

  const winDryRun = await rpcCall(VIEWER_RPC_URL, "send_payment", [
    {
      invoice: winCreated.invoice_address,
      dry_run: true,
    },
  ]);

  const darePayload = {
    app: "clutch-pot",
    mode: "win-proof",
    dare: "Land 360 no-scope clutch",
    ts: Date.now(),
  };
  const winPaymentInit = await rpcCall(VIEWER_RPC_URL, "send_payment", [
    {
      invoice: winCreated.invoice_address,
      custom_records: {
        [DARE_CUSTOM_RECORD_KEY]: encodeDareRecord(darePayload),
      },
    },
  ]);

  const winInvoiceReceived = await pollUntil(
    () => rpcCall(CREATOR_RPC_URL, "get_invoice", [{ payment_hash: winSecret.payment_hash }]),
    (inv) => inv.status === "Received",
    { label: "Win path creator invoice Received" },
  );

  const winPaymentInflight = await rpcCall(VIEWER_RPC_URL, "get_payment", [
    { payment_hash: winSecret.payment_hash },
  ]);

  await rpcCall(CREATOR_RPC_URL, "settle_invoice", [
    {
      payment_hash: winSecret.payment_hash,
      payment_preimage: winSecret.payment_preimage,
    },
  ]);

  const winInvoicePaid = await pollUntil(
    () => rpcCall(CREATOR_RPC_URL, "get_invoice", [{ payment_hash: winSecret.payment_hash }]),
    (inv) => inv.status === "Paid",
    { label: "Win path creator invoice Paid" },
  );

  const winPaymentSuccess = await pollUntil(
    () => rpcCall(VIEWER_RPC_URL, "get_payment", [{ payment_hash: winSecret.payment_hash }]),
    (pay) => pay.status === "Success",
    { label: "Win path viewer payment Success" },
  );

  const viewerAfterWin = await getChannelById(VIEWER_RPC_URL, channelId);
  const creatorAfterWin = await getChannelById(CREATOR_RPC_URL, channelId);

  const viewerWinDelta = BigInt(viewerAfterWin.local_balance) - BigInt(viewerBeforeWin.local_balance);
  const creatorWinDelta = BigInt(creatorAfterWin.local_balance) - BigInt(creatorBeforeWin.local_balance);

  // === FAIL / RELEASE PATH: Hold Invoice -> Pay -> Received/Inflight -> Cancel -> Cancelled/Failed & Balance Restored ===
  const failSecret = generatePreimageAndHash();
  const failCreated = await rpcCall(CREATOR_RPC_URL, "new_invoice", [
    {
      payment_hash: failSecret.payment_hash,
      hash_algorithm: "sha256",
      amount: TEST_AMOUNT_HEX,
      currency: "Fibt",
      description: "Clutch Pot Fail Release Proof",
    },
  ]);

  const viewerBeforeFail = await getChannelById(VIEWER_RPC_URL, channelId);
  const creatorBeforeFail = await getChannelById(CREATOR_RPC_URL, channelId);

  const failDarePayload = {
    app: "clutch-pot",
    mode: "fail-release-proof",
    dare: "Survive boss fight no-hit",
    ts: Date.now(),
  };
  await rpcCall(VIEWER_RPC_URL, "send_payment", [
    {
      invoice: failCreated.invoice_address,
      custom_records: {
        [DARE_CUSTOM_RECORD_KEY]: encodeDareRecord(failDarePayload),
      },
    },
  ]);

  const failInvoiceReceived = await pollUntil(
    () => rpcCall(CREATOR_RPC_URL, "get_invoice", [{ payment_hash: failSecret.payment_hash }]),
    (inv) => inv.status === "Received",
    { label: "Fail path creator invoice Received" },
  );

  const failPaymentInflight = await rpcCall(VIEWER_RPC_URL, "get_payment", [
    { payment_hash: failSecret.payment_hash },
  ]);

  const failInvoiceCancelled = await rpcCall(CREATOR_RPC_URL, "cancel_invoice", [
    { payment_hash: failSecret.payment_hash },
  ]);

  const failPaymentFailed = await pollUntil(
    () => rpcCall(VIEWER_RPC_URL, "get_payment", [{ payment_hash: failSecret.payment_hash }]),
    (pay) => pay.status === "Failed",
    { label: "Fail path viewer payment Failed" },
  );

  const viewerAfterFail = await getChannelById(VIEWER_RPC_URL, channelId);
  const creatorAfterFail = await getChannelById(CREATOR_RPC_URL, channelId);

  const viewerFailRestored =
    BigInt(viewerAfterFail.local_balance) === BigInt(viewerBeforeFail.local_balance) &&
    BigInt(viewerAfterFail.offered_tlc_balance) === 0n;
  const creatorFailRestored =
    BigInt(creatorAfterFail.local_balance) === BigInt(creatorBeforeFail.local_balance) &&
    BigInt(creatorAfterFail.received_tlc_balance) === 0n;

  return {
    mode: "full_funded_hold_invoice_e2e_verified",
    funded_channel_ready: true,
    channel_id: channelId,
    nodes: {
      creator: {
        rpc_url: CREATOR_RPC_URL,
        version: creatorInfo.version,
        node_name: creatorInfo.node_name,
        pubkey: creatorInfo.pubkey,
      },
      viewer: {
        rpc_url: VIEWER_RPC_URL,
        version: viewerInfo.version,
        node_name: viewerInfo.node_name,
        pubkey: viewerInfo.pubkey,
      },
    },
    win_path: {
      status:
        winInvoicePaid.status === "Paid" &&
        winPaymentSuccess.status === "Success" &&
        creatorWinDelta === TEST_AMOUNT_SHANNONS
          ? "PASS"
          : "FAIL",
      payment_hash: winSecret.payment_hash,
      payment_preimage: winSecret.payment_preimage,
      parsed_payment_hash: winParsed.invoice.data.payment_hash,
      dry_run_status: winDryRun.status,
      dry_run_fee: winDryRun.fee,
      custom_record_key: `${DARE_CUSTOM_RECORD_KEY} (4097)`,
      initial_payment_status: winPaymentInit.status,
      held_invoice_status: winInvoiceReceived.status,
      inflight_payment_status: winPaymentInflight.status,
      settled_invoice_status: winInvoicePaid.status,
      final_payment_status: winPaymentSuccess.status,
      viewer_learned_preimage: winPaymentSuccess.payment_preimage === winSecret.payment_preimage,
      viewer_local_balance_before_ckb: shannonsToCkb(viewerBeforeWin.local_balance),
      viewer_local_balance_after_ckb: shannonsToCkb(viewerAfterWin.local_balance),
      viewer_delta_shannons: viewerWinDelta.toString(),
      creator_local_balance_before_ckb: shannonsToCkb(creatorBeforeWin.local_balance),
      creator_local_balance_after_ckb: shannonsToCkb(creatorAfterWin.local_balance),
      creator_delta_shannons: creatorWinDelta.toString(),
    },
    fail_release_path: {
      status:
        failInvoiceCancelled.status === "Cancelled" &&
        failPaymentFailed.status === "Failed" &&
        viewerFailRestored &&
        creatorFailRestored
          ? "PASS"
          : "FAIL",
      payment_hash: failSecret.payment_hash,
      held_invoice_status: failInvoiceReceived.status,
      inflight_payment_status: failPaymentInflight.status,
      cancelled_invoice_status: failInvoiceCancelled.status,
      final_payment_status: failPaymentFailed.status,
      failed_error: failPaymentFailed.failed_error ?? null,
      viewer_balance_restored: viewerFailRestored,
      creator_balance_restored: creatorFailRestored,
      viewer_local_balance_before_ckb: shannonsToCkb(viewerBeforeFail.local_balance),
      viewer_local_balance_after_ckb: shannonsToCkb(viewerAfterFail.local_balance),
      creator_local_balance_before_ckb: shannonsToCkb(creatorBeforeFail.local_balance),
      creator_local_balance_after_ckb: shannonsToCkb(creatorAfterFail.local_balance),
    },
  };
}

async function main() {
  // 1. Verify both node_info RPCs respond
  const [creatorInfo, viewerInfo] = await Promise.all([
    rpcCall(CREATOR_RPC_URL, "node_info", []),
    rpcCall(VIEWER_RPC_URL, "node_info", []),
  ]);

  const [peersRes, channelsRes, creatorBal, viewerBal] = await Promise.all([
    rpcCall(VIEWER_RPC_URL, "list_peers", []),
    rpcCall(VIEWER_RPC_URL, "list_channels", [{ pubkey: creatorInfo.pubkey }]),
    getOnChainCapacity(creatorInfo.default_funding_lock_script).catch(() => ({
      shannons: 0n,
      ckb: "unknown",
    })),
    getOnChainCapacity(viewerInfo.default_funding_lock_script).catch(() => ({
      shannons: 0n,
      ckb: "unknown",
    })),
  ]);

  const peers = peersRes?.peers ?? [];
  const channels = channelsRes?.channels ?? [];
  const readyChannel = channels.find(
    (ch) => isChannelReady(ch) && BigInt(ch.local_balance ?? 0) >= MIN_OUTBOUND_FOR_BOTH_PATHS,
  );

  const report = readyChannel
    ? await runFundedHoldLifecycle(creatorInfo, viewerInfo, readyChannel)
    : await runUnfundedHoldInvoiceChecks(creatorInfo, viewerInfo, creatorBal, viewerBal, channels, peers);

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error("verify-hold failed:", err.message || err);
  process.exit(1);
});
