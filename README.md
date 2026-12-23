# axon — Keeper/Scheduler + Event Bus for Gno.land

**axon is a Chainlink-Automation-style keeper network and a pub/sub event bus combined in one Gno.land realm, with a Go CLI/daemon that executes jobs, delivers events one transaction at a time, and relays them off-chain as HMAC-signed webhooks.**

Live on **Gno.land mainnet** (`gnoland-1`) and the Onyx testnet (`onyx-1`) — see the deployment tables below.

**Live interactive demo:** https://axon-five-omega.vercel.app/ — live Onyx
monitor, Adena wallet actions, and an HMAC webhook verifier (source in
[`web/`](web/README.md)).

**On-chain (gnoweb, mainnet):** https://gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v2
— the v2 core realm rendered natively, with its Control Center pages.
Testnet mirror: https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1

> **v2 is live on mainnet** (deployed 23 Dec 2026, same namespace): per-topic publisher
> ACLs, per-topic bounded outboxes, **fee-sponsored delivery** (subscriptions
> escrow a per-delivery reward that relayers earn), optional relayer
> allowlists with an owner escape hatch, and a gnoweb **Control Center**
> (720×200 multi-panel SVG with a live balance-invariant badge and an
> execution sparkline, full tables, and `$help&func=` action links on seven
> pages). v2 is the primary deployment below. It fixes two issues found in
> v1: interval-0 jobs could execute repeatedly within one block (now at
> most once per block, as documented), and the demo vault's `Accrue` was
> permissionless (now owner-only). v1 remains live as legacy — do not fund
> interval-0 jobs there; v0 remains untouched as a fallback.

## Architecture

```
                        Gno.land (Onyx, onyx-1)
 ┌──────────────────────────────────────────────────────────────┐
 │  target realm                core realm r/<ns>/axon/v2       │
 │  ┌─────────────┐  RegisterJob  ┌───────────────────────────┐ │
 │  │ axon_vault  │ ─────────────▶│ KEEPER                    │ │
 │  │ CheckUpkeep │               │  jobs, escrowed balances, │ │
 │  │ PerformUpkeep│◀─ ExecuteJob │  keeper rewards (ugnot)   │ │
 │  └─────────────┘   (cross call)│                           │ │
 │        │ Publish               │ EVENT BUS (outbox)        │ │
 │        ▼                       │  topics, subscriptions,   │ │
 │  ┌─────────────┐  DeliverTo    │  bounded outbox, DLQ      │ │
 │  │  axon_sub   │ ◀──────────── │  one delivery per tx      │ │
 │  │  OnEvent    │  (per sub)    └───────────────────────────┘ │
 │  └─────────────┘                          ▲ qeval / maketx   │
 └───────────────────────────────────────────┼──────────────────┘
                                             │
                            ┌────────────────┴────────────────┐
                            │ axon CLI + daemon (Go, stdlib)  │
                            │  keeper loop · delivery loop    │
                            │  webhook relay loop             │
                            └────────────────┬────────────────┘
                                             │ POST + X-Axon-Signature
                                             ▼  sha256=<hmac-sha256 hex>
                                      your HTTP endpoint
```

- **Keeper**: realms self-register a job (`RegisterJob`), fund it with `ugnot`, and any keeper account may call `ExecuteJob` when the job is due. The reward moves **only after** `PerformUpkeep` returns successfully, and accrues to the keeper's pending balance (`ClaimRewards` pays out).
- **Event bus**: `Publish` never calls handlers. It appends the event to a bounded on-chain **outbox** and snapshots the pending deliveries. A relayer then calls `DeliverTo(eventID, subID)` — **one delivery per transaction** — so a panicking subscriber aborts only its own transaction. Failures are finalized by the attested `MarkDeliveryFailed`, which dead-letters the delivery and quarantines the subscriber after its failure budget is spent.
- **Pure package** `p/<ns>/axon/v1`: shared interfaces (`UpkeepTarget`, `EventHandler`), view structs, validation, and the status SVG used by `Render()`.
- **CLI/daemon**: keeper loop polls the DoS-proof `DueJobsJSON()` getter (core state only) and confirms each candidate with a per-job `CheckJob`; delivery loop drains `PendingDeliveriesJSON()`; webhook loop relays `EventsSinceJSON(cursor)` with a persisted cursor, retry + exponential backoff, and HMAC-SHA256 signatures.

## Live deployment — Gno.land mainnet (`gnoland-1`)

Deployer / namespace: `g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv`

The v2 packages are deployed on mainnet (23 Dec 2026) and passed GPAS:

- Library (unchanged): `gno.land/p/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1`
- Core realm: [`gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v2`](https://gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v2)
- Demo vault: `gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_vault/v2`
- Demo subscriber: `gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_sub/v2`

The demo job `vault` is registered and funded on v2, with
`BalanceInvariant()` returning `true`. Browse the mainnet Control Center:
[home](https://gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v2) ·
[:jobs](https://gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v2:jobs) ·
[:topics](https://gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v2:topics) ·
[:history](https://gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v2:history)

Legacy v1 (`axon/v1`, `axon_vault/v1`, `axon_sub/v1`, deployed 16 Dec 2026)
remains live but is superseded: interval-0 jobs there can execute
repeatedly within one block, so do not fund them. The v1 demo job is
paused. A full live cycle ran on v1 mainnet before the pause.

**Looking for first external integrations.** If your realm needs scheduled
upkeep or pub/sub events, integrate using the section below and open an
issue with what worked and what broke.

## Live deployment — Onyx testnet (`onyx-1`)

Deployer / namespace: `g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv`

### v1 (testnet deployment; mainnet primary is v2 above)

| Package | Height | Deploy TX |
|---|---|---|
| [`gno.land/p/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1`](https://onyx.testnets.gno.land/p/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1) | 1566478 | `77OzrH87iZsN4bUqj3GLJccGbcAatFI4GkwVHgFWLYU=` |
| [`gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1`](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1) | 1566492 | `Q54qITS4QAAQhKK7HY0ZHZ2qJ6o+hRm5jq+X2c3o++w=` |
| [`gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_vault/v1`](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_vault/v1) | 1566527 | `5ryW0PrZrWt2TjXF+XlRCPCN2sWq/52/vYrDl13jAz4=` |
| [`gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_sub/v1`](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_sub/v1) | 1566528 | `urx5OfFO2HRDHWOe751hiRltChlBdlJF7GhsN1bKPMY=` |

Browse the v1 Control Center:
[home](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1) ·
[:jobs](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1:jobs) ·
[:topics](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1:topics) ·
[:outbox](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1:outbox) ·
[:history](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1:history) ·
[:dlq](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1:dlq)

A full live cycle has already run on v1: the demo topic `vault.tick` runs
in **ACL mode**, the job executed (`tick-1`), the healthy subscriber was
delivered **and its delivery reward was paid out of the subscription's
escrow** (the keeper's combined pending balance reached
200,000 job + 50,000 delivery = 250,000 `ugnot`, claimed in one
`ClaimRewards`), the panicking subscriber aborted on-chain and was
dead-lettered, the webhook relayed with a valid HMAC, and
`BalanceInvariant()` returned `true`. Operational note: a v1 `ExecuteJob`
measures ≈ 8.63M gas on Onyx — run the daemon with
`--gas-wanted 20000000` (the CLI default).

### v0 (previous deployment, kept as fallback)

| Package | Height | Deploy TX |
|---|---|---|
| [`gno.land/p/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v0`](https://onyx.testnets.gno.land/p/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v0) | 1565229 | `LYzJNqJu+NEiejTQyzv1+1p+IFzdJKHXdV9VYOV9YVM=` |
| [`gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v0`](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v0) | 1565239 | `qRjZmBUMFNv+M1huOm4M58tw6uoboJbO/MSY5+iHrko=` |
| [`gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_vault/v0`](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_vault/v0) | 1565254 | `+En+e5xVh9zTIw8053ZRcdfLrCUCdYoPPGrNjeYS0Xg=` |
| [`gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_sub/v0`](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_sub/v0) | 1565255 | `DzYHaXxVF3CITx6uY3n8bVNFBiJkdXoOQVCCXAr+UY8=` |

Browse the core realm (native `gnoweb` UI with inline SVG status card):
[home](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v0) ·
[:jobs](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v0:jobs) ·
[:topics](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v0:topics) ·
[:dlq](https://onyx.testnets.gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v0:dlq)

A full live cycle has already run on Onyx: job executed (`tick-1`), healthy
subscriber delivered, panicking subscriber aborted on-chain and was
dead-lettered, webhook relayed with a valid HMAC, keeper reward claimed, and
`BalanceInvariant()` returned `true`.

## Integrate axon in your realm

Import the pure package and implement one or both interfaces. Registration is
**self-registration**: your realm passes its own object in a cross call (Gno
transaction arguments are primitives, so objects cannot travel through
`MsgCall`).

```gno
package myrealm

import (
    lib  "gno.land/p/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1"
    core "gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v2"
)

// target is a package-level value of a type implementing both
// interfaces — the same pattern the demo realms (axon_vault,
// axon_sub) use on-chain.
var target = &myTarget{}

type myTarget struct{ received int }

// --- Keeper target (lib.UpkeepTarget) ---
func (t *myTarget) CheckUpkeep() (bool, string) {
    if due() { return true, "work-to-do" }
    return false, ""
}
func (t *myTarget) PerformUpkeep(cur realm, payload string) { doWork(payload) }

// --- Event handler (lib.EventHandler) ---
func (t *myTarget) OnEvent(cur realm, ev lib.Event) { t.received++ }

// Called once, from your own realm (e.g. an Init or admin function).
// Note cross(cur): cross-realm calls take the crossing realm value.
func RegisterSelf(cur realm, owner address) {
    core.CreateTopic(cross(cur), "myrealm.tick", owner, true)         // optional; owner + open-or-ACL mode
    core.RegisterJob(cross(cur), "my-job", owner, target, 0,        // interval blocks (0 = every block)
        200_000, 3)                                                 // reward ugnot, max failures
    core.Subscribe(cross(cur), "myrealm.tick", owner, target, 3, 0) // handler, max failures, delivery reward ugnot (0 = self-hosted)
}
```

Then fund the job from any user account: `core.FundJob(jobID)` with a coin
send (the CLI wraps this: `axon job fund <id> --amount <ugnot>`).

## Build and use the CLI

Requires Go (the CLI is **stdlib-only**, it builds offline) and `gnokey` from
the Gno v1.8.0 toolchain for signing. Keys never leave your gnokey keybase;
the key password is read from the `AXON_KEY_PASSWORD` environment variable.

The example below targets the Onyx testnet v1 deployment. For mainnet, point `--core`, `--vault`, and `--sub` at the v2 realms listed above.

```bash
cd cli && go build -o axon .

export AXON_KEY_PASSWORD='<your keybase password>'
./axon init --rpc https://rpc.onyx.testnets.gno.land:443 --chain-id onyx-1 \
  --core gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1 \
  --vault gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_vault/v1 \
  --sub  gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_sub/v1 \
  --key <your-key-name> --keybase <your-keybase-dir> \
  --gas-fee 20000ugnot --gas-wanted 20000000

./axon job list
./axon job fund 1 --amount 500000
./axon job trigger 1            # manual ExecuteJob
./axon job pause 1              # PauseJob (owner only)
./axon job resume 1             # ResumeJob (owner only)
./axon job withdraw 1           # WithdrawJob: refund the job balance (owner only)
./axon job claim                # ClaimRewards for the configured key
./axon topic list
./axon topic dlq
./axon topic reset 2            # ResetCircuit: un-quarantine subscriber 2 (sub owner or handler realm)
./axon topic unsubscribe 2      # Unsubscribe (sub owner or handler realm)
./axon webhook add --topic vault.tick --url https://example.com/hook --secret <shared-secret>
./axon daemon run --poll-interval 5s --enable-keeper --enable-deliver --enable-webhooks
```

Config lives at `~/.axon/config.json` (directory `0700`, file `0600`).

### Verify a webhook

Every relayed event is a POST whose body is the event JSON, signed with the
webhook's shared secret:

```
X-Axon-Signature: sha256=<hex(hmac-sha256(secret, raw-body))>
```

Verify with constant-time comparison (`hmac.Equal` in Go,
`crypto.timingSafeEqual` in Node, `hmac.compare_digest` in Python).

## Roadmap

Direction, not dates — ordered by what makes axon useful to other realms
first:

1. **Real integrations.** Copy-paste examples and reference realms (a
   yield-harvesting vault, a self-closing auction, periodic reward
   distribution) so the first external job is easy to register and fund.
2. **Richer triggers.** Beyond block intervals: cron-style schedules,
   condition triggers (execute when a value crosses a threshold), and
   chained workflows where one job's completion triggers the next.
3. **Off-chain event access.** A small SDK so applications outside Gno can
   subscribe to realm events over the existing HMAC-signed webhooks, with
   visible retry and dead-letter handling.
4. **Keeper economics.** Keeper reputation, optional bonding, and
   transparent fees — only once real usage exists to design against.

## Design decisions & honest limitations

1. **Transactional outbox + single-delivery isolation, because `revive()` is
   test-only.** In Gno v1.8.0, `revive()` is gated behind a test-mode flag
   (`gnovm/pkg/gnolang/machine.go:44`: *"only in testing mode for now"*). On a
   real chain, a cross-realm abort fails the whole transaction — so a bus that
   calls handlers inside `Publish` would let one bad subscriber poison every
   publisher. axon therefore never calls handlers in `Publish`: deliveries are
   separate transactions, each aborting in isolation, and `Publish` itself can
   never be poisoned.
2. **Attested failure reporting is a bounded trust model.** `ReportJobFailure`
   and `MarkDeliveryFailed` finalize failures that, on a real chain, leave no
   on-chain trace (the aborting transaction is rolled back). Each is gated by
   its own on-chain preconditions. `ReportJobFailure` requires: the job
   exists and is not paused, the job is due (height ≥ next run height),
   `CheckUpkeep()` itself returns ready, and at most one report per job per
   block (a rate limit, checked against the last report height).
   `MarkDeliveryFailed` requires the `(eventID, subID)` delivery to still be
   pending, and consumes it, so it cannot be reported twice. A wrongful
   report costs at most one delivery or one failure count toward a
   resettable quarantine — **it can never move funds**. (A target whose
   `CheckUpkeep` itself panics can never be failure-reported, since the
   report calls `CheckUpkeep`; such a job simply never executes and never
   accrues failures — annoying, but harmless.)
3. **Money moves only after success.** `ExecuteJob` writes schedule markers
   before the cross call, but the reward is deducted and credited only after
   `PerformUpkeep` returns. Combined with the per-job `executing` guard —
   enforced in `ExecuteJob`, `WithdrawJob`, and `ReportJobFailure` — the
   classic withdraw-during-upkeep reentrancy drain is closed (proven by the
   `Drainer` test target, whose owner is a realm calling `WithdrawJob` from
   inside `PerformUpkeep`).
4. **DoS-proof read paths.** `Render("")`, `Render("jobs")`, and
   `DueJobsJSON()` derive status from core state only — they never call into
   target realms, so one panicking `CheckUpkeep` cannot take down the UI or
   the keeper's job discovery. `CheckJob` (which does call the target) is used
   only per-job.
5. **Bounded everything.** Caps on subscribers per topic (32), topics (256),
   outbox retention (32 events/topic in v1, 100 global in v0), DLQ and
   execution history rings (100),
   payload size (512 bytes), and per-execution reward (10 GNOT).
6. **Invariants under test.** `BalanceInvariant()` — realm bank balance ≥ job
   deposits + subscription escrows + pending rewards — is asserted in unit
   tests, in the
   local `gnodev` rehearsal, and was verified live on Onyx. Delivery
   reentrancy is covered by the `Sneaky` test handler; the v0 suite is
   11 Gno tests + 13 Go tests, and v1 extends it to **17 Gno tests + 15 Go
   tests** (adding the `SubDrainer` escrow-drain target, the delivery
   money cycle, topic ACL + outbox isolation, relayer allowlists, and the
   quarantine wart regression), all passing.
7. **Known limitations.** Delivery finalization relies on an attested reporter
   (see 2) — a future Gno version with on-chain `revive()` would let the bus
   finalize failures itself. The daemon signs through the user's own `gnokey`
   (deliberate: keys stay in the keybase), so keeper throughput is bounded by
   `gnokey` process startup. Webhook relay semantics: the daemon advances
   its persisted cursor past each event after attempting delivery to all
   matching webhooks, so an endpoint that keeps failing can miss events
   (every failure is logged); a crash between a successful POST and the
   cursor save can re-send an event, so receivers should dedupe on the
   event `id`.

8. **Known cosmetic wart in the deployed v0.** If a subscriber is already
   quarantined but still has older deliveries pending in the outbox, calling
   `DeliverTo` for one of them routes through the failure path: the failure
   counter can climb past its budget (e.g. 4/3) and the event is appended to
   the DLQ again. This is untidy but harmless — the subscriber is already
   quarantined, the DLQ is a bounded ring, and no funds or other subscribers
   are affected. The sources in `contracts/` are kept byte-identical to the
   deployed (immutable) v0 rather than silently patched; the one-line fix
   (return early without counting) is noted for a future v1. **Fixed in
   v1:** a delivery to a quarantined subscriber resolves as `quarantined`
   without incrementing the failure counter or adding a DLQ entry.

9. **Open publish and a global outbox (v0).** Anyone can call `Publish` on
   any topic — there is no publisher ACL. `Event.Source` is filled in by the
   bus from the caller identity the VM reports (the publishing realm's
   pkgpath, or the user address for a direct publish) and cannot be forged
   by the publisher; subscribers and webhook receivers should filter on
   `Source` and treat payloads as untrusted. Retention is one global outbox
   of the 100 most recent events across *all* topics, so a publish flood
   can evict older, still-undelivered events. *v1 roadmap: per-topic
   publisher ACLs and per-topic outboxes.* **Addressed in v1:** topics are
   created open or ACL-restricted (creator realm auto-listed, owner-managed
   allowlist), and the outbox is a per-topic ring of 32 events, so a flood
   on one topic can never evict another topic's events.
10. **Delivery is not incentivized on-chain (v0).** Only `ExecuteJob` pays a
    keeper reward in `ugnot`. `DeliverTo` is executed by each subscriber's
    own operator (a self-hosted relayer — the axon daemon), who pays the
    delivery gas for their own subscriptions. *v1 roadmap: fee-sponsored
    delivery, e.g. a per-topic delivery bounty escrowed at publish time.*
    **Addressed in v1:** subscriptions escrow a balance (`FundSub`) and pay
    a per-delivery reward to whoever calls `DeliverTo` successfully; the
    escrow is part of the unified `BalanceInvariant()` (job deposits +
    subscription escrows + pending rewards), and the daemon skips unfunded
    deliveries instead of burning gas on them.
11. **Global registry caps without a registration deposit (v0).** Total jobs
    and topics are capped (`maxJobs = 256`, `MaxTopics = 256`) to bound
    on-chain state, but registration costs only transaction gas — no
    deposit — so on an open network the registries are exposed to squatting
    and griefing: a spammer could fill them. *v1 roadmap: a refundable
    registration deposit, or per-namespace registries so one namespace
    cannot exhaust another's capacity.* (Still open in v1 — the caps are
    unchanged; publisher ACLs and per-topic outboxes reduce the blast
    radius but do not price registration.)

12. **Errata — v0 getter bug ("phantom pending"), found while building
    v1.** In v0, `PendingDeliveriesJSON()` and the pending list inside
    `EventsSinceJSON()` read `status[subID]` for every *current*
    subscriber of a topic; a subscriber that registered *after* an event
    was published has no entry in that event's status map, and the map's
    zero value is `pending` — so the getters can report deliveries that
    never existed. In v0 the global 100-event eviction masked this in
    practice (old events disappeared before late subscribers arrived);
    the practical impact is a relayer wasting `DeliverTo` calls that
    return `not-pending`. **Fixed in v1** with an explicit map-membership
    check in both getters, and pinned by a regression test.

## Repository layout

```
contracts/   Gno packages v0 + v1 + v2 (pure lib, core realm, two demo realms) + gnowork.toml
cli/         Go CLI + daemon (stdlib only, defaults to the v1 paths) and its unit tests
web/         Next.js live interactive demo (Vercel-ready; see web/README.md)
scripts/     local gnodev rehearsal, gnodev E2E, live Onyx E2E (v0 + v1), mock webhook
```

## Testing

```bash
# Gno contracts (from contracts/, with GNOROOT pointing at a Gno v1.8.0 checkout)
gno test ./gno.land/r/<ns>/axon/v1        # 17 tests (the v0 suite has 11)
gno lint ./gno.land/...                   # clean on all 8 packages (v0 + v1)

# CLI
cd cli && go test ./...                   # 15 tests

# Web demo
cd web && npm test                        # 10 tests (HMAC verify + qeval parser)

# Local end-to-end against gnodev
scripts/rehearsal.sh                      # full money cycle + invariant
scripts/e2e-phase2.sh                     # daemon + webhook HMAC, DLQ, quarantine
```

## License

MIT — see [LICENSE](LICENSE).
