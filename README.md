# Clutch Pot

Conditional live-stream challenge pots powered by Nervos Fiber Network Hold Invoices.

> Viewers want to back a live creator challenge only if the creator actually pulls it off, without trusting a custodial escrow service or paying on-chain transaction fees when an attempt fails. Clutch Pot turns live dares into off-chain Fiber `v0.10.1` Hold Invoices that lock funds in `Received` until a challenge finishes, then settle individually on verified success or cancel cleanly on failure, forfeit, or timeout.

- **Hackathon:** [Show Me the Use Case: Fiber Network Product Hackathon](https://talk.nervos.org/t/show-me-the-use-case-fiber-network-product-hackathon-announcement/11371)
- **Protocol:** [Nervos Fiber Network `v0.10.1`](https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1) (Hold Invoices, `dry_run` preflight, `custom_records` TLV)
- **Core Surfaces:** Marketing Landing Page (`/`), Judge Interactive Demo (`/app/demo`), Creator Studio (`/app/studio`), Viewer Arena (`/app/c/:id`), OBS Browser Source (`/app/overlay/:id`)
- **Challenge Verifiers:** `Aim Rush` (server-seeded 60fps target arena), `Code Sprint` (Node 24 `--permission` child process + 500ms `node:vm` JS test runner), `Stream Quorum` (disclosed manual 2-of-3 mod quorum)

---

## Why This Matters

Existing live-stream monetization rails are unconditional and fee-heavy:

- **Platform fee cuts on tips:** YouTube pays creators **70%** of net Super Chat and Super Stickers revenue after local sales tax and iOS App Store fees ([YouTube Help](https://support.google.com/youtube/answer/7288782?hl=en)). On Twitch, viewers pay **$19.95 for 1,500 Bits** (`$0.0133` per Bit) while streamers receive **$0.01 per Bit** used in chat ([Twitch Bits](https://www.twitch.tv/bits/); [Twitch Cheering FAQ](https://blog.twitch.tv/en/2016/06/28/cheering-and-bits-follow-up-faq-329e676c4572/)).
- **No conditional execution:** Standard stream tips, Super Chats, and Bits finalize immediately. A viewer cannot pledge support conditional on a creator clearing a live boss, hitting an accuracy target, or passing a timed coding prompt.
- **Why Nervos Fiber Network fits:** Fiber payment channels execute off-chain over CKB with native Hold Invoice RPCs (`new_invoice` with `payment_hash` only, `settle_invoice`, `cancel_invoice`) and per-payment `custom_records` TLV payloads ([Fiber `v0.10.1`](https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1)). Viewers attach a dare message and lock CKB off-chain with sub-second hold confirmation; if the creator misses the target, cancelling the invoice releases the TLC hold back to the viewer's channel balance without touching L1.

Clutch Pot is framed strictly as **conditional creator support**, not betting: viewers back an achievement and never receive winnings or profit from an outcome.

---

## How It Works

```text
  VIEWER (/app/c/:id or /app/demo)         SERVER (Express + SQLite + SSE)         FIBER NODES (fnn v0.10.1)
  ────────────────────────────────         ───────────────────────────────         ─────────────────────────
  1. Pick CKB amount + dare text  ───────► POST /pledges/dry-run          ───────► viewer.send_payment(dry_run: true)
                                  ◄─────── route + fee + outbound check   ◄─────── fee & liquidity preflight

  2. Confirm Hold Invoice pledge  ───────► POST /pledges (idempotent)     ───────► creator.new_invoice(payment_hash)
                                           generate 32B preimage (private)         viewer.send_payment(custom_records: 0x1001)
                                           persist hold in SQLite                  invoice -> Received | payment -> Inflight
                                  ◄─────── SSE: pledge_held + receiptToken ◄─────── funds HELD (not yet paid)

  3. Creator starts challenge     ───────► POST /start (server countdown)
     & runs attempt                        Verifier evaluates outcome:
     - Aim Rush (seeded hit check)           • Aim Rush: normalized coords + expiry
     - Code Sprint (500ms VM tests)          • Code Sprint: node:vm test suite
     - Stream Quorum (2-of-3 mods)           • Stream Quorum: mod consensus

                         ┌───────────────────────────┴───────────────────────────┐
                         ▼                                                       ▼
              VERIFIED WIN (status: won)                       FAIL / FORFEIT / TIMEOUT
              ──────────────────────────                       ────────────────────────
     For each held pledge individually:               For each held pledge individually:
     creator.settle_invoice(hash, preimage)           creator.cancel_invoice(payment_hash)
     invoice: Received -> Paid                        invoice: Received -> Cancelled
     payment: Inflight -> Success                     payment: Inflight -> Failed (InvoiceCancelled)
     viewer balance -= amount, creator += amount      viewer offered_tlc -> 0, balance restored
     Receipt reveals preimage -> browser WebCrypto    Receipt stays redacted (preimage never revealed)
     verifies SHA-256(preimage) === payment_hash      OBS overlay & Arena show "Holds released"
```

---

## Architecture & Capability Mapping

| Module / Surface | Path | What It Powers |
|---|---|---|
| Fiber Runtime Scripts | `fiber/scripts/` | Downloads native `fnn v0.10.1`, generates encrypted node keys, boots dual local Testnet nodes (`8227` creator, `8229` viewer), opens a V2 private CKB channel, and verifies both Win and Fail/Release Hold Invoice lifecycles live. |
| Dual-Mode Fiber Engine | `server/src/fiber/` | JSON-RPC client (`rpc.ts`), auto-probing engine (`engine.ts`) that uses `live-fiber-testnet` when a funded `CHANNEL_READY` channel is detected, and a disclosed `simulated-fiber-protocol` adapter (`simulator.ts`) modeling exact `fnn v0.10.1` states and V2 100 CKB per-side reserves. |
| Challenge Verifiers | `server/src/challenge/` | Server-authoritative state machine (`service.ts`), deterministic seeded `Aim Rush` target spawner and hit validator (`aimRush.ts`), `Code Sprint` runner with 3 puzzles — untrusted JS executes inside a locked-down Node 24 `--permission` child process (empty env, no fs/net) with a 500ms `node:vm` per-case timeout (`codeSprint.ts`), and 2-of-3 `Stream Quorum` console (`streamQuorum.ts`). |
| SQLite Store & Watchdog | `server/src/store/` | Built-in `node:sqlite` durability (`db.ts`) storing challenges, private preimages, idempotency keys, and event logs; `ReconciliationWatchdog` (`watchdog.ts`) expires stale rounds and resumes interrupted per-pledge settlements/cancellations after restarts. |
| Real-Time SSE Sync | `server/src/sse/broadcaster.ts` | Pushes `snapshot`, `pledge_held`, `pledge_updated`, `challenge_updated`, `aim_target`, `aim_hit`, and `challenge_resolved` events simultaneously to Viewer Arena, Creator Studio, Judge Demo, and OBS overlays. |
| REST API | `server/src/routes/` | Endpoints for health & Fiber Inspector (`/api/health`, `/api/fiber/inspector`, `/api/fiber/mode`), challenge lifecycle (`/api/challenges/*`), and pledge dry-run/creation/receipts (`/api/challenges/:id/pledges*`, `/api/pledges/:pledgeId/receipt`). |
| Marketing Homepage | `web/index.html` | Self-contained editorial landing page featuring an interactive bounty preview, Fiber Hold Invoice flow diagram, 4 challenge modes, and receipt preview. |
| Broadcast Web App | `web/src/` | React + TypeScript application serving `/app/demo` (zero-setup judge experience), `/app/studio` (creator control room), `/app/c/:id` (viewer arena), `/app/overlay/:id` (transparent OBS browser source), `FiberInspector`, and `ReceiptModal` with browser WebCrypto SHA-256 verification. |

---

## Try It in 5 Minutes (Quickstart / Judge Walkthrough)

### Prerequisites

- Node.js `>= 24.0.0` (required for built-in `node:sqlite`)
- `pnpm`

### Option A: Zero-Setup Local Run (Disclosed Protocol Simulator)

If no local funded `fnn` nodes are running, the server automatically starts in disclosed `simulated-fiber-protocol` mode so every flow works immediately without faucet wait times.

```bash
pnpm --dir server install
pnpm --dir web install
pnpm run build
pnpm run start
```

Open `http://127.0.0.1:8787/` for the landing page or jump directly to `http://127.0.0.1:8787/app/demo`.

### Option B: Live Nervos Fiber `v0.10.1` CKB Testnet Nodes

Run real off-chain Hold Invoices over a funded CKB Testnet channel (scripts default to `aarch64-linux-portable`; on `x86_64` Linux, place the official `fnn v0.10.1` binary at `fiber/bin/fnn` before running `setup-nodes.mjs`):

```bash
# 1. Download fnn v0.10.1 and generate Creator + Viewer node configs & CKB Testnet addresses
pnpm run fiber:setup

# 2. Fund both printed ckt1... addresses with Testnet CKB at https://faucet.nervos.org/
#    (Viewer needs 501+ CKB for channel funding; Creator needs 101+ CKB for V2 auto-accept reserve)

# 3. Boot both local fnn nodes (Creator RPC :8227, Viewer RPC :8229) and connect peers
pnpm run fiber:start

# 4. Open a private Viewer -> Creator CKB channel and wait for CHANNEL_READY
pnpm run fiber:open-channel

# 5. Verify both Win (settle_invoice) and Fail/Release (cancel_invoice) Hold Invoice paths on Testnet
pnpm run fiber:verify

# 6. Start Clutch Pot — auto-detects the funded channel and enters live-fiber-testnet mode
pnpm run start
```

### 60-Second Judge Walkthrough (`/app/demo`)

1. Open `/app/demo`. Confirm the topbar badge reads **Live Fiber 0.10.1 CKB Testnet** (or **Simulated Fiber Protocol** if running without live nodes).
2. **Place a Hold:** Choose a pledge amount (e.g., `1 CKB`), enter a handle and dare message, and submit. The backend executes `dry_run: true`, creates a Hold Invoice (`payment_hash` only), attaches the dare in `custom_records` key `0x1001` (`4097`), and moves the pledge to **Held**.
3. **Verify Preimage Confidentiality:** Click **Receipt** while the pledge is **Held**. Confirm `payment_hash`, `invoice`, and `custom_records` are visible while `payment_preimage` is withheld.
4. **Test the Win Path:** Click **Start attempt** and hit all 12 targets in **Aim Rush** within 15 seconds. Watch the challenge settle each held invoice individually (`Received` -> `Paid`), then open **Receipt** to inspect the revealed `payment_preimage` and green browser WebCrypto `SHA-256(preimage) === payment_hash` confirmation.
5. **Test the Release Path:** Click **Try opposite outcome**, place a pledge, start the round, and click **Forfeit / test release** (or let the timer expire). Confirm each invoice cancels (`Received` -> `Cancelled`), the viewer channel balance is restored, and the preimage remains withheld.
6. **Inspect Protocol State & Creator Tools:** Expand **Fiber Inspector** at the bottom of the page to view live channel balances, V2 reserves, and RPC logs, or switch to `/app/studio` to create a `Code Sprint` / `Stream Quorum` challenge and open the transparent `/app/overlay/:id` OBS Browser Source.

---

## Safety, Privacy & Guardrails

1. **Conditional creator support, not wagering:** Viewers only back a creator's achievement; they never receive payouts, odds, or profits from outcomes.
2. **Accurate Fiber state semantics:** `Received` is presented strictly as **Held** (not paid). Because Fiber resolves each Hold Invoice separately rather than as a single atomic batch, settlement progress is reported per invoice (`N of M invoices paid`) and cancellation reports **Funds released** only after confirmation.
3. **Preimage confidentiality invariant:** `payment_preimage` is generated server-side and stored privately in SQLite. Public serializers strip it unconditionally, and `GET /api/pledges/:pledgeId/receipt` returns `payment_preimage` only when `status === "paid"` and the caller provides the matching per-pledge `receiptToken`.
4. **Honest mode disclosure:** The active transport (`live-fiber-testnet` vs `simulated-fiber-protocol`) and any fallback reason are exposed in `/api/health`, `/api/fiber/inspector`, and the UI header badge. Simulated mode never fabricates live Testnet transaction IDs.
5. **Server-authoritative verifiers & sandboxing:** `Aim Rush` target trajectories and hit windows are generated and validated on the server. `Code Sprint` runs untrusted JavaScript inside an isolated child process (`node --permission`, empty env, no fs/child_process/worker access) containing a `node:vm` context with string/wasm codeGeneration disabled and a 500ms per-case execution timeout, so infinite loops and escape attempts terminate safely. `Stream Quorum` is explicitly labeled as a manual 2-of-3 moderator consensus flow.
6. **Idempotency, cutoffs & crash recovery:** Pledge creation supports `X-Idempotency-Key` replay protection and rejects late pledges once a challenge leaves `open`. `ReconciliationWatchdog` persists across server restarts to cancel expired rounds and resume any `settling` or `releasing` invoices.
7. **Secret & key hygiene:** Node keys (`fiber/data/*/ckb/key`), SQLite files (`server/data/`), and local runtime logs are gitignored. `fnn v0.10.1` encrypts generated keys in-place on startup.

---

## Engineering Highlights (Verified)

All figures below were measured directly during local integration and Testnet runs in this repository:

- **Live Fiber `v0.10.1` CKB Testnet Hold Invoice E2E (`fiber/scripts/verify-hold.mjs`):**
  - Funded private `CHANNEL_READY` channel (`600 CKB` total funding with `100 CKB` V2 reserve per side).
  - **Win path:** `new_invoice` -> `send_payment(dry_run: true)` -> `send_payment(custom_records: 0x1001)` -> `Received` (`Inflight`) -> `settle_invoice(preimage)` -> `Paid` (`Success`), viewer learned preimage, creator local balance incremented by exact pledge amount.
  - **Fail / Release path:** `Received` (`Inflight`) -> `cancel_invoice(payment_hash)` -> `Cancelled` (`Failed: InvoiceCancelled`), `offered_tlc_balance` returned to `0`, viewer local balance restored (`335 CKB` viewer available + `65 CKB` creator balance + `200 CKB` V2 reserves = `600 CKB`).
- **Backend Integration Suite (`pnpm test`):** 14/14 Vitest tests passing in ~4s covering dry-run fee estimation, TLV custom-record round-trip, Win settlement with SHA-256 preimage verification, Fail/Forfeit hold cancellation, late-pledge cutoff & idempotency replay, crash-recovery watchdog reconciliation, `Code Sprint` VM pass + infinite-loop timeout, and `Stream Quorum` 2-of-3 resolution.
- **Full-Stack Browser E2E:** Verified in headless Chrome against the live Testnet backend with **0 console errors** and **0 failed network requests**, confirming live Hold -> Win -> Paid receipt WebCrypto verification, live Forfeit -> Release, Studio `Code Sprint` creation, standalone OBS overlay rendering, and zero horizontal overflow (`scrollWidth === clientWidth`) at `390px` mobile width.
- **Landing Page Verification:** `web/dist/index.html` passed automated browser checks covering copy lint, responsive layout consistency at `1440px` / `1024px` / `820px` / `768px` / `390px`, visual overlap/gap checks, and page performance.

---

## Repository Structure

```text
clutchpot/
├── .gitignore
├── package.json
├── README.md
├── fiber/
│   ├── .gitignore
│   └── scripts/
│       ├── lib.mjs                 # CKB Blake2b-256, Bech32m ckt1 encoder, Fiber RPC helpers
│       ├── open-channel.mjs        # Opens private Viewer -> Creator V2 CKB channel
│       ├── setup-nodes.mjs         # Downloads fnn v0.10.1, renders configs & node keys
│       ├── start-nodes.mjs         # Launches local Creator (:8227) & Viewer (:8229) nodes
│       └── verify-hold.mjs         # Live Win (settle) & Fail (cancel) Hold Invoice E2E proof
├── server/
│   ├── package.json
│   ├── pnpm-lock.yaml
│   ├── pnpm-workspace.yaml
│   ├── tsconfig.json
│   ├── vitest.config.ts
│   └── src/
│       ├── index.ts                # HTTP server entrypoint & graceful shutdown
│       ├── app.ts                  # Express app, API routes & static web/dist hosting
│       ├── __tests__/
│       │   └── clutch-pot.test.ts  # 14 end-to-end backend & verifier tests
│       ├── challenge/
│       │   ├── aimRush.ts          # Deterministic seeded target spawner & hit validator
│       │   ├── codeSprint.ts       # 3 coding puzzles + Node 24 --permission child-process sandboxed runner
│       │   ├── service.ts          # Challenge lifecycle, per-pledge settlement/cancellation
│       │   └── streamQuorum.ts     # Manual 2-of-3 moderator quorum tallying
│       ├── fiber/
│       │   ├── engine.ts           # Auto-probing live vs disclosed simulator engine
│       │   ├── rpc.ts              # Fiber v0.10.1 JSON-RPC 2.0 client
│       │   ├── simulator.ts        # Protocol-accurate local Fiber v0.10.1 simulator
│       │   └── types.ts            # Hold invoice, TLV 0x1001, and shannon conversion types
│       ├── routes/
│       │   ├── challenges.ts       # Challenge CRUD, SSE stream, hits, code, quorum, forfeit
│       │   ├── health.ts           # /api/health, /api/fiber/inspector, /api/fiber/mode
│       │   └── pledges.ts          # Pledge dry-run, creation, and token-gated receipts
│       ├── sse/
│       │   └── broadcaster.ts      # Per-challenge Server-Sent Events hub + heartbeats
│       └── store/
│           ├── db.ts               # node:sqlite schema, persistence & public/private mappers
│           └── watchdog.ts         # Startup & periodic reconciliation watchdog
└── web/
    ├── app.html                    # React broadcast app entry (/app/*)
    ├── index.html                  # Editorial marketing landing page (/)
    ├── package.json
    ├── pnpm-lock.yaml
    ├── tsconfig.json
    ├── vite.config.ts
    ├── public/
    │   ├── favicon.svg
    │   └── assets/                 # Landing page runtime (served at /assets/)
    │       ├── system.css          # Design system tokens, sections & primitives
    │       ├── system.js
    │       ├── backgrounds/        # Ground paint helpers
    │       ├── diagrams/           # data-diagram conditional-settlement card
    │       ├── icons/              # Line-icon styles + used glyphs
    │       ├── layout/             # Hero/section layout runtime
    │       ├── moments/            # Scroll word-highlight module
    │       ├── motion/             # Motion primitives (entrances, reveals)
    │       └── ui/                 # Window/terminal-run/checklist fragments
    └── src/
        ├── App.tsx                 # Route shell (/app/demo, /studio, /c/:id, /overlay/:id)
        ├── app.css                 # Shared design tokens and responsive broadcast layout
        ├── main.tsx
        ├── vite-env.d.ts
        ├── components/
        │   ├── AimRushCanvas.tsx   # 60fps canvas renderer & normalized hit input
        │   ├── FiberInspector.tsx  # Collapsible live/simulated node & channel inspector
        │   ├── ObsEmbed.tsx        # Inline OBS overlay preview & URL copier
        │   ├── PledgeRail.tsx      # Pledge composer, dare input, held/paid/released feed
        │   ├── ReceiptModal.tsx    # Pledge receipt + browser WebCrypto SHA-256 verification
        │   └── StatusChip.tsx
        ├── lib/
        │   ├── api.ts              # Normalized backend REST client
        │   ├── live.ts             # SSE subscription hook
        │   └── sound.ts            # Web Audio broadcast cues (muteable)
        └── pages/
            ├── DemoPage.tsx        # Dual-role judge demo experience
            ├── OverlayPage.tsx     # Transparent OBS browser-source HUD
            ├── StudioPage.tsx      # Creator control room for all 3 challenge modes
            └── ViewerPage.tsx      # Spectator live arena & pledge rail
```

---

## Local Development & Verification

### Install Dependencies

```bash
pnpm --dir server install
pnpm --dir web install
```

### Typecheck, Test & Build

```bash
pnpm run typecheck
pnpm run test
pnpm run build
```

### Run Dev Servers (Hot Reload)

```bash
# Terminal 1: API + SSE server on http://127.0.0.1:8787
pnpm run dev:server

# Terminal 2: Vite frontend dev server (proxies /api to :8787)
pnpm run dev:web
```

### Run Production Build

```bash
pnpm run build
pnpm run start
```

### Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | HTTP server listen port |
| `HOST` | `0.0.0.0` | HTTP server bind address |
| `DB_PATH` | `server/data/clutch-pot.db` | SQLite database file path |
| `FIBER_MODE` | `auto` | `auto` (use live `fnn` if funded channel ready, else simulator), `live-fiber-testnet`, or `simulated-fiber-protocol` |
| `CREATOR_FNN_RPC` | `http://127.0.0.1:8227` | Creator `fnn` JSON-RPC endpoint |
| `VIEWER_FNN_RPC` | `http://127.0.0.1:8229` | Viewer `fnn` JSON-RPC endpoint |
| `CREATOR_FNN_TOKEN` | unset | Optional Bearer auth token for Creator RPC |
| `VIEWER_FNN_TOKEN` | unset | Optional Bearer auth token for Viewer RPC |
| `FIBER_SECRET_KEY_PASSWORD` | `clutch-pot-testnet` | Password passed to `fnn` scripts when encrypting local Testnet keys |
| `CORS_ORIGIN` | unset (`*` allowed) | Optional comma-separated origin allowlist for API CORS; unset keeps permissive CORS for Vercel production/preview and local dev |

### Deploying `web/` on Vercel (with VM Backend)

`web/` is a standard Vite SPA and deploys to Vercel without any server-side changes:

- **Root Directory:** `web` — `web/vercel.json` already rewrites `/app` and `/app/*` to `/app.html` so deep links resolve.
- **Build Command:** `pnpm run build` · **Output Directory:** `dist`
- Set the `VITE_API_BASE` Environment Variable to the public HTTPS URL of a running `server/` instance (no trailing slash, e.g. `https://<your-api-host>`). Leave it unset only when the API is served from the same origin.
- The landing page (`index.html`) and the app (`app.html`) are both static; all API + SSE traffic goes to `VITE_API_BASE` via CORS-enabled endpoints (optionally restrict origins server-side with `CORS_ORIGIN`).

---

## Disclaimer & Attribution

- Built for the Nervos Community Catalyst **Show Me the Use Case: Fiber Network Product Hackathon** using **CKB Testnet only**. Do not configure mainnet keys or real funds with this prototype.
- **Disclosed simulation fallback:** When live funded `fnn v0.10.1` nodes are unavailable, Clutch Pot falls back to an in-process protocol simulator (`server/src/fiber/simulator.ts`) and clearly labels every UI surface and API response as `simulated-fiber-protocol`.
- **Verifier trust boundary:** `Aim Rush` and `Code Sprint` scoring runs on the Clutch Pot server, and `Stream Quorum` relies on designated human moderators. The hosted demo server currently operates both demo Fiber nodes, runs the challenge verifiers, and holds invoice preimages until settlement. Browser WebCrypto `SHA-256(preimage) === payment_hash` proves preimage/payment commitment consistency — not trustless fairness of the challenge verdict.
