"use server";

import { revalidatePath } from "next/cache";
import { researcherContext, verifyReceipt } from "@/lib/requests";
import {
  SUBMITTED_STATES,
  isAgentTurn,
  parseAgentResult,
  sameSnapshot,
  turnMessages,
  type SignedTurn,
  type RequestRow,
} from "@/lib/broker";
import type { Json } from "@/lib/supabase/generatedTypes";

type ActionResult =
  | { ok: true; row: RequestRow }
  | { ok: false; error: string; conflict?: boolean };

export async function saveDraft(input: SignedTurn): Promise<ActionResult> {
  const context = await researcherContext();
  if (!context)
    return {
      ok: false,
      error: "Your session expired. Sign in again to save this draft.",
    };
  const { supabase, user } = context;
  if (
    !input ||
    !isAgentTurn(input.turn) ||
    !verifyReceipt(user.id, input.turn, input.receipt)
  )
    return {
      ok: false,
      error:
        "The agent turn could not be verified. Please resend your message.",
    };

  const turn = input.turn;
  const messages = turnMessages(turn);
  const loadDraft = () =>
    supabase
      .from("requests")
      .select("*")
      .eq("request_id", turn.id)
      .eq("user_id", user.id)
      .maybeSingle();
  const alreadySaved = (row: RequestRow | null) =>
    row &&
    row.request_state === 1 &&
    Array.isArray(row.chat_history) &&
    sameSnapshot(row.chat_history.slice(-2), messages) &&
    sameSnapshot(row.agent_result, turn.result);
  const conflict = {
    ok: false,
    conflict: true,
    error: "This draft changed. Reload to get the latest version.",
  } as const;
  const saveFailure = {
    ok: false,
    error:
      "Your draft could not be saved. Retry saving without resending your message.",
  } as const;
  const { data: current, error: loadError } = await loadDraft();
  if (loadError) return saveFailure;
  if (current && alreadySaved(current)) return { ok: true, row: current };
  if (
    (current && current.request_state !== 1) ||
    (current?.updated_at ?? null) !== turn.expectedUpdatedAt
  )
    return conflict;
  if (current?.chat_history != null && !Array.isArray(current.chat_history))
    return { ok: false, error: "The saved conversation could not be read." };

  const payload = {
    chat_history: [...(current?.chat_history ?? []), ...messages] as Json,
    agent_result: turn.result as unknown as Json,
    updated_at: new Date(
      Math.max(
        Date.now(),
        current?.updated_at ? Date.parse(current.updated_at) + 1 : 0,
      ),
    ).toISOString(),
  };
  // The database derives all metrics from this same history within the write.
  let write;
  if (!current) {
    write = supabase.from("requests").insert({
      ...payload,
      request_id: turn.id,
      user_id: user.id,
      request_state: 1,
      researcher_reaction: null,
      admin_reaction: null,
    });
  } else {
    const resetFeedback = !sameSnapshot(current.agent_result, turn.result)
      ? { researcher_reaction: null, admin_reaction: null }
      : {};
    const update = supabase
      .from("requests")
      .update({ ...payload, ...resetFeedback })
      .eq("request_id", turn.id)
      .eq("user_id", user.id)
      .eq("request_state", 1);
    write =
      current.updated_at === null
        ? update.is("updated_at", null)
        : update.eq("updated_at", current.updated_at);
  }
  const { data, error } = await write.select().maybeSingle();
  if (error && error.code !== "23505") return saveFailure;
  if (!data) {
    // Two simultaneous attempts may have committed the exact same signed turn.
    const { data: latest, error: retryError } = await loadDraft();
    if (retryError) return saveFailure;
    return latest && alreadySaved(latest)
      ? { ok: true, row: latest }
      : conflict;
  }
  revalidatePath("/");
  revalidatePath("/admin/analytics");
  return { ok: true, row: data };
}

export async function confirmRequest(
  id: string,
  expectedUpdatedAt: string | null,
): Promise<ActionResult> {
  const context = await researcherContext();
  if (!context)
    return { ok: false, error: "Your session expired. Sign in again." };
  const { supabase, user } = context;
  const { data: row, error } = await supabase
    .from("requests")
    .select("*")
    .eq("request_id", id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (error || !row)
    return { ok: false, error: "Request not found or inaccessible." };
  if (row.request_state !== 1)
    return row.request_state !== null &&
      SUBMITTED_STATES.some((state) => state === row.request_state)
      ? { ok: true, row }
      : { ok: false, error: "This request cannot be submitted." };
  const result = parseAgentResult(row.agent_result);
  if (
    result?.status !== "ready" ||
    !result.gpu_configuration ||
    result.missing_fields.length
  )
    return {
      ok: false,
      error:
        "Finish the conversation and get a recommendation before submitting.",
    };
  if (row.updated_at !== expectedUpdatedAt)
    return {
      ok: false,
      conflict: true,
      error:
        "Your recommendation changed. Reload and review the latest version.",
    };
  let query = supabase
    .from("requests")
    .update({ request_state: 2, updated_at: new Date().toISOString() })
    .eq("request_id", id)
    .eq("user_id", user.id)
    .eq("request_state", 1);
  query =
    row.updated_at === null
      ? query.is("updated_at", null)
      : query.eq("updated_at", row.updated_at);
  const { data, error: updateError } = await query.select().maybeSingle();
  if (updateError || !data)
    return {
      ok: false,
      conflict: true,
      error:
        "Submission could not be completed. Refresh to check its status before trying again.",
    };
  revalidatePath("/");
  revalidatePath(`/requests/${id}`);
  revalidatePath("/admin");
  revalidatePath("/admin/analytics");
  return { ok: true, row: data };
}
