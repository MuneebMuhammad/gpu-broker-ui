import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { researcherContext, turnReceipt } from "@/lib/requests";
import {
  isDraftVersion,
  isTurnMetrics,
  isUuid,
  parseAgentResult,
} from "@/lib/broker";

export const maxDuration = 120;

export async function POST(request: Request) {
  const context = await researcherContext();
  if (!context)
    return NextResponse.json(
      { error: "Your session expired. Sign in again." },
      { status: 401 },
    );
  if (!request.headers.get("content-type")?.includes("application/json"))
    return NextResponse.json(
      { error: "Send a JSON message." },
      { status: 400 },
    );
  let body;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > 65536)
      return NextResponse.json(
        { error: "Message is too large." },
        { status: 413 },
      );
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Invalid message." }, { status: 400 });
  }
  if (
    !body ||
    typeof body !== "object" ||
    Object.keys(body).some(
      (k) => !["message", "id", "expectedUpdatedAt"].includes(k),
    ) ||
    !isUuid(body.id) ||
    !isDraftVersion(body.expectedUpdatedAt) ||
    typeof body.message !== "string" ||
    !body.message.trim() ||
    body.message.length > 8000
  )
    return NextResponse.json(
      { error: "Send a valid draft and a message of up to 8,000 characters." },
      { status: 400 },
    );
  const base = process.env.NEXT_PUBLIC_FLASK_URL?.replace(/\/$/, "");
  if (!base)
    return NextResponse.json(
      { error: "The recommendation service has not been configured." },
      { status: 503 },
    );
  // Use the saved state for this owner and revision when starting metered work.
  const { data: draft, error: loadError } = await context.supabase
    .from("requests")
    .select("request_state, updated_at, agent_result")
    .eq("request_id", body.id)
    .eq("user_id", context.user.id)
    .maybeSingle();
  if (loadError)
    return NextResponse.json(
      { error: "Could not load your draft. Please retry." },
      { status: 503 },
    );
  if (
    (draft && draft.request_state !== 1) ||
    (draft?.updated_at ?? null) !== body.expectedUpdatedAt
  )
    return NextResponse.json(
      { error: "This draft changed. Reload to get the latest version." },
      { status: 409 },
    );
  const message = body.message.trim();
  try {
    const upstream = await fetch(`${base}/api/gpu/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message,
        state: parseAgentResult(draft?.agent_result)?.state ?? null,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(100_000),
    });
    if (!upstream.ok)
      return NextResponse.json(
        {
          error:
            upstream.status === 504
              ? "The agent took too long to respond. Please retry."
              : "The recommendation service could not complete this message. Please retry.",
        },
        { status: upstream.status === 504 ? 504 : 502 },
      );
    const raw = await upstream.json();
    const { turn_metrics: metrics, ...recommendation } = raw ?? {};
    const result = parseAgentResult(recommendation);
    if (!result || !isTurnMetrics(metrics))
      return NextResponse.json(
        { error: "The agent returned an incomplete response. Please retry." },
        { status: 502 },
      );
    const turn = {
      id: body.id,
      expectedUpdatedAt: body.expectedUpdatedAt,
      turnId: randomUUID(),
      createdAt: new Date().toISOString(),
      message,
      result,
      metrics,
    };
    return NextResponse.json(
      { turn, receipt: turnReceipt(context.user.id, turn) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const timedOut =
      error instanceof Error &&
      ["TimeoutError", "AbortError"].includes(error.name);
    return NextResponse.json(
      {
        error: timedOut
          ? "The agent took too long to respond. Please retry."
          : "Could not reach the recommendation service. Please retry.",
      },
      { status: timedOut ? 504 : 502 },
    );
  }
}
