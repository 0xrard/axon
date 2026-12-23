# axon v1.0.0 — live on Gno.land mainnet

axon is a keeper/scheduler + pub/sub event bus in one Gno.land realm,
with a Go CLI/daemon and HMAC-signed off-chain webhooks.

## Live
- Mainnet core realm: gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon/v1
- Demo: https://axon-five-omega.vercel.app/
- All four v1 packages deployed on mainnet 16 Dec 2026, passed GPAS.
- A full mainnet cycle has run: job registered and funded, event
  published and delivered, delivery reward paid from escrow,
  BalanceInvariant() true, rewards claimed.

## Features
- Keeper jobs with escrowed ugnot rewards, paid only after PerformUpkeep succeeds
- Pub/sub topics with per-topic publisher ACLs and bounded outboxes
- Fee-sponsored delivery: subscriptions escrow a per-delivery reward
- Optional relayer allowlists with an owner escape hatch
- One delivery per transaction, so a panicking subscriber aborts alone
- Go CLI/daemon (stdlib-only): keeper, delivery, and webhook loops

## Looking for first external integrations
If your realm needs scheduled upkeep or events, see "Integrate axon in
your realm" in the README and open an integration report issue.
