import { NextResponse } from "next/server";
import { CORE, VAULT, SUB, DEFAULT_RPC_URL } from "@/lib/config";
import { parseQevalData } from "@/lib/qeval";

// Server-side proxy for Gno vm/qeval reads against the Onyx RPC.
//
// This is deliberately NOT an open proxy: the request body is a single
// qeval expression, and it is accepted only if it targets one of the
// three axon v1 realms and calls one of their read-only getters with a
// single optional non-negative integer argument. Everything else is
// rejected with 400 before anything is forwarded.

export const dynamic = "force-dynamic";

const ALLOWED: Record<string, ReadonlySet<string>> = {
  [CORE]: new Set([
    "JobsJSON", "DueJobsJSON", "TopicsJSON", "EventsSinceJSON",
    "PendingDeliveriesJSON", "DLQJSON", "DLQLen", "LastEventID", "SubBalance",
  ]),
  [VAULT]: new Set(["Ticks", "AccruedNow", "LastPayload"]),
  [SUB]: new Set(["GoodCount", "BadCalls", "GoodLast"]),
};

const EXPR_RE = /^((?:gno\.land\/r\/)[A-Za-z0-9_/]+)\.([A-Za-z]+)\((\d*)\)$/;

function validateExpr(expr: unknown): string | null {
  if (typeof expr !== "string" || expr.length > 300) return null;
  const m = EXPR_RE.exec(expr.trim());
  if (!m) return null;
  const [, pkg, fn] = m;
  const fns = ALLOWED[pkg];
  if (!fns || !fns.has(fn)) return null;
  return expr.trim();
}

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON body" }, { status: 400 });
  }

  // Fixed, parameter-less chain status read (latest block height) for
  // the header. Not a general RPC passthrough: the method is hard-coded
  // here and the caller supplies nothing but { status: true }.
  if ((body as { status?: unknown })?.status === true) {
    const rpcUrl = process.env.AXON_RPC_URL || DEFAULT_RPC_URL;
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "status", params: {} }),
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return NextResponse.json({ ok: false, error: `upstream RPC HTTP ${res.status}` }, { status: 502 });
      }
      const json = (await res.json()) as {
        result?: { sync_info?: { latest_block_height?: string | number } };
      };
      const height = Number(json.result?.sync_info?.latest_block_height ?? 0);
      if (!height) {
        return NextResponse.json({ ok: false, error: "no block height in status response" }, { status: 502 });
      }
      return NextResponse.json({ ok: true, height });
    } catch (e) {
      return NextResponse.json(
        { ok: false, error: e instanceof Error ? e.message : "upstream fetch failed" },
        { status: 502 },
      );
    }
  }

  const expr = validateExpr((body as { expr?: unknown })?.expr);
  if (!expr) {
    return NextResponse.json(
      { ok: false, error: "expression not in the axon v1 read whitelist" },
      { status: 400 },
    );
  }

  const rpcUrl = process.env.AXON_RPC_URL || DEFAULT_RPC_URL;
  const rpcReq = {
    jsonrpc: "2.0",
    id: 1,
    method: "abci_query",
    params: {
      path: "vm/qeval",
      data: Buffer.from(expr, "utf8").toString("base64"),
    },
  };
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(rpcReq),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return NextResponse.json(
        { ok: false, error: `upstream RPC HTTP ${res.status}` },
        { status: 502 },
      );
    }
    const json = (await res.json()) as {
      result?: { response?: { ResponseBase?: { Data?: string }; log?: string } };
      error?: unknown;
    };
    const data = json.result?.response?.ResponseBase?.Data;
    if (!data) {
      const log = json.result?.response?.log ?? "no data in RPC response";
      return NextResponse.json({ ok: false, error: String(log) }, { status: 502 });
    }
    return NextResponse.json({ ok: true, value: parseQevalData(data) });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "upstream fetch failed" },
      { status: 502 },
    );
  }
}
