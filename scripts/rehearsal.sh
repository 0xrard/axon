#!/bin/bash
# axon Phase 1 — gnodev rehearsal driver (local dev chain only).
# Requires: gno, gnokey, gnodev (Gno v1.8.0) and Go on PATH.
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
KB="${AXON_DEV_KEYBASE:-$SCRIPT_DIR/../.dev/keybase}" # local gnodev keybase (dev fixtures only)
NS=g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv
CORE=gno.land/r/$NS/axon/v0
VAULT=gno.land/r/$NS/axon_vault/v0
SUB=gno.land/r/$NS/axon_sub/v0
ALICE=g1rze6t0ax7dkk644j7l2f8jkmevs33mw0k2c674
BOB=g1np654ztsxx3tx22fxp2n2uysjnxe42nc86erwg
R="-remote http://127.0.0.1:26657"

call() { # call <key> <pkgpath> <func> [extra gnokey args...]
  local key=$1 pkg=$2 fn=$3; shift 3
  printf 'test\n' | timeout 60 script -qec "gnokey maketx call -home $KB $R -chainid dev -gas-fee 1000000ugnot -gas-wanted 20000000 -pkgpath $pkg -func $fn $* $key" /dev/null 2>&1 \
    | grep -E '^\(".*"|OK!|Error|panic' | head -3
}
q() { timeout 30 gnokey query vm/qeval $R -data "$1" 2>&1 | grep "^data:" | sed 's/^data: //'; }
bal() { timeout 30 gnokey query bank/balances/$1 $R 2>&1 | grep "^data:" | sed 's/^data: //'; }

echo "alice balance: $(bal $ALICE)"
echo "bob balance:   $(bal $BOB)"
echo "== vault RegisterSelf(owner=alice, interval=0, reward=200000) =="; call alice $VAULT RegisterSelf -args $ALICE -args 0 -args 200000
echo "== sub RegisterSelf(owner=alice, badMaxFailures=3) -> (good,bad) =="; call alice $SUB RegisterSelf -args $ALICE -args 3
echo "== FundJob(1) send 500000ugnot (alice) =="; call alice $CORE FundJob -args 1 -send 500000ugnot
echo "JobBalance(1): $(q "$CORE.JobBalance(1)")"
echo "== Accrue(100) =="; call alice $VAULT Accrue -args 100
echo "CheckJob(1): $(q "$CORE.CheckJob(1)")"
echo "== ExecuteJob(1) by bob (keeper) =="; call bob $CORE ExecuteJob -args 1
echo "vault Ticks: $(q "$VAULT.Ticks()")"
echo "LastEventID: $(q "$CORE.LastEventID()")  PendingDeliveries(1): $(q "$CORE.PendingDeliveries(1)")"
echo "JobBalance(1): $(q "$CORE.JobBalance(1)")  PendingOf(bob): $(q "$CORE.PendingOf(address(\"$BOB\"))")"
echo "== DeliverTo(event 1, good sub 1) by bob =="; call bob $CORE DeliverTo -args 1 -args 1
echo "sub GoodCount: $(q "$SUB.GoodCount()")  GoodLast: $(q "$SUB.GoodLast()")"
echo "== DeliverTo(event 1, bad sub 2) by bob -- EXPECT TX FAILURE =="; call bob $CORE DeliverTo -args 1 -args 2
echo "== MarkDeliveryFailed(1, 2) by bob =="; call bob $CORE MarkDeliveryFailed -args 1 -args 2
echo "DLQLen: $(q "$CORE.DLQLen()")  SubFailures(2): $(q "$CORE.SubFailures(2)")  BadCalls: $(q "$SUB.BadCalls()")"
echo "DLQJSON: $(q "$CORE.DLQJSON()")"
echo "bob balance before claim: $(bal $BOB)"
echo "== ClaimRewards (bob) =="; call bob $CORE ClaimRewards
echo "bob balance after claim:  $(bal $BOB)"
echo "== BalanceInvariant =="; call alice $CORE BalanceInvariant
echo "== WithdrawJob(1) by alice (owner) =="; call alice $CORE WithdrawJob -args 1
echo "JobBalance(1) after withdraw: $(q "$CORE.JobBalance(1)")"
echo "alice balance end: $(bal $ALICE)"
echo "== BalanceInvariant (final) =="; call alice $CORE BalanceInvariant
echo "JobsJSON: $(q "$CORE.JobsJSON()")"
echo "TopicsJSON: $(q "$CORE.TopicsJSON()")"
