import { CORE, VAULT, SUB } from "./config";

// Types mirror the JSON emitted by the axon v1 core realm getters
// (same shapes as the Go CLI's model.go).

export interface Job {
  id: number;
  name: string;
  owner: string;
  target: string;
  intervalBlocks: number;
  rewardUgnot: number;
  balance: number;
  paused: boolean;
  failures: number;
  maxFailures: number;
  executions: number;
  lastRunHeight: number;
  nextRunHeight: number;
}

export interface Sub {
  id: number;
  handler: string;
  owner: string;
  failures: number;
  maxFailures: number;
  quarantined: boolean;
  received: number;
  deliveryRewardUgnot: number;
  balance: number;
}

export interface Topic {
  name: string;
  creator: string;
  owner: string;
  openPublish: boolean;
  events: number;
  subscribers: Sub[];
}

export interface ChainEvent {
  id: number;
  topic: string;
  source: string;
  payload: string;
  height: number;
  pending: number[];
}

export interface PendingDelivery {
  eventId: number;
  subId: number;
  topic: string;
  rewardUgnot: number;
  subBalance: number;
  funded: boolean;
}

export interface DLQEntry {
  eventId: number;
  subId: number;
  topic: string;
  source: string;
  payload: string;
  height: number;
}

export interface ChainSnapshot {
  jobs: Job[];
  dueIds: number[];
  topics: Topic[];
  events: ChainEvent[];
  pending: PendingDelivery[];
  dlq: DLQEntry[];
  dlqLen: number;
  ticks: number;
  accrued: number;
  goodCount: number;
  lastEventId: number;
}

async function qeval(expr: string): Promise<unknown> {
  const res = await fetch("/api/rpc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ expr }),
    cache: "no-store",
  });
  const json = (await res.json()) as { ok: boolean; value?: unknown; error?: string };
  if (!json.ok) throw new Error(json.error ?? `qeval failed: ${expr}`);
  return json.value;
}

async function qevalJSON<T>(expr: string): Promise<T> {
  const v = await qeval(expr);
  return JSON.parse(v as string) as T;
}

export async function fetchBlockHeight(): Promise<number> {
  const res = await fetch("/api/rpc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: true }),
    cache: "no-store",
  });
  const json = (await res.json()) as { ok: boolean; height?: number };
  if (!json.ok || !json.height) throw new Error("status read failed");
  return json.height;
}

export async function fetchSnapshot(): Promise<ChainSnapshot> {
  const [jobs, due, topics, pending, dlq, dlqLen, ticks, accrued, goodCount, lastEventId] =
    await Promise.all([
      qevalJSON<Job[]>(`${CORE}.JobsJSON()`),
      qevalJSON<Job[]>(`${CORE}.DueJobsJSON()`),
      qevalJSON<Topic[]>(`${CORE}.TopicsJSON()`),
      qevalJSON<PendingDelivery[]>(`${CORE}.PendingDeliveriesJSON()`),
      qevalJSON<DLQEntry[]>(`${CORE}.DLQJSON()`),
      qeval(`${CORE}.DLQLen()`) as Promise<number>,
      qeval(`${VAULT}.Ticks()`) as Promise<number>,
      qeval(`${VAULT}.AccruedNow()`) as Promise<number>,
      qeval(`${SUB}.GoodCount()`) as Promise<number>,
      qeval(`${CORE}.LastEventID()`) as Promise<number>,
    ]);
  // Only pull the recent event window for the outbox panel.
  const after = Math.max(0, lastEventId - 20);
  const events = await qevalJSON<ChainEvent[]>(`${CORE}.EventsSinceJSON(${after})`);
  return {
    jobs,
    dueIds: due.map((j) => j.id),
    topics,
    events,
    pending,
    dlq,
    dlqLen,
    ticks,
    accrued,
    goodCount,
    lastEventId,
  };
}
