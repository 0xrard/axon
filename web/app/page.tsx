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
  const [actionMsg, setActionMsg] = useState<string>("");
  const [feed, setFeed] = useState<WebhookEntryView[]>([]);
  const [feedNote, setFeedNote] = useState<string>("");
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
      const json = (await res.json()) as { entries: WebhookEntryView[]; note?: string };
      setFeed(json.entries ?? []);
      if (json.note) setFeedNote(json.note);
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

  const act = useCallback(
    async (label: string, pkg: string, func: string, args: string[], send = "") => {
      if (!account) return;
      setActionMsg(`${label}: waiting for Adena signature…`);
      try {
        await adenaCall(account, pkg, func, args, send);
        setActionMsg(`${label}: transaction broadcast. The monitor refreshes automatically.`);
        setTimeout(() => void refresh(), 6000);
      } catch (e) {
        setActionMsg(`${label}: ${e instanceof Error ? e.message : "rejected or failed"}`);
      }
    },
    [account, refresh],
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
    <main>
      <h1>axon v1 — Live Interactive Demo</h1>
      <p className="sub">
        Keeper + event bus on Gno.land <strong>Onyx testnet (onyx-1)</strong>, read live from{" "}
        <span className="mono">{CORE}</span>. This page never touches the contracts — it reads
        through a whitelist RPC proxy and signs through your own wallet.{" "}
        <a href={GNOWEB} target="_blank" rel="noreferrer">Open the on-chain gnoweb Control Center ↗</a>
      </p>

      <div className="strip">
        <div className="metric"><div className="k">Jobs / Due</div><div className="v">{snap ? `${snap.jobs.length} / ${snap.dueIds.length}` : "…"}</div></div>
        <div className="metric"><div className="k">Topics (ACL)</div><div className="v">{snap ? `${snap.topics.length} (${aclTopics})` : "…"}</div></div>
        <div className="metric"><div className="k">Subscribers</div><div className="v">{snap ? `${totalSubs} · ${quarantined} quarantined` : "…"}</div></div>
        <div className="metric"><div className="k">Vault ticks / accrued</div><div className="v">{snap ? `${snap.ticks} / ${snap.accrued}` : "…"}</div></div>
        <div className="metric"><div className="k">Deliveries OK (demo sub)</div><div className="v">{snap ? snap.goodCount : "…"}</div></div>
        <div className="metric"><div className="k">Dead letters</div><div className="v">{snap ? snap.dlqLen : "…"}</div></div>
      </div>

      <div className="row" style={{ marginBottom: 16 }}>
        <button type="button" onClick={() => void refresh()}>Refresh now</button>
        <span className="note">
          {snapErr ? <span className="err">RPC error: {snapErr}</span> : updatedAt ? `Live · updated ${updatedAt} · auto-refresh 5s` : "Loading live chain state…"}
        </span>
      </div>

      <section className="panel" style={{ marginBottom: 12 }}>
        <h2>Try it — wallet actions (job #1 / subscription #1, the live demo instances)</h2>
        {hasAdena ? (
          <>
            <div className="row">
              {!account ? (
                <button
                  type="button"
                  className="primary"
                  onClick={async () => {
                    try {
                      setAccount(await adenaConnect());
                    } catch (e) {
                      setActionMsg(e instanceof Error ? e.message : "Adena connection failed");
                    }
                  }}
                >
                  Connect Adena
                </button>
              ) : (
                <span className="note">
                  Connected: <span className="mono">{account.address}</span>{" "}
                  {account.chainId === CHAIN_ID ? (
                    <span className="badge ok">onyx-1</span>
                  ) : (
                    <span className="badge warn">chain {account.chainId} — switch Adena to onyx-1</span>
                  )}
                </span>
              )}
            </div>
            {account && (
              <div className="row mt">
                <button type="button" onClick={() => void act("Accrue(100)", VAULT, "Accrue", ["100"])}>Accrue(100)</button>
                <button type="button" onClick={() => void act("FundJob(1)", CORE, "FundJob", ["1"], "500000ugnot")}>FundJob(1) · 500k</button>
                <button type="button" onClick={() => void act("ExecuteJob(1)", CORE, "ExecuteJob", ["1"])}>ExecuteJob(1)</button>
                <button type="button" onClick={() => void act("FundSub(1)", CORE, "FundSub", ["1"], "200000ugnot")}>FundSub(1) · 200k</button>
                <button type="button" onClick={() => void act("ClaimRewards()", CORE, "ClaimRewards", [])}>ClaimRewards()</button>
              </div>
            )}
            {actionMsg && <p className="note mt">{actionMsg}</p>}
          </>
        ) : (
          <>
            <p className="note">
              No <strong>Adena wallet</strong> detected in this browser, so on-page signing is
              disabled — nothing here is a dead button. You can still drive the live contracts
              two ways:
            </p>
            <p className="note">
              1. In <strong>gnoweb</strong> (its built-in transaction forms):{" "}
              <a href={`${GNOWEB_VAULT}$help&func=Accrue&n=100`} target="_blank" rel="noreferrer">Accrue</a> ·{" "}
              <a href={helpLink("FundJob", "&id=1")} target="_blank" rel="noreferrer">FundJob</a> ·{" "}
              <a href={helpLink("ExecuteJob", "&id=1")} target="_blank" rel="noreferrer">ExecuteJob</a> ·{" "}
              <a href={helpLink("FundSub", "&subID=1")} target="_blank" rel="noreferrer">FundSub</a> ·{" "}
              <a href={helpLink("ClaimRewards")} target="_blank" rel="noreferrer">ClaimRewards</a> ·{" "}
              <a href={helpLink("ResetCircuit")} target="_blank" rel="noreferrer">ResetCircuit</a>
            </p>
            <p className="note">2. With the <strong>axon CLI</strong> (from this repo, after <span className="mono">axon init</span>):</p>
            {CLI_COMMANDS.map((c) => (
              <div key={c.label}>
                <span className="note">{c.label}</span>
                <CopyCmd cmd={c.cmd} />
              </div>
            ))}
          </>
        )}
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
                    <td>{j.id}</td><td>{j.name}</td><td>{j.balance}</td><td>{j.rewardUgnot}</td>
                    <td>{j.executions}</td><td>{j.failures}/{j.maxFailures}</td>
                    <td>{j.paused ? <span className="badge warn">PAUSED</span> : snap.dueIds.includes(j.id) ? <span className="badge ok">DUE</span> : <span className="badge dim">idle</span>}</td>
                    <td>{account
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
          <h2>Topics &amp; subscriptions</h2>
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
                      <td>{s.balance}</td><td>{s.deliveryRewardUgnot}</td>
                      <td>{s.quarantined ? <span className="badge bad">QUARANTINED</span> : <span className="badge ok">active</span>}</td>
                      <td>{s.quarantined && (account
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
          <h2>Outbox &amp; pending deliveries</h2>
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
              <h2 className="mt">Pending deliveries</h2>
              {snap.pending.length === 0 ? <p className="note">None pending.</p> : (
                <table>
                  <thead><tr><th>Event</th><th>Sub</th><th>Reward</th><th>Funded</th><th></th></tr></thead>
                  <tbody>
                    {snap.pending.map((p) => (
                      <tr key={`${p.eventId}-${p.subId}`}>
                        <td>{p.eventId}</td><td>{p.subId}</td><td>{p.rewardUgnot}</td>
                        <td>{p.funded ? <span className="badge ok">funded</span> : <span className="badge warn">unfunded</span>}</td>
                        <td>{account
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
          <h2>Dead-letter queue</h2>
          {!snap ? <p className="note">Loading…</p> : snap.dlq.length === 0 ? <p className="note">DLQ is empty.</p> : (
            <table>
              <thead><tr><th>Event</th><th>Sub</th><th>Topic</th><th>Payload</th><th>Height</th><th></th></tr></thead>
              <tbody>
                {snap.dlq.map((d, i) => (
                  <tr key={i}>
                    <td>{d.eventId}</td><td>{d.subId}</td><td>{d.topic}</td>
                    <td className="mono">{d.payload}</td><td>{d.height}</td>
                    <td>{account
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
        <h2>Webhook receiver — live HMAC-SHA256 verification</h2>
        <p className="note">
          Point <span className="mono">axon daemon run</span> (or <span className="mono">axon webhook test</span>) at{" "}
          <span className="mono">/api/webhook</span> on this deployment. Every POST is verified against the{" "}
          <span className="mono">X-Axon-Signature</span> header in constant time. Honest limitation: the feed is an
          in-memory, per-instance buffer (max 20) — on serverless it is ephemeral and a cold instance may show an
          empty feed. The self-test below always works because it renders the POST verification response directly.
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
                setActionMsg(e instanceof Error ? e.message : "self-test failed");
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
          <p className="note mt">No deliveries buffered on this instance yet.{feedNote ? ` ${feedNote}` : ""}</p>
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
      </section>

      <p className="note mt">
        axon v1 · Onyx testnet · Contracts are immutable and unchanged by this page. Gas note: a v1{" "}
        <span className="mono">ExecuteJob</span> measures ≈ 8.63M gas on Onyx — keeper tooling should use{" "}
        <span className="mono">--gas-wanted 20000000</span>.
      </p>
    </main>
  );
}
