"use server";

import { revalidatePath } from "next/cache";
import { adminContext } from "@/lib/admin";
import { researcherContext } from "@/lib/requests";
import { SUBMITTED_STATES } from "@/lib/broker";

type ReactionResult =
  { ok: true; value: boolean | null } | { ok: false; error: string };

export async function reactToRequest(
  id: string,
  role: "researcher" | "admin",
  value: boolean | null,
  expectedUpdatedAt: string | null,
): Promise<ReactionResult> {
  if (
    typeof id !== "string" ||
    !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(id) ||
    (role !== "researcher" && role !== "admin") ||
    (value !== null && typeof value !== "boolean") ||
    (expectedUpdatedAt !== null &&
      (typeof expectedUpdatedAt !== "string" ||
        !Number.isFinite(Date.parse(expectedUpdatedAt))))
  )
    return { ok: false, error: "Invalid feedback." };
  // The role selects which authorization to enforce, never which authorization to trust.
  const context =
    role === "admin" ? await adminContext() : await researcherContext();
  if (!context)
    return {
      ok: false,
      error: "Sign in with an authorized account to leave feedback.",
    };
  const { supabase, user } = context;
  let query = supabase
    .from("requests")
    .update(
      role === "admin"
        ? { admin_reaction: value }
        : { researcher_reaction: value },
    )
    .eq("request_id", id);
  query =
    role === "admin"
      ? query.in("request_state", [...SUBMITTED_STATES])
      : query.eq("user_id", user.id);
  // Feedback must target the displayed response. It does not bump updated_at, so
  // rating a response cannot invalidate an in-progress draft save or admin decision.
  query =
    expectedUpdatedAt === null
      ? query.is("updated_at", null)
      : query.eq("updated_at", expectedUpdatedAt);
  const { data, error } = await query.select("request_id").maybeSingle();
  if (error)
    return {
      ok: false,
      error: "Feedback could not be saved. Please try again.",
    };
  if (!data)
    return {
      ok: false,
      error:
        "This request changed or is unavailable. Refresh before rating it.",
    };
  revalidatePath("/");
  revalidatePath(`/requests/${id}`);
  revalidatePath(`/requests/${id}/review`);
  revalidatePath("/admin");
  revalidatePath("/admin/analytics");
  revalidatePath(`/admin/requests/${id}`);
  return { ok: true, value };
}
