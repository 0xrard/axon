#!/bin/bash
# axon v1 — live end-to-end on Onyx (onyx-1) via the local relay.
export PATH="$HOME/tools/bin:$HOME/tools/go/bin:$PATH"
KB="${AXON_KEYBASE:-$HOME/.axon-keybase}"
NS=g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv
CORE=gno.land/r/$NS/axon/v1
VAULT=gno.land/r/$NS/axon_vault/v1
SUB=gno.land/r/$NS/axon_sub/v1
R="-remote http://127.0.0.1:26657"
AXON="$(cd "$(dirname "$0")/.." && pwd)/cli/axon"
export AXON_KEY_PASSWORD="${AXON_KEY_PASSWORD:?set AXON_KEY_PASSWORD to your keybase password}"
export HOME=/tmp/axon-onyx-v1-home

call() { # call <pkgpath> <func> [args...]
  local pkg=$1 fn=$2; shift 2
  printf '%s\n' "$AXON_KEY_PASSWORD" | timeout 120 gnokey maketx call -home $KB $R -chainid onyx-1 \
    -insecure-password-stdin -gas-fee 9000ugnot -gas-wanted 8000000 \
    -pkgpath $pkg -func $fn "$@" axon-deployer 2>&1 | grep -cE "OK!"
}
q() { timeout 30 gnokey query vm/qeval $R -data "$1" 2>&1 | grep "^data:" | sed 's/^data: //'; }

echo "== RegisterSelf on Onyx (v1) =="
echo "vault RegisterSelf OKs: $(call $VAULT RegisterSelf -args $NS -args 0 -args 200000)"
echo "sub RegisterSelf OKs:   $(call $SUB RegisterSelf -args $NS -args 3 -args 50000)"

echo "== axon init (Onyx, v1 paths) + webhook add =="
$AXON init --rpc http://127.0.0.1:26657 --chain-id onyx-1 --core $CORE --vault $VAULT --sub $SUB \
  --key axon-deployer --keybase $KB --gas-fee 20000ugnot --gas-wanted 20000000
$AXON webhook add --topic vault.tick --url http://127.0.0.1:18080/hook --secret onyx-secret

echo "== fund job + fund sub (delivery escrow) + accrue =="
$AXON job fund 1 --amount 500000
$AXON sub fund 1 --amount 200000
echo "Accrue OKs: $(call $VAULT Accrue -args 100)"
$AXON topic list

echo "== axon daemon run LIVE on Onyx v1 (60s) =="
timeout 60 $AXON daemon run --poll-interval 2s --enable-keeper --enable-deliver --enable-webhooks \
  > /tmp/axon-daemon-onyx-v1.log 2>&1
grep -E "keeper:|deliver:|webhooks:" /tmp/axon-daemon-onyx-v1.log | head -10

echo "== verify on-chain state (Onyx v1) =="
echo "vault Ticks:    $(q "$VAULT.Ticks()")"
echo "sub GoodCount:  $(q "$SUB.GoodCount()")"
echo "core DLQLen:    $(q "$CORE.DLQLen()")"
echo "SubBalance(1):  $(q "$CORE.SubBalance(1)")"
echo "PendingOf(deployer): $(q "$CORE.PendingOf(address(\"$NS\"))")  (expect 250000 = 200000 job + 50000 delivery)"
echo "BalanceInvariant (via maketx call, crossing fn):"
printf '%s\n' "$AXON_KEY_PASSWORD" | timeout 120 gnokey maketx call -home $KB $R -chainid onyx-1 \
  -insecure-password-stdin -gas-fee 9000ugnot -gas-wanted 8000000 \
  -pkgpath $CORE -func BalanceInvariant axon-deployer 2>&1 | grep -E "true|false" | head -2
$AXON topic dlq

echo "== claim rewards (combined keeper + delivery) =="
$AXON job claim
echo "PendingOf(deployer) after claim: $(q "$CORE.PendingOf(address(\"$NS\"))")"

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
    want = "sha256=" + hmac.new(b"onyx-secret", rec["body"].encode(), hashlib.sha256).hexdigest()
    match = hmac.compare_digest(want, rec["signature"])
    print("path:", rec["path"], "| signature valid:", match, "| body:", rec["body"][:110])
    if match and "vault.tick" in rec["body"] and "tick-1" in rec["body"]:
        ok = True
print("ONYX-WEBHOOK:", "PASS" if ok else "FAIL")
EOF
