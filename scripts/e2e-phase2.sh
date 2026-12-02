#!/bin/bash
# axon Phase 2 — end-to-end: axon daemon vs gnodev + mock webhook server.
# Requires: gno, gnokey, gnodev (Gno v1.8.0) and Go on PATH.
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
KB="${AXON_DEV_KEYBASE:-$SCRIPT_DIR/../.dev/keybase}" # local gnodev keybase (dev fixtures only)
NS=g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv
CORE=gno.land/r/$NS/axon/v0
VAULT=gno.land/r/$NS/axon_vault/v0
SUB=gno.land/r/$NS/axon_sub/v0
ALICE=g1rze6t0ax7dkk644j7l2f8jkmevs33mw0k2c674
R="-remote http://127.0.0.1:26657"
AXON="$SCRIPT_DIR/../cli/axon"
export HOME=/tmp/axon-e2e-home
export AXON_KEY_PASSWORD=${AXON_KEY_PASSWORD:-test} # password of the LOCAL DEV keybase only

call() { # call <key> <pkgpath> <func> [args...]
  local key=$1 pkg=$2 fn=$3; shift 3
  printf 'test\n' | timeout 60 script -qec "gnokey maketx call -home $KB $R -chainid dev -gas-fee 1000000ugnot -gas-wanted 20000000 -pkgpath $pkg -func $fn $* $key" /dev/null 2>&1 | grep -cE "OK!"
}
q() { timeout 30 gnokey query vm/qeval $R -data "$1" 2>&1 | grep "^data:" | sed 's/^data: //'; }

echo "== setup via gnokey (alice) =="
echo "vault RegisterSelf OKs: $(call alice $VAULT RegisterSelf -args $ALICE -args 0 -args 200000)"
echo "sub RegisterSelf OKs:   $(call alice $SUB RegisterSelf -args $ALICE -args 3)"
echo "FundJob OKs:            $(call alice $CORE FundJob -args 1 -send 500000ugnot)"

echo "== axon init + webhook add =="
$AXON init --rpc http://127.0.0.1:26657 --chain-id dev --core $CORE --vault $VAULT --sub $SUB \
  --key bob --keybase $KB --gas-fee 1000000ugnot --gas-wanted 20000000
$AXON webhook add --topic vault.tick --url http://127.0.0.1:18080/hook --secret e2e-secret
$AXON job list

echo "== Accrue(100) =="
echo "accrue OKs: $(call alice $VAULT Accrue -args 100)"

echo "== axon daemon run (25s) =="
timeout 25 $AXON daemon run --poll-interval 1s --enable-keeper --enable-deliver --enable-webhooks \
  > /tmp/axon-daemon.log 2>&1
grep -E "keeper:|deliver:|webhooks:" /tmp/axon-daemon.log | head -12

echo "== verify on-chain state =="
echo "vault Ticks:   $(q "$VAULT.Ticks()")"
echo "sub GoodCount: $(q "$SUB.GoodCount()")"
echo "core DLQLen:   $(q "$CORE.DLQLen()")"
echo "PendingOf(bob): $(q "$CORE.PendingOf(address(\"g1np654ztsxx3tx22fxp2n2uysjnxe42nc86erwg\"))")"
$AXON topic dlq

echo "== verify webhook inbox + HMAC =="
python3 - <<'EOF'
import json, hmac, hashlib
try:
    lines = open("/tmp/webhook-inbox.jsonl").read().strip().split("\n")
except FileNotFoundError:
    lines = []
print("webhook posts received:", len(lines))
ok = False
for ln in lines:
    rec = json.loads(ln)
    want = "sha256=" + hmac.new(b"e2e-secret", rec["body"].encode(), hashlib.sha256).hexdigest()
    match = hmac.compare_digest(want, rec["signature"])
    print("path:", rec["path"], "| signature valid:", match, "| body:", rec["body"][:110])
    if match and "vault.tick" in rec["body"] and "tick-1" in rec["body"]:
        ok = True
print("E2E-WEBHOOK:", "PASS" if ok else "FAIL")
EOF
