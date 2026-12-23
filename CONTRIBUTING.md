# Contributing to axon

Thanks for trying axon. The most useful contribution right now is an
external integration report: a realm that registers a job, publishes to a
topic, or subscribes to one, on mainnet or Onyx.

## Report an integration
Open an issue with the "Integration report" template: your realm path,
which axon features you used, the transaction or gnoweb link, and anything
that was confusing or broke.

## Report a bug
Open an issue with the "Bug report" template. Include the network
(mainnet `gnoland-1` or Onyx `onyx-1`), the realm path, the exact call,
and the error or unexpected state.

## Code changes
- Realm/package changes: keep `gno lint` clean and `gno test` green.
- CLI changes: the CLI is Go stdlib-only; keep it that way.
- Small, focused pull requests with a clear description are easiest to review.

## Security
If you find a way to move funds incorrectly or break the balance
invariant, please open an issue marked [security] with minimal detail and
wait for a reply before publishing specifics.
