import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const FIBER_DIR = path.resolve(__dirname, "..");
export const BIN_DIR = path.join(FIBER_DIR, "bin");
export const FNN_BIN = path.join(BIN_DIR, "fnn");
export const DATA_DIR = path.join(FIBER_DIR, "data");
export const CREATOR_DIR = path.join(DATA_DIR, "creator");
export const VIEWER_DIR = path.join(DATA_DIR, "viewer");

export const FNN_VERSION = "v0.10.1";
export const FNN_RELEASE_URL =
  "https://github.com/nervosnetwork/fiber/releases/download/v0.10.1/fnn_v0.10.1-aarch64-linux-portable.tar.gz";
export const TESTNET_CONFIG_URL =
  "https://raw.githubusercontent.com/nervosnetwork/fiber/v0.10.1/config/testnet/config.yml";
export const CKB_TESTNET_RPC_URL = "https://testnet.ckbapp.dev/";
export const FAUCET_URL = "https://faucet.nervos.org/";

export const CREATOR_RPC_URL = process.env.FIBER_CREATOR_RPC_URL || "http://127.0.0.1:8227";
export const VIEWER_RPC_URL = process.env.FIBER_VIEWER_RPC_URL || "http://127.0.0.1:8229";
export const CREATOR_P2P_ADDR = "/ip4/127.0.0.1/tcp/8228";
export const VIEWER_P2P_ADDR = "/ip4/127.0.0.1/tcp/8230";

export const BOTTLE_RELAY_MULTIADDR =
  "/dns4/bottle.fiber.channel/tcp/8119/p2p/QmXen3eUHhywmutEzydCsW4hXBoeVmdET2FJvMX69XJ1Eo";

export const DEFAULT_KEY_PASSWORD =
  process.env.FIBER_SECRET_KEY_PASSWORD || "clutch-pot-testnet";

// CKB secp256k1_blake160_sighash_all lock script code_hash (testnet & mainnet)
export const SECP256K1_BLAKE160_CODE_HASH =
  "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8";

export const SHANNONS_PER_CKB = 100_000_000n;
// In fnn v0.10.1, V2 CKB channel reserved capacity is 99 CKB occupied + 1 CKB shutdown fee = 100 CKB
export const AUTO_ACCEPT_CKB_SHANNONS = 10_000_000_000; // 100 CKB

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function rpcCall(url, method, params = []) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method,
      params,
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`RPC HTTP ${res.status} on ${url} (${method}): ${text}`);
  }

  const json = await res.json();
  if (json.error) {
    const msg =
      typeof json.error === "object"
        ? `${json.error.code ?? ""} ${json.error.message ?? JSON.stringify(json.error)}`.trim()
        : String(json.error);
    const err = new Error(`RPC error (${method}): ${msg}`);
    err.rpcError = json.error;
    throw err;
  }
  return json.result;
}

export async function ckbRpcCall(method, params = []) {
  return rpcCall(CKB_TESTNET_RPC_URL, method, params);
}

export async function getOnChainCapacity(lockScript) {
  const result = await ckbRpcCall("get_cells_capacity", [
    {
      script: {
        code_hash: lockScript.code_hash,
        hash_type: lockScript.hash_type,
        args: lockScript.args,
      },
      script_type: "lock",
    },
  ]);
  const shannons = BigInt(result?.capacity ?? "0x0");
  return {
    shannons,
    ckb: shannonsToCkb(shannons),
    blockNumber: result?.block_number ?? null,
  };
}

export function shannonsToCkb(value) {
  const bi = typeof value === "bigint" ? value : BigInt(value ?? 0);
  const whole = bi / SHANNONS_PER_CKB;
  const frac = (bi % SHANNONS_PER_CKB).toString().padStart(8, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

export function isChannelReady(channel) {
  const stateName = channel?.state?.state_name;
  return stateName === "ChannelReady" || stateName === "CHANNEL_READY";
}

export function hexToBytes(hex) {
  const clean = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) {
    throw new Error(`Invalid hex string length: ${hex}`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes, prefix = true) {
  const hex = Buffer.from(bytes).toString("hex");
  return prefix ? `0x${hex}` : hex;
}

// --- Pure-JS RFC 7693 Blake2b-256 with CKB personalization "ckb-default-hash" ---

const MASK64 = 0xffffffffffffffffn;
const BLAKE2B_IV = [
  0x6a09e667f3bcc908n,
  0xbb67ae8584caa73bn,
  0x3c6ef372fe94f82bn,
  0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n,
  0x9b05688c2b3e6c1fn,
  0x1f83d9abfb41bd6bn,
  0x5be0cd19137e2179n,
];
const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
];

function rotr64(x, n) {
  return ((x >> n) | ((x << (64n - n)) & MASK64)) & MASK64;
}

function readLe64(buf, offset) {
  let val = 0n;
  for (let i = 7; i >= 0; i--) {
    val = (val << 8n) | BigInt(buf[offset + i]);
  }
  return val;
}

function blake2bCompress(h, block, t, isLast) {
  const v = new Array(16);
  for (let i = 0; i < 8; i++) {
    v[i] = h[i];
    v[i + 8] = BLAKE2B_IV[i];
  }
  v[12] ^= t & MASK64;
  v[13] ^= (t >> 64n) & MASK64;
  if (isLast) {
    v[14] ^= MASK64;
  }

  const m = new Array(16);
  for (let i = 0; i < 16; i++) {
    m[i] = readLe64(block, i * 8);
  }

  const mix = (a, b, c, d, x, y) => {
    v[a] = (v[a] + v[b] + x) & MASK64;
    v[d] = rotr64(v[d] ^ v[a], 32n);
    v[c] = (v[c] + v[d]) & MASK64;
    v[b] = rotr64(v[b] ^ v[c], 24n);
    v[a] = (v[a] + v[b] + y) & MASK64;
    v[d] = rotr64(v[d] ^ v[a], 16n);
    v[c] = (v[c] + v[d]) & MASK64;
    v[b] = rotr64(v[b] ^ v[c], 63n);
  };

  for (let r = 0; r < 12; r++) {
    const s = SIGMA[r];
    mix(0, 4, 8, 12, m[s[0]], m[s[1]]);
    mix(1, 5, 9, 13, m[s[2]], m[s[3]]);
    mix(2, 6, 10, 14, m[s[4]], m[s[5]]);
    mix(3, 7, 11, 15, m[s[6]], m[s[7]]);
    mix(0, 5, 10, 15, m[s[8]], m[s[9]]);
    mix(1, 6, 11, 12, m[s[10]], m[s[11]]);
    mix(2, 7, 8, 13, m[s[12]], m[s[13]]);
    mix(3, 4, 9, 14, m[s[14]], m[s[15]]);
  }

  for (let i = 0; i < 8; i++) {
    h[i] ^= v[i] ^ v[i + 8];
  }
}

export function ckbBlake2b256(inputBytes) {
  const data = Uint8Array.from(inputBytes);
  const param = new Uint8Array(64);
  param[0] = 32; // digest length = 32 bytes
  param[1] = 0; // key length = 0
  param[2] = 1; // fanout = 1
  param[3] = 1; // depth = 1
  const personal = Buffer.from("ckb-default-hash", "ascii");
  param.set(personal, 48);

  const h = new Array(8);
  for (let i = 0; i < 8; i++) {
    h[i] = BLAKE2B_IV[i] ^ readLe64(param, i * 8);
  }

  let offset = 0;
  let counter = 0n;
  while (data.length - offset > 128) {
    counter += 128n;
    blake2bCompress(h, data.subarray(offset, offset + 128), counter, false);
    offset += 128;
  }

  const lastBlock = new Uint8Array(128);
  const remaining = data.subarray(offset);
  lastBlock.set(remaining, 0);
  counter += BigInt(remaining.length);
  blake2bCompress(h, lastBlock, counter, true);

  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    let w = h[i];
    for (let j = 0; j < 8; j++) {
      out[i * 8 + j] = Number(w & 0xffn);
      w >>= 8n;
    }
  }
  return out;
}

export function deriveLockScriptFromPrivkeyHex(privkeyHex) {
  const privBytes = hexToBytes(privkeyHex);
  if (privBytes.length !== 32) {
    throw new Error("Private key must be 32 bytes");
  }
  const ecdh = crypto.createECDH("secp256k1");
  ecdh.setPrivateKey(Buffer.from(privBytes));
  const compressedPubkey = ecdh.getPublicKey(null, "compressed");
  const hash = ckbBlake2b256(compressedPubkey);
  const blake160 = hash.subarray(0, 20);
  return {
    code_hash: SECP256K1_BLAKE160_CODE_HASH,
    hash_type: "type",
    args: bytesToHex(blake160, true),
  };
}

// --- Pure-JS Bech32m CKB2021 Full Address Encoder (RFC-0021 / BIP-350) ---

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32M_CONST = 0x2bc830a3;
const BECH32_GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function bech32Polymod(values) {
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((b >>> i) & 1) {
        chk ^= BECH32_GEN[i];
      }
    }
  }
  return chk >>> 0;
}

function bech32HrpExpand(hrp) {
  const ret = [];
  for (let i = 0; i < hrp.length; i++) {
    ret.push(hrp.charCodeAt(i) >>> 5);
  }
  ret.push(0);
  for (let i = 0; i < hrp.length; i++) {
    ret.push(hrp.charCodeAt(i) & 31);
  }
  return ret;
}

function convertBits(data, fromBits, toBits, pad = true) {
  let acc = 0;
  let bits = 0;
  const ret = [];
  const maxv = (1 << toBits) - 1;
  for (const value of data) {
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      ret.push((acc >>> bits) & maxv);
    }
  }
  if (pad && bits > 0) {
    ret.push((acc << (toBits - bits)) & maxv);
  }
  return ret;
}

function encodeBech32m(hrp, data5) {
  const values = [...bech32HrpExpand(hrp), ...data5, 0, 0, 0, 0, 0, 0];
  const mod = bech32Polymod(values) ^ BECH32M_CONST;
  const checksum = [];
  for (let i = 0; i < 6; i++) {
    checksum.push((mod >>> (5 * (5 - i))) & 31);
  }
  const combined = [...data5, ...checksum];
  return `${hrp}1${combined.map((d) => BECH32_CHARSET[d]).join("")}`;
}

const HASH_TYPE_TO_BYTE = {
  data: 0x00,
  type: 0x01,
  data1: 0x02,
  data2: 0x04,
};

export function encodeCkbAddress(lockScript, hrp = "ckt") {
  const hashTypeByte = HASH_TYPE_TO_BYTE[lockScript.hash_type];
  if (hashTypeByte === undefined) {
    throw new Error(`Unsupported CKB hash_type: ${lockScript.hash_type}`);
  }
  const codeHash = hexToBytes(lockScript.code_hash);
  if (codeHash.length !== 32) {
    throw new Error(`Invalid code_hash length: ${codeHash.length}`);
  }
  const args = hexToBytes(lockScript.args);
  const payload = new Uint8Array(1 + 32 + 1 + args.length);
  payload[0] = 0x00; // Full format type (CKB2021)
  payload.set(codeHash, 1);
  payload[33] = hashTypeByte;
  payload.set(args, 34);
  const data5 = convertBits(payload, 8, 5, true);
  return encodeBech32m(hrp, data5);
}

export function encodeCkbTestnetAddress(lockScript) {
  return encodeCkbAddress(lockScript, "ckt");
}
