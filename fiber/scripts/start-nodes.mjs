#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  CREATOR_DIR,
  CREATOR_RPC_URL,
  DATA_DIR,
  DEFAULT_KEY_PASSWORD,
  FNN_BIN,
  VIEWER_DIR,
  VIEWER_RPC_URL,
  encodeCkbTestnetAddress,
  getOnChainCapacity,
  rpcCall,
  sleep,
} from "./lib.mjs";

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readPidFile(pidFile) {
  if (!fs.existsSync(pidFile)) return null;
  const parsed = Number.parseInt(fs.readFileSync(pidFile, "utf8").trim(), 10);
  return Number.isInteger(parsed) ? parsed : null;
}

function tailFile(filePath, lines = 25) {
  if (!fs.existsSync(filePath)) return "";
  const content = fs.readFileSync(filePath, "utf8");
  return content.split("\n").slice(-lines).join("\n");
}

async function tryNodeInfo(rpcUrl) {
  try {
    return await rpcCall(rpcUrl, "node_info", []);
  } catch {
    return null;
  }
}

async function startOrReuseNode({ role, nodeDir, rpcUrl }) {
  const pidFile = path.join(DATA_DIR, `${role}.pid`);
  const logFile = path.join(DATA_DIR, `${role}.log`);
  const configPath = path.join(nodeDir, "config.yml");

  // 1. Check if RPC is already responding (idempotent reuse)
  const existingInfo = await tryNodeInfo(rpcUrl);
  if (existingInfo) {
    const existingPid = readPidFile(pidFile);
    console.error(`[${role}] already running on ${rpcUrl} (pid=${existingPid ?? "unknown"}), reusing.`);
    return { info: existingInfo, pid: existingPid, status: "reused", logFile, pidFile };
  }

  if (!fs.existsSync(FNN_BIN)) {
    throw new Error(`fnn binary missing at ${FNN_BIN}. Run setup-nodes.mjs first.`);
  }
  if (!fs.existsSync(configPath)) {
    throw new Error(`Node config missing at ${configPath}. Run setup-nodes.mjs first.`);
  }

  // Clean up stale pid file if previous process exited
  const prevPid = readPidFile(pidFile);
  if (prevPid && !isPidAlive(prevPid)) {
    fs.rmSync(pidFile, { force: true });
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const logFd = fs.openSync(logFile, "a");
  const child = spawn(FNN_BIN, ["-c", configPath, "-d", nodeDir], {
    detached: true,
    stdio: ["ignore", logFd, logFd],
    env: {
      ...process.env,
      FIBER_SECRET_KEY_PASSWORD: DEFAULT_KEY_PASSWORD,
      RUST_LOG: process.env.RUST_LOG || "info",
    },
  });
  child.unref();
  fs.closeSync(logFd);

  fs.writeFileSync(pidFile, `${child.pid}\n`, "utf8");
  console.error(`[${role}] started fnn (pid=${child.pid}), waiting for RPC ${rpcUrl}...`);

  // Wait up to 30 seconds for JSON-RPC node_info to respond
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const info = await tryNodeInfo(rpcUrl);
    if (info) {
      return { info, pid: child.pid, status: "started", logFile, pidFile };
    }
    if (!isPidAlive(child.pid)) {
      const logTail = tailFile(logFile, 30);
      throw new Error(
        `[${role}] fnn exited prematurely (pid=${child.pid}). Recent log (${logFile}):\n${logTail}`,
      );
    }
    await sleep(400);
  }

  const logTail = tailFile(logFile, 30);
  throw new Error(
    `[${role}] timed out waiting for node_info on ${rpcUrl}. Recent log (${logFile}):\n${logTail}`,
  );
}

async function enrichNodeResult(role, nodeDir, rpcUrl, result) {
  const lockScript = result.info?.default_funding_lock_script ?? null;
  const ckbAddress = lockScript ? encodeCkbTestnetAddress(lockScript) : null;
  let onchain = null;
  if (lockScript) {
    try {
      onchain = await getOnChainCapacity(lockScript);
    } catch {
      onchain = null;
    }
    const addrMetaPath = path.join(nodeDir, "address.json");
    fs.writeFileSync(
      addrMetaPath,
      JSON.stringify(
        {
          role,
          node_name: result.info.node_name,
          pubkey: result.info.pubkey,
          ckb_testnet_address: ckbAddress,
          default_funding_lock_script: lockScript,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  }

  return {
    ...result.info,
    rpc_url: rpcUrl,
    pid: result.pid,
    process_status: result.status,
    ckb_testnet_address: ckbAddress,
    onchain_ckb: onchain ? `${onchain.ckb} CKB` : "unknown",
  };
}

async function main() {
  const [creatorRes, viewerRes] = await Promise.all([
    startOrReuseNode({ role: "creator", nodeDir: CREATOR_DIR, rpcUrl: CREATOR_RPC_URL }),
    startOrReuseNode({ role: "viewer", nodeDir: VIEWER_DIR, rpcUrl: VIEWER_RPC_URL }),
  ]);

  const [creator, viewer] = await Promise.all([
    enrichNodeResult("creator", CREATOR_DIR, CREATOR_RPC_URL, creatorRes),
    enrichNodeResult("viewer", VIEWER_DIR, VIEWER_RPC_URL, viewerRes),
  ]);

  console.log(JSON.stringify({ creator, viewer }, null, 2));
}

main().catch((err) => {
  console.error("start-nodes failed:", err.message || err);
  process.exit(1);
});
