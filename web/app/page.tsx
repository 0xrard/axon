"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CORE, VAULT, GNOWEB, GNOWEB_VAULT, CHAIN_ID, helpLink } from "@/lib/config";
import {
  fetchSnapshot,
  type ChainSnapshot,
  type PendingDelivery,
} from "@/lib/chain";
import {
  adenaAvailable,
  adenaConnect,
  adenaCall,
  type AdenaAccount,
} from "@/lib/adena";

interface WebhookEntryView {
  receivedAt: string;
  valid: boolean;
  receivedSig: string;
  id: number | null;
  topic: string | null;
  source: string | null;
  payload: string | null;
}

interface VerifyView {
  valid: boolean;
  expectedSig: string;
  receivedSig: string;
  event: unknown;
  selfTest?: boolean;
}

const CLI_COMMANDS: { label: string; cmd: string }[] = [
  { label: "Accrue(100) on the demo vault (raw gnokey call; the CLI has no accrue subcommand)", cmd: "gnokey maketx call -pkgpath gno.land/r/g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv/axon_vault/v1 -func Accrue -args 100 <your-key>" },
  { label: "Fund job #1 with 500,000 ugnot", cmd: "axon job fund 1 --amount 500000" },
  { label: "Execute job #1 as a keeper", cmd: "axon job trigger 1" },
  { label: "Fund subscription #1 delivery escrow", cmd: "axon sub fund 1 --amount 200000" },
  { label: "Claim combined keeper + delivery rewards", cmd: "axon job claim" },
  { label: "Reset a quarantined subscription's circuit", cmd: "axon topic reset <sub-id>" },
];

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

function shortAddr(a: string): string {
  return a.length > 12 ? `${a.slice(0, 5)}...${a.slice(-4)}` : a;
}

function CopyCmd({ cmd }: { cmd: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <code className="cmd">
      {cmd}{" "}
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(cmd);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch { /* clipboard unavailable */ }
        }}
      >
        {copied ? "copied" : "copy"}
      </button>
    </code>
  );
}

export default function Page() {
  const [snap, setSnap] = useState<ChainSnapshot | null>(null);
  const [snapErr, setSnapErr] = useState<string>("");
  const [updatedAt, setUpdatedAt] = useState<string>("");
  const [account, setAccount] = useState<AdenaAccount | null>(null);
  const [hasAdena, setHasAdena] = useState(false);
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  type ToastKind = "error" | "success" | "pending";
  const [toast, setToast] = useState<{ kind: ToastKind; text: string } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((kind: ToastKind, text: string) => {
    setToast({ kind, text });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 8000);
  }, []);
  const [feed, setFeed] = useState<WebhookEntryView[]>([]);
  const [verifyView, setVerifyView] = useState<VerifyView | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const s = await fetchSnapshot();
      setSnap(s);
      setSnapErr("");
      setUpdatedAt(new Date().toLocaleTimeString());
    } catch (e) {
      setSnapErr(e instanceof Error ? e.message : "failed to reach Onyx RPC");
    }
  }, []);

  const refreshFeed = useCallback(async () => {
    try {
      const res = await fetch("/api/webhook", { cache: "no-store" });
      const json = (await res.json()) as { entries: WebhookEntryView[] };
      setFeed(json.entries ?? []);
    } catch { /* feed is best-effort */ }
  }, []);

  useEffect(() => {
    setHasAdena(adenaAvailable());
    void refresh();
    void refreshFeed();
    timer.current = setInterval(() => {
      void refresh();
      void refreshFeed();
    }, 5000);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [refresh, refreshFeed]);

  const connect = useCallback(async () => {
    if (!adenaAvailable()) {
      setShowInstallHelp(true);
      return;
    }
    try {
      setAccount(await adenaConnect());
      setShowInstallHelp(false);
    } catch (e) {
      showToast("error", e instanceof Error ? e.message : "Adena connection failed");
    }
  }, [showToast]);

  const act = useCallback(
    async (label: string, pkg: string, func: string, args: string[], send = "") => {
      if (!account) return;
      showToast("pending", `${label}: waiting for Adena signature…`);
      try {
        await adenaCall(account, pkg, func, args, send);
        showToast("success", `${label}: transaction broadcast. The monitor refreshes automatically.`);
        setTimeout(() => void refresh(), 6000);
      } catch (e) {
        showToast("error", `${label}: ${e instanceof Error ? e.message : "rejected or failed"}`);
      }
    },
    [account, refresh, showToast],
  );

  // Quick actions: Adena when connected, otherwise the gnoweb $help
  // form for the same call — never a dead button.
  const quick = useCallback(
    (label: string, pkg: string, func: string, args: string[], send: string, helpUrl: string) => {
      if (account) {
        void act(label, pkg, func, args, send);
      } else {
        window.open(helpUrl, "_blank", "noreferrer");
      }
    },
    [account, act],
  );

  const deliver = useCallback(
    (p: PendingDelivery) =>
      void act(`DeliverTo(event ${p.eventId}, sub ${p.subId})`, CORE, "DeliverTo", [
        String(p.eventId),
        String(p.subId),
      ]),
    [act],
  );

  const aclTopics = snap?.topics.filter((t) => !t.openPublish).length ?? 0;
  const totalSubs = snap?.topics.reduce((n, t) => n + t.subscribers.length, 0) ?? 0;
  const quarantined = snap?.topics.reduce(
    (n, t) => n + t.subscribers.filter((s) => s.quarantined).length,
    0,
  ) ?? 0;

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-name">axon</span>
            <span className="badge ok">v1</span>
            <span className="live-status">
              {snapErr ? (
                <span className="err">RPC error: {snapErr}</span>
              ) : (
                <>Onyx · onyx-1 · {updatedAt ? `updated ${updatedAt}` : "loading…"}</>
              )}
            </span>
            <button type="button" onClick={() => void refresh()}>Refresh</button>
          </div>
          <div className="topbar-actions">
            <a href={GNOWEB} target="_blank" rel="noreferrer">gnoweb Control Center ↗</a>
            {account ? (
              <>
                <span className="mono">{shortAddr(account.address)}</span>
                {account.chainId === CHAIN_ID ? (
                  <span className="badge ok">onyx-1</span>
                ) : (
                  <span className="badge warn">chain {account.chainId} — switch to onyx-1</span>
                )}
                <button type="button" onClick={() => setAccount(null)}>Disconnect</button>
              </>
            ) : (
              <button type="button" className="primary" onClick={() => void connect()}>
                Connect Adena
              </button>
            )}
          </div>
        </div>
        {showInstallHelp && !account && (
          <div className="topbar-inner install-banner">
            <span>
              Adena wallet is not installed in this browser.{" "}
              <a href="https://adena.app" target="_blank" rel="noreferrer">Install Adena ↗</a>{" "}
              to sign transactions here — or use the gnoweb forms / axon CLI from the fallback
              section below; every action on this page works without a wallet too.
            </span>
            <button type="button" onClick={() => setShowInstallHelp(false)}>Dismiss</button>
          </div>
        )}
      </header>

      <main>
        <p className="sub">
          Keeper + event bus on Gno.land <strong>Onyx testnet</strong>, read live from{" "}
          <span className="mono">{CORE}</span> every 5 seconds. This page never touches the
          contracts — reads go through a whitelist RPC proxy, writes through your own wallet.
        </p>

        <div className="strip">
          <div className="metric">
            <div className="k">Jobs / Due</div>
            <div className="v">{snap ? `${snap.jobs.length} / ${snap.dueIds.length}` : "…"}</div>
          </div>
          <div className="metric">
            <div className="k">Topics (ACL) &amp; Subs</div>
            <div className="v">{snap ? `${snap.topics.length} (${aclTopics}) · ${totalSubs}` : "…"}</div>
            <div className="note">{snap ? `${quarantined} quarantined` : ""}</div>
          </div>
          <div className="metric">
            <div className="k">Vault Ticks &amp; Deliveries</div>
            <div className="v">{snap ? `${snap.ticks} · ${snap.goodCount}` : "…"}</div>
            <div className="note">{snap ? `accrued ${fmt(snap.accrued)}` : ""}</div>
          </div>
          <div className="metric">
            <div className="k">Dead-Letter Queue</div>
            <div className="v">{snap ? snap.dlqLen : "…"}</div>
          </div>
        </div>

        <section className="panel" style={{ marginBottom: 12 }}>
          <h2>Quick Actions</h2>
          <div className="row">
            <button type="button" onClick={() => quick("Accrue(100)", VAULT, "Accrue", ["100"], "", `${GNOWEB_VAULT}$help&func=Accrue&n=100`)}>Accrue(100)</button>
            <button type="button" onClick={() => quick("FundJob(1)", CORE, "FundJob", ["1"], "500000ugnot", helpLink("FundJob", "&id=1"))}>FundJob(1) · 500k</button>
            <button type="button" onClick={() => quick("ExecuteJob(1)", CORE, "ExecuteJob", ["1"], "", helpLink("ExecuteJob", "&id=1"))}>ExecuteJob(1)</button>
            <button type="button" onClick={() => quick("FundSub(1)", CORE, "FundSub", ["1"], "200000ugnot", helpLink("FundSub", "&subID=1"))}>FundSub(1) · 200k</button>
            <button type="button" onClick={() => quick("ClaimRewards()", CORE, "ClaimRewards", [], "", helpLink("ClaimRewards"))}>ClaimRewards()</button>
          </div>
          <p className="note mt">
            {account
              ? "Connected via Adena — actions sign in your wallet and act on job #1 / subscription #1, the live demo instances."
              : "Not connected — actions open the matching gnoweb transaction form instead. Connect Adena (top right) to sign here."}
          </p>
          <details className="mt">
            <summary>CLI &amp; gnoweb fallback (for operators without Adena)</summary>
            <div className="mt">
              <p className="note">
                gnoweb forms:{" "}
                <a href={`${GNOWEB_VAULT}$help&func=Accrue&n=100`} target="_blank" rel="noreferrer">Accrue</a> ·{" "}
                <a href={helpLink("FundJob", "&id=1")} target="_blank" rel="noreferrer">FundJob</a> ·{" "}
                <a href={helpLink("ExecuteJob", "&id=1")} target="_blank" rel="noreferrer">ExecuteJob</a> ·{" "}
                <a href={helpLink("FundSub", "&subID=1")} target="_blank" rel="noreferrer">FundSub</a> ·{" "}
                <a href={helpLink("ClaimRewards")} target="_blank" rel="noreferrer">ClaimRewards</a> ·{" "}
                <a href={helpLink("ResetCircuit")} target="_blank" rel="noreferrer">ResetCircuit</a>
              </p>
              <p className="note">With the axon CLI (from this repo, after <span className="mono">axon init</span>):</p>
              {CLI_COMMANDS.map((c) => (
                <div key={c.label}>
                  <span className="note">{c.label}</span>
                  <CopyCmd cmd={c.cmd} />
                </div>
              ))}
            </div>
          </details>
        </section>

        <div className="grid">
          <section className="panel">
            <h2>Jobs</h2>
            {!snap ? <p className="note">Loading…</p> : (
              <table>
                <thead><tr><th>ID</th><th>Name</th><th>Balance</th><th>Reward</th><th>Execs</th><th>Fail</th><th>Status</th><th></th></tr></thead>
                <tbody>
                  {snap.jobs.map((j) => (
                    <tr key={j.id}>
                      <td>{j.id}</td><td>{j.name}</td><td>{fmt(j.balance)}</td><td>{fmt(j.rewardUgnot)}</td>
                      <td>{j.executions}</td><td>{j.failures}/{j.maxFailures}</td>
                      <td>{j.paused ? <span className="badge warn">PAUSED</span> : snap.dueIds.includes(j.id) ? <span className="badge ok">DUE</span> : <span className="badge dim">idle</span>}</td>
                      <td className="nowrap">{account
                        ? <button type="button" onClick={() => void act(`ExecuteJob(${j.id})`, CORE, "ExecuteJob", [String(j.id)])}>Execute</button>
                        : <a href={helpLink("ExecuteJob", `&id=${j.id}`)} target="_blank" rel="noreferrer">Execute ↗</a>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="panel">
            <h2>Topics &amp; Subscriptions</h2>
            {!snap ? <p className="note">Loading…</p> : snap.topics.map((t) => (
              <div key={t.name} style={{ marginBottom: 12 }}>
                <div className="row">
                  <strong>{t.name}</strong>
                  {t.openPublish ? <span className="badge dim">OPEN</span> : <span className="badge ok">ACL</span>}
                  <span className="note">{t.events} events</span>
                </div>
                <table>
                  <thead><tr><th>Sub</th><th>Received</th><th>Fail</th><th>Escrow</th><th>Reward/delivery</th><th>Status</th><th></th></tr></thead>
                  <tbody>
                    {t.subscribers.map((s) => (
                      <tr key={s.id}>
                        <td>#{s.id}</td><td>{s.received}</td><td>{s.failures}/{s.maxFailures}</td>
                        <td>{fmt(s.balance)}</td><td>{fmt(s.deliveryRewardUgnot)}</td>
                        <td>{s.quarantined ? <span className="badge bad">QUARANTINED</span> : <span className="badge ok">active</span>}</td>
                        <td className="nowrap">{s.quarantined && (account
                          ? <button type="button" onClick={() => void act(`ResetCircuit(${s.id})`, CORE, "ResetCircuit", [String(s.id)])}>Reset</button>
                          : <a href={helpLink("ResetCircuit", `&subID=${s.id}`)} target="_blank" rel="noreferrer">Reset ↗</a>)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </section>

          <section className="panel">
            <h2>Outbox &amp; Pending Deliveries</h2>
            {!snap ? <p className="note">Loading…</p> : (
              <>
                <table>
                  <thead><tr><th>Event</th><th>Topic</th><th>Payload</th><th>Pending subs</th></tr></thead>
                  <tbody>
                    {[...snap.events].reverse().slice(0, 10).map((e) => (
                      <tr key={e.id}><td>{e.id}</td><td>{e.topic}</td><td className="mono">{e.payload}</td><td>{e.pending.length ? e.pending.join(", ") : "—"}</td></tr>
                    ))}
                  </tbody>
                </table>
                <h2 className="mt">Pending Deliveries</h2>
                {snap.pending.length === 0 ? <p className="note">None pending.</p> : (
                  <table>
                    <thead><tr><th>Event</th><th>Sub</th><th>Reward</th><th>Funded</th><th></th></tr></thead>
                    <tbody>
                      {snap.pending.map((p) => (
                        <tr key={`${p.eventId}-${p.subId}`}>
                          <td>{p.eventId}</td><td>{p.subId}</td><td>{fmt(p.rewardUgnot)}</td>
                          <td>{p.funded ? <span className="badge ok">funded</span> : <span className="badge warn">unfunded</span>}</td>
                          <td className="nowrap">{account
                            ? <button type="button" disabled={!p.funded} onClick={() => deliver(p)}>Deliver</button>
                            : <a href={helpLink("DeliverTo", `&eventID=${p.eventId}&subID=${p.subId}`)} target="_blank" rel="noreferrer">Deliver ↗</a>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}
          </section>

          <section className="panel">
            <h2>Dead-Letter Queue</h2>
            {!snap ? <p className="note">Loading…</p> : snap.dlq.length === 0 ? <p className="note">DLQ is empty.</p> : (
              <table>
                <thead><tr><th>Event</th><th>Sub</th><th>Topic</th><th>Payload</th><th>Height</th><th></th></tr></thead>
                <tbody>
                  {snap.dlq.map((d, i) => (
                    <tr key={i}>
                      <td>{d.eventId}</td><td>{d.subId}</td><td>{d.topic}</td>
                      <td className="mono">{d.payload}</td><td>{fmt(d.height)}</td>
                      <td className="nowrap">{account
                        ? <button type="button" onClick={() => void act(`ResetCircuit(${d.subId})`, CORE, "ResetCircuit", [String(d.subId)])}>Reset circuit</button>
                        : <a href={helpLink("ResetCircuit", `&subID=${d.subId}`)} target="_blank" rel="noreferrer">Reset ↗</a>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>

        <section className="panel mt">
          <h2>Webhook Verifier — Live HMAC-SHA256</h2>
          <p className="note">
            Point <span className="mono">axon daemon run</span> (or <span className="mono">axon webhook test</span>) at{" "}
            <span className="mono">/api/webhook</span> on this deployment. Every POST is verified against the{" "}
            <span className="mono">X-Axon-Signature</span> header in constant time.
          </p>
          <div className="row mt">
            <button
              type="button"
              className="primary"
              onClick={async () => {
                try {
                  const res = await fetch("/api/webhook/test", { method: "POST" });
                  setVerifyView((await res.json()) as VerifyView);
                  void refreshFeed();
                } catch (e) {
                  showToast("error", e instanceof Error ? e.message : "self-test failed");
                }
              }}
            >
              Test Signed Webhook
            </button>
            <button type="button" onClick={() => void refreshFeed()}>Refresh feed</button>
          </div>
          {verifyView && (
            <div className="feed-item">
              <div className="row">
                {verifyView.valid ? <span className="badge ok">HMAC VALID ✓</span> : <span className="badge bad">INVALID ✗</span>}
                <span className="note">self-test response (rendered directly from the POST)</span>
              </div>
              <div className="mono mt">expected: {verifyView.expectedSig}</div>
              <div className="mono">received: {verifyView.receivedSig}</div>
              <div className="mono">event: {JSON.stringify(verifyView.event)}</div>
            </div>
          )}
          {feed.length === 0 ? (
            <p className="note mt">No deliveries buffered on this instance yet.</p>
          ) : (
            feed.map((f, i) => (
              <div className="feed-item" key={i}>
                <div className="row">
                  {f.valid ? <span className="badge ok">HMAC VALID ✓</span> : <span className="badge bad">INVALID ✗</span>}
                  <span>event {f.id ?? "?"}</span>
                  <span className="note">{f.topic ?? ""} · {new Date(f.receivedAt).toLocaleTimeString()}</span>
                </div>
                <div className="mono">source: {f.source ?? ""}</div>
                <div className="mono">payload: {f.payload ?? ""}</div>
              </div>
            ))
          )}
          <p className="note mt">
            Note: the feed is an in-memory, per-instance buffer (max 20), so on serverless it is
            ephemeral — the self-test above always works because it renders the POST response directly.
          </p>
        </section>

        <p className="note mt">
          axon v1 · Onyx testnet · Contracts are immutable and unchanged by this page. Gas note: a v1{" "}
          <span className="mono">ExecuteJob</span> measures ≈ 8.63M gas on Onyx — keeper tooling should use{" "}
          <span className="mono">--gas-wanted 20000000</span>.
        </p>
      </main>
      {toast && (
        <div className={`toast ${toast.kind}`} role="status">
          <span className="toast-text">{toast.text}</span>
          <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => setToast(null)}>
            ×
          </button>
        </div>
      )}
    </>
  );
}
