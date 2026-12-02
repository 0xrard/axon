"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CORE, VAULT, GNOWEB, GNOWEB_VAULT, CHAIN_ID, helpLink } from "@/lib/config";
import {
  fetchSnapshot,
  fetchBlockHeight,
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

interface ComposeView {
  valid: boolean;
  tampered: boolean;
  sentBody: string;
}

interface ActivityItem {
  time: string;
  bad: boolean;
  text: string;
  note?: string;
}

interface Bar {
  h: number;
  bad: boolean;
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

function hhmm(d: Date): string {
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

function CopyCmd({ cmd }: { cmd: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <code className="cmd cmdblock">
      {cmd}
      <button
        type="button"
        className={`copy-btn${copied ? " copied" : ""}`}
        title="Copy command"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(cmd);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          } catch { /* clipboard unavailable */ }
        }}
      >
        {copied ? "✓" : "⧉"}
      </button>
    </code>
  );
}

// Derive Live Activity items + sparkline bars from the difference
// between two consecutive snapshots. Everything here is observed state
// change — nothing is invented: an item appears only when the chain
// state actually moved between polls.
function diffSnapshots(
  prev: ChainSnapshot,
  next: ChainSnapshot,
): { items: ActivityItem[]; bars: Bar[] } {
  const items: ActivityItem[] = [];
  const bars: Bar[] = [];
  const time = hhmm(new Date());
  const key = (p: PendingDelivery) => `${p.eventId}-${p.subId}`;
  const nextPending = new Set(next.pending.map(key));
  const disappeared = prev.pending.filter((p) => !nextPending.has(key(p)));
  let successes = Math.max(0, next.goodCount - prev.goodCount);
  let failures = Math.max(0, next.dlqLen - prev.dlqLen);

  for (const p of disappeared) {
    if (successes > 0) {
      successes--;
      items.push({
        time,
        bad: false,
        text: `Delivery of event ${p.eventId} → sub #${p.subId} succeeded`,
        note: p.rewardUgnot > 0 ? `(+${fmt(p.rewardUgnot)} from escrow)` : undefined,
      });
      bars.push({ h: 55, bad: false });
    } else {
      failures = Math.max(0, failures - 1);
      items.push({
        time,
        bad: true,
        text: `Delivery of event ${p.eventId} → sub #${p.subId} failed, moved to the DLQ`,
      });
      bars.push({ h: 66, bad: true });
    }
  }
  while (successes > 0) {
    successes--;
    items.push({ time, bad: false, text: "Delivery succeeded" });
    bars.push({ h: 55, bad: false });
  }
  while (failures > 0) {
    failures--;
    items.push({ time, bad: true, text: "Delivery failed, moved to the DLQ" });
    bars.push({ h: 66, bad: true });
  }

  for (const j of next.jobs) {
    const pj = prev.jobs.find((x) => x.id === j.id);
    if (!pj) continue;
    if (j.executions > pj.executions) {
      items.push({
        time,
        bad: false,
        text:
          j.name === "vault"
            ? `Job #${j.id} executed · event tick-${next.ticks} published`
            : `Job #${j.id} executed · event published`,
      });
      bars.push({ h: 80, bad: false });
    }
    if (j.balance > pj.balance) {
      items.push({ time, bad: false, text: `Job #${j.id} funded with ${fmt(j.balance - pj.balance)}` });
      bars.push({ h: 38, bad: false });
    }
  }

  const prevSubs = new Map(prev.topics.flatMap((t) => t.subscribers).map((s) => [s.id, s]));
  for (const s of next.topics.flatMap((t) => t.subscribers)) {
    const ps = prevSubs.get(s.id);
    if (ps && s.balance > ps.balance) {
      items.push({
        time,
        bad: false,
        text: `Subscription #${s.id} escrow funded with ${fmt(s.balance - ps.balance)}`,
      });
      bars.push({ h: 38, bad: false });
    }
  }
  return { items, bars };
}

// Seed the sparkline from the first snapshot: one bar per recent event,
// with a red bar after any event that has a DLQ entry.
function seedBars(s: ChainSnapshot): Bar[] {
  const bars: Bar[] = [];
  const dlqEvents = new Set(s.dlq.map((d) => d.eventId));
  for (const e of [...s.events].sort((a, b) => a.id - b.id)) {
    bars.push({ h: 62, bad: false });
    if (dlqEvents.has(e.id)) bars.push({ h: 66, bad: true });
  }
  return bars.slice(-18);
}

type View = "home" | "cli" | "playground";

export default function Page() {
  const [view, setView] = useState<View>("home");
  const [snap, setSnap] = useState<ChainSnapshot | null>(null);
  const [snapErr, setSnapErr] = useState<string>("");
  const [updatedAt, setUpdatedAt] = useState<string>("");
  const [blockHeight, setBlockHeight] = useState<number>(0);
  const [account, setAccount] = useState<AdenaAccount | null>(null);
  const [hasAdena, setHasAdena] = useState(false);
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  type ToastKind = "error" | "success" | "pending";
  const [toast, setToast] = useState<{ kind: ToastKind; text: string } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((kind: ToastKind, text: string) => {
    setToast({ kind, text });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 5000);
  }, []);
  const [feed, setFeed] = useState<WebhookEntryView[]>([]);
  // Guided tour (coach marks): null = off, 0..3 = steps, 4 = done.
  const [tourStep, setTourStep] = useState<number | null>(null);
  const tourBase = useRef<{ ticks: number; good: number }>({ ticks: 0, good: 0 });
  const [verifyView, setVerifyView] = useState<VerifyView | null>(null);
  const [composeBody, setComposeBody] = useState(
    `{"id": 7, "topic": "vault.tick", "source": "${CORE}", "payload": "hello-judges"}`,
  );
  const [composeView, setComposeView] = useState<ComposeView | null>(null);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [bars, setBars] = useState<Bar[]>([]);
  const [ticksHistory, setTicksHistory] = useState<number[]>([]);
  const [flash, setFlash] = useState(false);
  const prevSnap = useRef<ChainSnapshot | null>(null);
  const seeded = useRef(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const s = await fetchSnapshot();
      const prev = prevSnap.current;
      if (prev) {
        const { items, bars: newBars } = diffSnapshots(prev, s);
        if (items.length) {
          setActivity((old) => [...items.reverse(), ...old].slice(0, 8));
          setBars((old) => [...old, ...newBars].slice(-18));
          setFlash(true);
        } else {
          setFlash(false);
        }
      } else if (!seeded.current) {
        seeded.current = true;
        setBars(seedBars(s));
      }
      prevSnap.current = s;
      setTicksHistory((old) => [...old, s.ticks].slice(-7));
      setSnap(s);
      setSnapErr("");
      setUpdatedAt(new Date().toLocaleTimeString());
      try {
        setBlockHeight(await fetchBlockHeight());
      } catch { /* height is decorative; keep the last value */ }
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
        if (tourStep === 3 && func === "ClaimRewards") setTourStep(4);
        setTimeout(() => void refresh(), 6000);
      } catch (e) {
        showToast("error", `${label}: ${e instanceof Error ? e.message : "rejected or failed"}`);
      }
    },
    [account, refresh, showToast, tourStep],
  );

  // Quick actions: Adena when connected, otherwise the gnoweb $help
  // form for the same call — never a dead button.
  const quick = useCallback(
    (label: string, pkg: string, func: string, args: string[], send: string, helpUrl: string) => {
      if (account) {
        void act(label, pkg, func, args, send);
      } else {
        window.open(helpUrl, "_blank", "noreferrer");
        if (tourStep === 3 && func === "ClaimRewards") setTourStep(4);
      }
    },
    [account, act, tourStep],
  );

  const deliver = useCallback(
    (p: PendingDelivery) =>
      void act(`DeliverTo(event ${p.eventId}, sub ${p.subId})`, CORE, "DeliverTo", [
        String(p.eventId),
        String(p.subId),
      ]),
    [act],
  );

  const compose = useCallback(
    async (tamper: boolean) => {
      try {
        const res = await fetch("/api/webhook/compose", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ body: composeBody, tamper }),
        });
        const json = (await res.json()) as {
          ok: boolean;
          valid?: boolean;
          sentBody?: string;
          error?: string;
        };
        if (!json.ok) throw new Error(json.error ?? "compose failed");
        setComposeView({ valid: !!json.valid, tampered: tamper, sentBody: json.sentBody ?? composeBody });
        void refreshFeed();
      } catch (e) {
        showToast("error", e instanceof Error ? e.message : "compose failed");
      }
    },
    [composeBody, refreshFeed, showToast],
  );

  // The delivery the tour points at: the newest funded pending delivery,
  // preferring one that pays a delivery reward (the demo's healthy sub).
  const tourDelivery = snap
    ? [...snap.pending]
        .filter((p) => p.funded)
        .sort((a, b) => Number(b.rewardUgnot > 0) - Number(a.rewardUgnot > 0) || b.eventId - a.eventId)[0]
    : undefined;

  // Capture baselines when a measured step starts.
  useEffect(() => {
    if (!snap) return;
    if (tourStep === 1) tourBase.current.ticks = snap.ticks;
    if (tourStep === 2) tourBase.current.good = snap.goodCount;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourStep]);

  // Advance the tour from on-chain state — the visitor clicks the real
  // buttons; the spotlight moves when the chain confirms the step.
  useEffect(() => {
    if (!snap || tourStep === null || tourStep >= 3) return;
    if (tourStep === 0 && snap.accrued >= 100) setTourStep(1);
    else if (tourStep === 1 && snap.ticks > tourBase.current.ticks) setTourStep(2);
    else if (tourStep === 2 && snap.goodCount > tourBase.current.good) setTourStep(3);
  }, [snap, tourStep]);

  // Bring the delivery target into view when step 2 starts.
  useEffect(() => {
    if (tourStep === 2 && tourDelivery) {
      document
        .getElementById(`deliver-${tourDelivery.eventId}-${tourDelivery.subId}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [tourStep, tourDelivery]);

  // Esc exits the tour.
  useEffect(() => {
    if (tourStep === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTourStep(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tourStep]);

  const TOUR_TEXT: { title: string; body: string }[] = [
    {
      title: "Step 1 of 4 — Accrue(100)",
      body: "Fill the demo vault with 100 units of yield. Without this the job is not due and ExecuteJob has nothing to harvest. Click the highlighted Accrue(100) button above.",
    },
    {
      title: "Step 2 of 4 — ExecuteJob(1)",
      body: "Act as the keeper: execute the due job. The vault is harvested, a new tick event is published to the vault.tick topic, and the 200,000 ugnot reward moves to your pending rewards. Click the highlighted ExecuteJob(1).",
    },
    {
      title: "Step 3 of 4 — Deliver",
      body: "Deliver the newest event to the healthy subscriber. The subscription escrow pays 50,000 ugnot to the relayer (you) as soon as the handler succeeds. Click the highlighted Deliver button in the Pending Deliveries table.",
    },
    {
      title: "Step 4 of 4 — ClaimRewards()",
      body: "Claim the combined keeper + delivery rewards (250,000 ugnot) to your wallet. Click the highlighted ClaimRewards().",
    },
  ];

  const aclTopics = snap?.topics.filter((t) => !t.openPublish).length ?? 0;
  const totalSubs = snap?.topics.reduce((n, t) => n + t.subscribers.length, 0) ?? 0;
  const quarantined = snap?.topics.reduce(
    (n, t) => n + t.subscribers.filter((s) => s.quarantined).length,
    0,
  ) ?? 0;

  // Ticks sparkline points for the Vault metric card.
  const sparkPoints = (() => {
    if (ticksHistory.length < 2) return "";
    const min = Math.min(...ticksHistory);
    const max = Math.max(...ticksHistory);
    const span = max - min || 1;
    return ticksHistory
      .map((v, i) => `${(i / (ticksHistory.length - 1)) * 120},${15 - ((v - min) / span) * 12}`)
      .join(" ");
  })();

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
                <>
                  <span className="live-dot">●</span> LIVE · onyx-1
                  {blockHeight > 0 && <> · block #{fmt(blockHeight)}</>}
                  {" · "}
                  {updatedAt ? `updated ${updatedAt}` : "loading…"}
                </>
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
              to sign transactions here — or use the CLI tab above (gnoweb forms + axon CLI);
              every action on this page works without a wallet too.
            </span>
            <button type="button" onClick={() => setShowInstallHelp(false)}>Dismiss</button>
          </div>
        )}
      </header>

      <nav className="navbar">
        <button type="button" className={view === "home" ? "active" : undefined} onClick={() => setView("home")}>Home</button>
        <button type="button" className={view === "cli" ? "active" : undefined} onClick={() => setView("cli")}>CLI</button>
        <button type="button" className={view === "playground" ? "active" : undefined} onClick={() => setView("playground")}>Playground</button>
        {tourStep === null && (
          <button
            type="button"
            className="tour-start"
            onClick={() => {
              setView("home");
              setTourStep(0);
            }}
          >
            ▶ Start Demo Tour
          </button>
        )}
      </nav>

      <main>
        {view === "home" && (
          <>
            <div className="strip">
              <div className="metric">
                <div className="k">Jobs / Due</div>
                <div className="v">{snap ? `${snap.jobs.length} / ${snap.dueIds.length}` : "…"}</div>
                <div className="note">
                  {snap ? (snap.dueIds.length ? `${snap.dueIds.length} due now` : `idle — accrued ${fmt(snap.accrued)}`) : ""}
                </div>
              </div>
              <div className="metric">
                <div className="k">Topics (ACL) &amp; Subs</div>
                <div className="v">{snap ? `${snap.topics.length} (${aclTopics}) · ${totalSubs}` : "…"}</div>
                <div className="note">{snap ? `${quarantined} quarantined` : ""}</div>
              </div>
              <div className="metric">
                <div className="k">Vault Ticks &amp; Deliveries</div>
                <div className="v">
                  {snap ? `${snap.ticks} · ${snap.goodCount}` : "…"}{" "}
                  {flash && <span className="flash">▲ just now</span>}
                </div>
                {sparkPoints && (
                  <svg width="120" height="18" viewBox="0 0 120 18" style={{ marginTop: 4 }}>
                    <polyline points={sparkPoints} fill="none" stroke="#3fb950" strokeWidth="2" />
                  </svg>
                )}
              </div>
              <div className="metric">
                <div className="k">Dead-Letter Queue</div>
                <div className="v">{snap ? snap.dlqLen : "…"}</div>
              </div>
            </div>

            <section className="panel" style={{ marginBottom: 12 }}>
              <h2>Quick Actions</h2>
              <div className="row">
                <button type="button" className={tourStep === 0 ? "spotlight" : undefined} onClick={() => quick("Accrue(100)", VAULT, "Accrue", ["100"], "", `${GNOWEB_VAULT}$help&func=Accrue&n=100`)}>Accrue</button>
                <button type="button" onClick={() => quick("FundJob(1)", CORE, "FundJob", ["1"], "500000ugnot", helpLink("FundJob", "&id=1"))}>FundJob</button>
                <button type="button" className={tourStep === 1 ? "spotlight" : undefined} onClick={() => quick("ExecuteJob(1)", CORE, "ExecuteJob", ["1"], "", helpLink("ExecuteJob", "&id=1"))}>ExecuteJob</button>
                <button type="button" onClick={() => quick("FundSub(1)", CORE, "FundSub", ["1"], "200000ugnot", helpLink("FundSub", "&subID=1"))}>FundSub</button>
                <button type="button" className={tourStep === 3 ? "spotlight" : undefined} onClick={() => quick("ClaimRewards()", CORE, "ClaimRewards", [], "", helpLink("ClaimRewards"))}>ClaimRewards</button>
              </div>
            </section>

            <div className="grid">
              <section className="panel">
                <h2>Jobs</h2>
                {!snap ? <p className="note">Loading…</p> : (
                  <>
                    <table>
                      <thead><tr><th>ID</th><th>Name</th><th>Balance</th><th>Reward</th><th>Execs</th><th>Fail</th><th>Status</th><th></th></tr></thead>
                      <tbody>
                        {snap.jobs.map((j) => (
                          <tr key={j.id}>
                            <td><a href={`${GNOWEB}:job/${j.id}`} target="_blank" rel="noreferrer">{j.id}</a></td>
                            <td>{j.name}</td><td>{fmt(j.balance)}</td><td>{fmt(j.rewardUgnot)}</td>
                            <td>{j.executions}</td><td>{j.failures}/{j.maxFailures}</td>
                            <td>{j.paused ? <span className="badge warn">PAUSED</span> : snap.dueIds.includes(j.id) ? <span className="badge ok">DUE</span> : <span className="badge dim">idle</span>}</td>
                            <td className="nowrap">{account
                              ? <button type="button" className={tourStep === 1 && j.id === 1 ? "spotlight" : undefined} onClick={() => void act(`ExecuteJob(${j.id})`, CORE, "ExecuteJob", [String(j.id)])}>Execute</button>
                              : <a href={helpLink("ExecuteJob", `&id=${j.id}`)} target="_blank" rel="noreferrer">Execute ↗</a>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {snap.jobs.map((j) => (
                      <div key={`bar-${j.id}`} className="mt">
                        <div className={`bar${j.balance >= j.rewardUgnot ? "" : " warnbar"}`}>
                          <div style={{ width: `${j.rewardUgnot > 0 ? Math.min(100, (j.balance / j.rewardUgnot) * 100) : 0}%` }} />
                        </div>
                        <div className="note">
                          {fmt(j.balance)} / {fmt(j.rewardUgnot)} —{" "}
                          {j.balance >= j.rewardUgnot
                            ? "enough for one more rewarded execution"
                            : "amber means not enough for one more rewarded execution (FundJob needed)"}
                        </div>
                      </div>
                    ))}
                  </>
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
                            <td>#{s.id}</td><td>{s.received}</td>
                            <td>
                              {s.failures}/{s.maxFailures}
                              <span className="segs">
                                {Array.from({ length: s.maxFailures }).map((_, i) => (
                                  <i key={i} className={i < s.failures ? "hit" : undefined} />
                                ))}
                              </span>
                            </td>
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
                          <tr key={e.id}>
                            <td><a href={`${GNOWEB}:outbox`} target="_blank" rel="noreferrer">{e.id}</a></td>
                            <td>{e.topic}</td><td className="mono">{e.payload}</td>
                            <td>{e.pending.length ? e.pending.join(", ") : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <h2 style={{ marginTop: 32 }}>Pending Deliveries</h2>
                    {snap.pending.length === 0 ? <p className="note">None pending.</p> : (
                      <table>
                        <thead><tr><th>Event</th><th>Sub</th><th>Reward</th><th>Funded</th><th></th></tr></thead>
                        <tbody>
                          {snap.pending.map((p) => (
                            <tr key={`${p.eventId}-${p.subId}`}>
                              <td><a href={`${GNOWEB}:outbox`} target="_blank" rel="noreferrer">{p.eventId}</a></td>
                              <td>{p.subId}</td><td>{fmt(p.rewardUgnot)}</td>
                              <td>{p.funded ? <span className="badge ok">funded</span> : <span className="badge warn">unfunded</span>}</td>
                              <td className="nowrap">{account
                                ? <button type="button" id={`deliver-${p.eventId}-${p.subId}`} className={tourStep === 2 && tourDelivery && p.eventId === tourDelivery.eventId && p.subId === tourDelivery.subId ? "spotlight" : undefined} disabled={!p.funded} onClick={() => deliver(p)}>Deliver</button>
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
                          <td><a href={`${GNOWEB}:dlq`} target="_blank" rel="noreferrer">{d.eventId}</a></td>
                          <td>{d.subId}</td><td>{d.topic}</td>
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
              <h2>Live Activity</h2>
              <div className="activity-grid">
                <div>
                  <div className="timeline">
                    {activity.length === 0 ? (
                      <div className="tl-item">
                        <span className="tl-dot" />
                        <span className="note">No activity observed yet in this session — executions, deliveries and fundings appear here as they happen on-chain.</span>
                      </div>
                    ) : (
                      activity.map((a, i) => (
                        <div className="tl-item" key={i}>
                          <span className={`tl-dot ${a.bad ? "bad" : "ok"}`} />
                          <time>{a.time}</time>
                          {a.text}
                          {a.note && <span className="note"> {a.note}</span>}
                        </div>
                      ))
                    )}
                  </div>
                  <p className="note" style={{ marginTop: 12 }}>
                    Updated automatically from on-chain data on every refresh. Showing the last 8 activities.
                  </p>
                </div>
                <div>
                  <svg viewBox="0 0 260 90" style={{ width: "100%", height: "auto", display: "block" }} role="img" aria-label="Activity sparkline">
                    {bars.map((b, i) => (
                      <rect
                        key={i}
                        x={i * 14}
                        y={84 - b.h}
                        width="9"
                        height={b.h}
                        rx="2"
                        fill={b.bad ? "var(--bad)" : "var(--accent)"}
                        opacity={0.55 + (i % 3) * 0.2}
                      />
                    ))}
                    <rect x="0" y="84" width="260" height="1" fill="var(--border)" />
                  </svg>
                  <div className="note spark-legend">
                    <span>
                      <span style={{ color: "var(--accent)" }}>■</span> succeeded{"  "}
                      <span style={{ color: "var(--bad)" }}>■</span> failed
                    </span>
                    <span>oldest → newest · last {bars.length} events</span>
                  </div>
                </div>
              </div>
            </section>
          </>
        )}

        {view === "cli" && (
          <section className="panel">
            <h2>CLI &amp; gnoweb Fallback <span className="note">— for operators without Adena</span></h2>
            <h2 className="mt">gnoweb forms</h2>
            <p className="note">
              <a href={`${GNOWEB_VAULT}$help&func=Accrue&n=100`} target="_blank" rel="noreferrer">Accrue</a> ·{" "}
              <a href={helpLink("FundJob", "&id=1")} target="_blank" rel="noreferrer">FundJob</a> ·{" "}
              <a href={helpLink("ExecuteJob", "&id=1")} target="_blank" rel="noreferrer">ExecuteJob</a> ·{" "}
              <a href={helpLink("FundSub", "&subID=1")} target="_blank" rel="noreferrer">FundSub</a> ·{" "}
              <a href={helpLink("ClaimRewards")} target="_blank" rel="noreferrer">ClaimRewards</a> ·{" "}
              <a href={helpLink("ResetCircuit")} target="_blank" rel="noreferrer">ResetCircuit</a>
            </p>
            <h2 className="mt">With the axon CLI (after <span className="mono">axon init</span>)</h2>
            {CLI_COMMANDS.map((c) => (
              <div key={c.label}>
                <span className="note">{c.label}</span>
                <CopyCmd cmd={c.cmd} />
              </div>
            ))}
            <p className="note mt">
              Gas note: a v1 <span className="mono">ExecuteJob</span> measures ≈ 8.63M gas on Onyx —
              keeper tooling should use <span className="mono">--gas-wanted 20000000</span>.
            </p>
          </section>
        )}

        {view === "playground" && (
          <>
            <section className="panel">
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
                <div className={`result-box ${verifyView.valid ? "ok" : "bad"}`}>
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

            <section className="panel mt">
              <h2>Playground</h2>
              <p className="note">
                Compose your own event JSON, sign it with the demo secret, and send it. The
                “Change 1 character” button shows that verification catches even the smallest tampering.
              </p>
              <textarea
                className="compose"
                value={composeBody}
                onChange={(e) => setComposeBody(e.target.value)}
                spellCheck={false}
                aria-label="Webhook event JSON"
              />
              <div className="row">
                <button type="button" onClick={() => void compose(false)}>Sign &amp; Send</button>
                <button type="button" onClick={() => void compose(true)}>Change 1 character &amp; resend</button>
                <span className="badge ok" style={{ opacity: composeView && composeView.tampered ? 0.35 : 1 }}>last: HMAC VALID ✓</span>
                <span className="badge bad" style={{ opacity: composeView && composeView.tampered ? 1 : 0.35 }}>after change: INVALID ✗</span>
              </div>
              {composeView && (
                <div className={`result-box ${composeView.valid ? "ok" : "bad"}`}>
                  <div className="row">
                    {composeView.valid ? <span className="badge ok">HMAC VALID ✓</span> : <span className="badge bad">INVALID ✗</span>}
                    <span className="note">{composeView.tampered ? "body changed after signing — signature no longer matches" : "signed and verified as composed"}</span>
                  </div>
                  <div className="mono mt">body verified: {composeView.sentBody}</div>
                </div>
              )}
            </section>
          </>
        )}

        <p className="note mt">axon v1 · Onyx testnet · Gnome Tavern Hackathon</p>
      </main>
      {tourStep !== null && (
        <>
          <div className="tour-overlay" onClick={() => setTourStep(null)} />
          <div className="coachbar" role="dialog" aria-label="Guided tour">
            {tourStep <= 3 ? (
              <>
                <div className="coach-dots" aria-hidden>
                  {[0, 1, 2, 3].map((i) => (
                    <span key={i} className={i < tourStep ? "done" : i === tourStep ? "current" : ""}>●</span>
                  ))}
                </div>
                <div className="coach-title">{TOUR_TEXT[tourStep].title}</div>
                <p className="coach-body">{TOUR_TEXT[tourStep].body}</p>
                <p className="coach-hint">No buttons here — click the real highlighted button; the highlight moves on its own when the chain confirms. Click the dark area or press Esc to exit.</p>
              </>
            ) : (
              <>
                <div className="coach-title">Tour complete 🎉</div>
                <p className="coach-body">You just ran a full axon cycle: accrue → keeper execution → paid delivery → reward claim — all on-chain on Onyx.</p>
              </>
            )}
            <button type="button" className="coach-close" aria-label="Exit tour" onClick={() => setTourStep(null)}>×</button>
          </div>
        </>
      )}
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
