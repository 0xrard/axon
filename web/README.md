# axon v1 — Live Interactive Demo (web/)

A single-page Next.js (App Router + TypeScript) demo for **axon v1** on the
Gno.land Onyx testnet. It does what `gnoweb` cannot: a live auto-refreshing
monitor, one-click wallet actions via Adena, and a built-in HMAC webhook
receiver/verifier. It never modifies or proxies writes to the contracts —
reads go through a whitelist proxy, writes go through the visitor's own
wallet (or gnoweb `$help` forms / the `axon` CLI as fallbacks).

## Run locally

```bash
cd web
npm install
npm run dev        # or: npm run build && npm run start
```

Open http://localhost:3000. The monitor polls the live Onyx chain every 5s.

## Deploy to Vercel

Import the GitHub repo in Vercel and set the **Root Directory** to `web/`.
No build settings need changing. Optional environment variables:

| Variable | Purpose |
|---|---|
| `AXON_WEBHOOK_SECRET` | Shared secret for `X-Axon-Signature` verification. If unset, a clearly-labeled public testnet demo secret (`onyx-secret`, the same one the CLI demo scripts use) is used so the demo works out of the box. |
| `AXON_RPC_URL` | Override the Onyx RPC endpoint (default `https://rpc.onyx.testnets.gno.land:443`). |

## How it works

- **`/api/rpc`** — server-side `vm/qeval` proxy. Not an open proxy: an
  expression is forwarded only if it targets one of the three axon v1
  realms (`axon/v1`, `axon_vault/v1`, `axon_sub/v1`) and calls a
  whitelisted read-only getter with at most one integer argument. It also
  serves one fixed, parameter-less chain `status` read (latest block
  height) for the header.
- **Layout** — three tabs: **Home** (monitor), **CLI** (gnoweb forms +
  `axon` CLI fallback), **Playground** (webhook verifier + composer). The
  Home tab also carries a guided coach-marks demo tour (opt-in, never
  auto-starts) and a Live Activity timeline + sparkline derived from
  snapshot diffs between polls.
- **Monitor** — Jobs/Due, Topics (with `[ACL]` modes), vault `Ticks` /
  `AccruedNow`, demo-sub `GoodCount`, DLQ length, plus Jobs, Topics & Subs,
  Outbox & Pending Deliveries, and DLQ panels. Pending deliveries show the
  v1 `funded` flag so unfunded deliveries are never presented as actionable.
- **Wallet actions** — with the Adena extension: Connect (checks for
  `onyx-1`), `Accrue(100)`, `FundJob(1)`, `ExecuteJob(1)`, `DeliverTo`,
  `FundSub(1)`, `ClaimRewards()`, `ResetCircuit(subID)` via `DoContract`
  (`/vm.m_call`). Without Adena, the page shows gnoweb `$help&func=` links
  and copyable `axon` CLI commands instead — no dead buttons.
- **`/api/webhook`** — POST verifies `X-Axon-Signature: sha256=<hex>`
  (HMAC-SHA256 over the raw body, `crypto.timingSafeEqual`) and stores the
  delivery in a 20-entry in-memory ring buffer; GET returns the feed.
  **Honest limitation:** serverless memory is per-instance and ephemeral,
  so on Vercel the feed may be empty on a cold instance. The **Test Signed
  Webhook** button in the UI calls `POST /api/webhook/test`, which signs a
  sample event server-side, runs it through the same ingest path, and
  renders the verification result (valid, expected/received signatures,
  event) directly from the POST response — verification is always
  demonstrable, warm instance or not.
- **`/api/webhook/compose`** — the Playground composer: the browser sends
  a self-composed event body; the server signs it and runs it through the
  same ingest path. With `tamper: true` it changes one character after
  signing so verification fails, demonstrating tamper evidence. Following
  the signing-oracle rule, the response never returns the expected
  signature.

## Tests

```bash
npm test           # node:test — HMAC verify (valid/tampered/wrong secret) + qeval parser
npm run typecheck  # tsc --noEmit
npm run build      # production build
```

## Gas note

A v1 `ExecuteJob` measures ≈ 8.63M gas on Onyx. Keeper tooling (the CLI
daemon) should run with `--gas-wanted 20000000`, which is the CLI default.
