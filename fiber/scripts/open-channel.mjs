#!/usr/bin/env node
import {
  BOTTLE_RELAY_MULTIADDR,
  CREATOR_RPC_URL,
  FAUCET_URL,
  SHANNONS_PER_CKB,
  VIEWER_RPC_URL,
  encodeCkbTestnetAddress,
  getOnChainCapacity,
  isChannelReady,
  rpcCall,
  shannonsToCkb,
  sleep,
} from "./lib.mjs";

const FUNDING_AMOUNT_HEX = "0xba43b7400"; // 500 CKB = 50_000_000_000 shannons
const VIEWER_MIN_CKB = 501n * SHANNONS_PER_CKB; // 500 CKB funding + fee headroom
const CREATOR_MIN_CKB = 101n * SHANNONS_PER_CKB; // 100 CKB auto-accept reserve + fee headroom

function pickCreatorMultiaddr(creatorInfo) {
  const addrs = Array.isArray(creatorInfo?.addresses) ? creatorInfo.addresses : [];
  const preferred =
    addrs.find((a) => a.includes("/ip4/127.0.0.1/tcp/")) ||
    addrs.find((a) => a.includes("/ip4/")) ||
    addrs[0];
  if (!preferred) {
    throw new Error(
      "Creator node_info.addresses is empty. Ensure announce_listening_addr and announce_private_addr are true.",
    );
  }
  return preferred;
}

async function waitForPeer(rpcUrl, targetPubkey, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await rpcCall(rpcUrl, "list_peers", []);
    const peers = res?.peers ?? [];
    if (peers.some((p) => p.pubkey === targetPubkey)) {
      return peers;
    }
    await sleep(300);
  }
  const res = await rpcCall(rpcUrl, "list_peers", []);
  return res?.peers ?? [];
}

async function main() {
  const waitFlag = process.argv.includes("--wait");
  const skipRelay = process.argv.includes("--no-relay");

  const [creatorInfo, viewerInfo] = await Promise.all([
    rpcCall(CREATOR_RPC_URL, "node_info", []),
    rpcCall(VIEWER_RPC_URL, "node_info", []),
  ]);

  const creatorAddr = encodeCkbTestnetAddress(creatorInfo.default_funding_lock_script);
  const viewerAddr = encodeCkbTestnetAddress(viewerInfo.default_funding_lock_script);
  const creatorMultiaddr = pickCreatorMultiaddr(creatorInfo);

  // 1. Connect viewer -> creator
  await rpcCall(VIEWER_RPC_URL, "connect_peer", [
    { address: creatorMultiaddr, save: true },
  ]);
  const peers = await waitForPeer(VIEWER_RPC_URL, creatorInfo.pubkey, 8_000);
  const creatorConnected = peers.some((p) => p.pubkey === creatorInfo.pubkey);

  // 2. Optionally connect to public Testnet relay bottle.fiber.channel
  let relayResult = { attempted: !skipRelay, connected: false, multiaddr: BOTTLE_RELAY_MULTIADDR };
  if (!skipRelay) {
    try {
      await rpcCall(VIEWER_RPC_URL, "connect_peer", [
        { address: BOTTLE_RELAY_MULTIADDR, save: false },
      ]);
      relayResult.connected = true;
    } catch (err) {
      relayResult.error = err.message;
    }
  }

  // 3. Check existing channels between viewer and creator
  const existing = await rpcCall(VIEWER_RPC_URL, "list_channels", [
    { pubkey: creatorInfo.pubkey },
  ]);
  const channels = existing?.channels ?? [];
  const readyChannel = channels.find(isChannelReady);
  if (readyChannel) {
    console.log(
      JSON.stringify(
        {
          status: "channel_ready",
          creator_connected: creatorConnected,
          relay: relayResult,
          channel: {
            ...readyChannel,
            local_balance_ckb: shannonsToCkb(readyChannel.local_balance),
            remote_balance_ckb: shannonsToCkb(readyChannel.remote_balance),
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  const pendingRes = await rpcCall(VIEWER_RPC_URL, "list_channels", [
    { pubkey: creatorInfo.pubkey, only_pending: true },
  ]);
  const activePending = (pendingRes?.channels ?? []).filter((ch) => !ch.failure_detail);
  if (activePending.length > 0) {
    console.log(
      JSON.stringify(
        {
          status: "channel_pending",
          creator_connected: creatorConnected,
          relay: relayResult,
          pending_channels: activePending,
        },
        null,
        2,
      ),
    );
    return;
  }

  // 4. Verify Testnet CKB on-chain funding for both viewer (opener) & creator (auto-acceptor)
  const [viewerBal, creatorBal] = await Promise.all([
    getOnChainCapacity(viewerInfo.default_funding_lock_script),
    getOnChainCapacity(creatorInfo.default_funding_lock_script),
  ]);

  const needsFunding = [];
  if (viewerBal.shannons < VIEWER_MIN_CKB) {
    needsFunding.push({
      role: "viewer",
      address: viewerAddr,
      current_ckb: viewerBal.ckb,
      required_ckb: "501+",
      reason: "Channel opener funds 500 CKB (0xba43b7400 shannons) + on-chain tx fee",
    });
  }
  if (creatorBal.shannons < CREATOR_MIN_CKB) {
    needsFunding.push({
      role: "creator",
      address: creatorAddr,
      current_ckb: creatorBal.ckb,
      required_ckb: "101+",
      reason: "Channel auto-acceptor needs 100 CKB reserved capacity + tx fee (fnn v0.10.1 V2 commitment lock)",
    });
  }

  if (needsFunding.length > 0) {
    console.log(
      JSON.stringify(
        {
          status: "awaiting_testnet_faucet_funding",
          creator_connected: creatorConnected,
          creator_multiaddr: creatorMultiaddr,
          relay: relayResult,
          faucet_url: FAUCET_URL,
          nodes: {
            viewer: {
              pubkey: viewerInfo.pubkey,
              ckb_testnet_address: viewerAddr,
              onchain_ckb: viewerBal.ckb,
            },
            creator: {
              pubkey: creatorInfo.pubkey,
              ckb_testnet_address: creatorAddr,
              onchain_ckb: creatorBal.ckb,
            },
          },
          needs_funding: needsFunding,
          next_step:
            "Claim Testnet CKB at https://faucet.nervos.org/ for the listed address(es), then re-run `node fiber/scripts/open-channel.mjs --wait`.",
        },
        null,
        2,
      ),
    );
    return;
  }

  // 5. Open direct private channel: Viewer -> Creator (500 CKB)
  const openRes = await rpcCall(VIEWER_RPC_URL, "open_channel", [
    {
      pubkey: creatorInfo.pubkey,
      funding_amount: FUNDING_AMOUNT_HEX,
      public: false,
    },
  ]);

  let latestChannel = null;
  const pollTimeoutMs = waitFlag ? 240_000 : 10_000;
  const deadline = Date.now() + pollTimeoutMs;
  while (Date.now() < deadline) {
    await sleep(2_000);
    const list = await rpcCall(VIEWER_RPC_URL, "list_channels", [
      { pubkey: creatorInfo.pubkey },
    ]);
    const all = list?.channels ?? [];
    latestChannel = all.find(isChannelReady) ?? all[all.length - 1] ?? null;
    if (!latestChannel) {
      const pend = await rpcCall(VIEWER_RPC_URL, "list_channels", [
        { pubkey: creatorInfo.pubkey, only_pending: true },
      ]);
      latestChannel = (pend?.channels ?? []).at(-1) ?? null;
    }
    if (latestChannel && (isChannelReady(latestChannel) || latestChannel.failure_detail)) {
      break;
    }
  }

  console.log(
    JSON.stringify(
      {
        status: latestChannel && isChannelReady(latestChannel) ? "channel_ready" : "channel_opened",
        creator_connected: creatorConnected,
        relay: relayResult,
        temporary_channel_id: openRes?.temporary_channel_id ?? null,
        funding_amount_hex: FUNDING_AMOUNT_HEX,
        funding_amount_ckb: "500",
        channel: latestChannel,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error("open-channel failed:", err.message || err);
  process.exit(1);
});
