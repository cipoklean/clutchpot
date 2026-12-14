#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  AUTO_ACCEPT_CKB_SHANNONS,
  BIN_DIR,
  CKB_TESTNET_RPC_URL,
  CREATOR_DIR,
  CREATOR_P2P_ADDR,
  CREATOR_RPC_URL,
  DATA_DIR,
  FAUCET_URL,
  FNN_BIN,
  FNN_RELEASE_URL,
  FNN_VERSION,
  TESTNET_CONFIG_URL,
  VIEWER_DIR,
  VIEWER_P2P_ADDR,
  VIEWER_RPC_URL,
  deriveLockScriptFromPrivkeyHex,
  encodeCkbTestnetAddress,
  getOnChainCapacity,
  rpcCall,
} from "./lib.mjs";

async function ensureFnnBinary() {
  if (fs.existsSync(FNN_BIN)) {
    fs.chmodSync(FNN_BIN, 0o755);
    return;
  }

  console.log(`Downloading fnn ${FNN_VERSION} from ${FNN_RELEASE_URL}...`);
  fs.mkdirSync(BIN_DIR, { recursive: true });
  const res = await fetch(FNN_RELEASE_URL);
  if (!res.ok) {
    throw new Error(`Failed to download fnn binary: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const tmpArchive = path.join(os.tmpdir(), `fnn-${FNN_VERSION}-${process.pid}.tar.gz`);
  fs.writeFileSync(tmpArchive, buf);
  try {
    execFileSync("tar", ["-xzf", tmpArchive, "-C", BIN_DIR], { stdio: "inherit" });
  } finally {
    fs.rmSync(tmpArchive, { force: true });
  }

  if (!fs.existsSync(FNN_BIN)) {
    throw new Error(`Expected fnn binary at ${FNN_BIN} after extraction`);
  }
  fs.chmodSync(FNN_BIN, 0o755);
}

async function fetchTestnetConfigTemplate() {
  try {
    const res = await fetch(TESTNET_CONFIG_URL);
    if (res.ok) {
      return await res.text();
    }
  } catch {
    // Fall back to bundled template extracted from the official release tarball
  }
  const bundled = path.join(BIN_DIR, "config", "testnet", "config.yml");
  if (fs.existsSync(bundled)) {
    return fs.readFileSync(bundled, "utf8");
  }
  throw new Error(`Unable to fetch or locate official ${FNN_VERSION} testnet config.yml`);
}

function renderNodeConfig(template, opts) {
  let yaml = template;

  // Replace fiber.listening_addr
  yaml = yaml.replace(
    /^(\s*listening_addr:\s*)"\/ip4\/0\.0\.0\.0\/tcp\/8228"/m,
    `$1"${opts.p2pAddr}"`,
  );

  // Uncomment & set fiber.announced_node_name and add private-addr + auto-accept tuning
  const fiberExtras = [
    `  announced_node_name: "${opts.nodeName}"`,
    `  announce_private_addr: true`,
    `  open_channel_auto_accept_min_ckb_funding_amount: ${opts.autoAcceptMinShannons}`,
    `  auto_accept_channel_ckb_funding_amount: ${opts.autoAcceptAmountShannons}`,
  ].join("\n");

  if (/^\s*#\s*announced_node_name:.*$/m.test(yaml)) {
    yaml = yaml.replace(/^\s*#\s*announced_node_name:.*$/m, fiberExtras);
  } else {
    yaml = yaml.replace(/^fiber:\s*$/m, `fiber:\n${fiberExtras}`);
  }

  // Replace rpc.listening_addr (first occurrence after rpc:)
  yaml = yaml.replace(
    /(^rpc:\n(?:[ \t]*#.*\n)*[ \t]*listening_addr:\s*)"127\.0\.0\.1:8227"/m,
    `$1"${opts.rpcListenAddr}"`,
  );

  // Ensure ckb.rpc_url points to public CKB Testnet RPC
  yaml = yaml.replace(
    /(^ckb:\n(?:[ \t]*#.*\n)*[ \t]*rpc_url:\s*)"[^"]*"/m,
    `$1"${CKB_TESTNET_RPC_URL}"`,
  );

  return yaml;
}

async function setupNode({
  role,
  nodeDir,
  p2pAddr,
  rpcListenAddr,
  rpcUrl,
  nodeName,
  template,
}) {
  const ckbDir = path.join(nodeDir, "ckb");
  fs.mkdirSync(ckbDir, { recursive: true });

  const configPath = path.join(nodeDir, "config.yml");
  const rendered = renderNodeConfig(template, {
    p2pAddr,
    rpcListenAddr,
    nodeName,
    autoAcceptMinShannons: AUTO_ACCEPT_CKB_SHANNONS,
    autoAcceptAmountShannons: AUTO_ACCEPT_CKB_SHANNONS,
  });
  fs.writeFileSync(configPath, rendered, "utf8");

  const keyPath = path.join(ckbDir, "key");
  const addrMetaPath = path.join(nodeDir, "address.json");
  let keyStatus = "existing";
  let lockScript = null;
  let testnetAddress = null;

  if (!fs.existsSync(keyPath)) {
    // Plain 32-byte hex without 0x prefix (fnn v0.10.1 encrypts it in-place on first boot)
    const privHex = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(keyPath, `${privHex}\n`, { mode: 0o600 });
    fs.chmodSync(keyPath, 0o600);
    keyStatus = "generated";
    lockScript = deriveLockScriptFromPrivkeyHex(privHex);
    testnetAddress = encodeCkbTestnetAddress(lockScript);
  } else {
    fs.chmodSync(keyPath, 0o600);
    const raw = fs.readFileSync(keyPath, "utf8").trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      keyStatus = "existing-plaintext";
      lockScript = deriveLockScriptFromPrivkeyHex(raw);
      testnetAddress = encodeCkbTestnetAddress(lockScript);
    } else {
      keyStatus = "existing-encrypted";
      // Try live node_info first, then cached address.json
      try {
        const info = await rpcCall(rpcUrl, "node_info", []);
        if (info?.default_funding_lock_script) {
          lockScript = info.default_funding_lock_script;
          testnetAddress = encodeCkbTestnetAddress(lockScript);
        }
      } catch {
        // Node not running yet
      }
      if (!testnetAddress && fs.existsSync(addrMetaPath)) {
        const meta = JSON.parse(fs.readFileSync(addrMetaPath, "utf8"));
        lockScript = meta.default_funding_lock_script ?? null;
        testnetAddress = meta.ckb_testnet_address ?? null;
      }
    }
  }

  if (lockScript && testnetAddress) {
    fs.writeFileSync(
      addrMetaPath,
      JSON.stringify(
        {
          role,
          node_name: nodeName,
          ckb_testnet_address: testnetAddress,
          default_funding_lock_script: lockScript,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  }

  let onchain = null;
  if (lockScript) {
    try {
      onchain = await getOnChainCapacity(lockScript);
    } catch {
      onchain = null;
    }
  }

  return {
    role,
    node_name: nodeName,
    dir: nodeDir,
    config_path: configPath,
    p2p_addr: p2pAddr,
    rpc_url: rpcUrl,
    key_status: keyStatus,
    ckb_testnet_address: testnetAddress,
    default_funding_lock_script: lockScript,
    onchain_ckb: onchain ? `${onchain.ckb} CKB` : "unknown",
  };
}

async function main() {
  await ensureFnnBinary();
  const versionOut = execFileSync(FNN_BIN, ["--version"], { encoding: "utf8" }).trim();
  console.log(`fnn binary ready: ${versionOut}`);

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const template = await fetchTestnetConfigTemplate();

  const creator = await setupNode({
    role: "creator",
    nodeDir: CREATOR_DIR,
    p2pAddr: CREATOR_P2P_ADDR,
    rpcListenAddr: "127.0.0.1:8227",
    rpcUrl: CREATOR_RPC_URL,
    nodeName: "clutch-pot-creator",
    template,
  });

  const viewer = await setupNode({
    role: "viewer",
    nodeDir: VIEWER_DIR,
    p2pAddr: VIEWER_P2P_ADDR,
    rpcListenAddr: "127.0.0.1:8229",
    rpcUrl: VIEWER_RPC_URL,
    nodeName: "clutch-pot-viewer",
    template,
  });

  console.log(
    JSON.stringify(
      {
        fnn_version: versionOut,
        ckb_rpc_url: CKB_TESTNET_RPC_URL,
        faucet_url: FAUCET_URL,
        creator,
        viewer,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error("setup-nodes failed:", err.message || err);
  process.exit(1);
});
