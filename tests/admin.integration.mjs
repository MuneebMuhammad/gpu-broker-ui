// Opt-in HTTP tests: run against a local production server after npm run build.
// Only disposable Auth accounts and their own request rows are created/deleted.
import assert from "node:assert/strict";
import { randomUUID, createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { FIELD_LABELS, parseAgentResult } from "../lib/broker.ts";

try {
  process.loadEnvFile(".env.local");
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
const base = process.env.GPU_UI_TEST_URL || "http://127.0.0.1:3100";
assert.ok(
  ["127.0.0.1", "localhost"].includes(new URL(base).hostname),
  "Use a local test server.",
);
assert.ok(
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  "A server-only service key is required for disposable fixtures.",
);
const db = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);
const accounts = [],
  ids = [];
let checks = 0;
function pass(name) {
  checks++;
  console.log(`PASS ${name}`);
}
function checked(response) {
  if (response.error) throw response.error;
  return response.data;
}
async function account(role) {
  const email = `gpu-admin-qa-${role}-${randomUUID()}@example.com`;
  const password = randomUUID() + "Aa1!";
  const user = checked(
    await db.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { is_admin: true },
    }),
  ).user;
  accounts.push(user.id);
  const cookies = new Map();
  const client = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll: () => [...cookies].map(([name, value]) => ({ name, value })),
        setAll: (items) => items.forEach((c) => cookies.set(c.name, c.value)),
      },
    },
  );
  checked(await client.auth.signInWithPassword({ email, password }));
  return {
    user,
    client,
    cookie: () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
  };
}
async function page(path, who) {
  const response = await fetch(base + path, {
    headers: who ? { Cookie: who.cookie() } : {},
    redirect: "manual",
  });
  return { response, text: await response.text() };
}
function unavailable(page) {
  // With streamed Suspense, Next.js sends the 404 fallback inside a 200 response.
  assert.ok(
    page.response.status === 404 ||
      page.text.includes("NEXT_HTTP_ERROR_FALLBACK;404"),
    "Expected an inaccessible request fallback",
  );
}
let manifest;
async function action(name, args, who) {
  manifest ||= JSON.parse(
    await readFile(
      new URL(
        "../.next/server/server-reference-manifest.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const entry = Object.entries(manifest.node).find(
    ([, value]) => value.exportedName === name,
  );
  assert.ok(entry, `Missing server action: ${name}`);
  const path =
    name === "reactToRequest"
      ? args[1] === "admin"
        ? `/admin/requests/${args[0]}`
        : `/requests/${args[0]}`
      : name === "decideRequest"
        ? `/admin/requests/${args[0]}`
        : name === "confirmRequest"
          ? `/requests/${args[0]}/review`
          : "/requests/new";
  const response = await fetch(base + path, {
    method: "POST",
    headers: {
      ...(who ? { Cookie: who.cookie() } : {}),
      Origin: base,
      "Content-Type": "text/plain;charset=UTF-8",
      "Next-Action": entry[0],
    },
    body: JSON.stringify(args),
    redirect: "manual",
  });
  const text = await response.text();
  for (const line of text.split("\n")) {
    const match = line.match(/^\w+:(\{.*\})$/);
    if (match) {
      try {
        const value = JSON.parse(match[1]);
        if (typeof value.ok === "boolean") return value;
      } catch {}
    }
  }
  // The authentication proxy may reject anonymous action requests before dispatch.
  if (!who && (response.status === 307 || response.status === 401))
    return { ok: false };
  throw new Error(
    `Unexpected action response ${response.status}: ${text.slice(0, 150)}`,
  );
}
const fields = Object.fromEntries(
  Object.keys(FIELD_LABELS).map((k) => [k, null]),
);
Object.assign(fields, {
  model_name: "Admin QA CedarLM",
  parameter_count: 600000000,
  dataset_size_gb: 2,
  sequence_length: 2048,
  batch_size: 1,
  training_method: "LoRA",
  precision: "BF16",
  number_of_layers: 12,
  hidden_size: 1024,
  epochs: 0.5,
  workload_type: "training",
  lora_rank: 16,
});
const result = {
  status: "ready",
  message:
    "QA explanation: this configuration fits the recorded training workload.",
  state: {
    values: Object.fromEntries(
      Object.entries(fields).filter(([, value]) => value !== null),
    ),
    pending_fields: [],
    unresolved_fields: [],
  },
  fields,
  field_sources: Object.fromEntries(
    Object.keys(fields).map((k) => [
      k,
      k === "number_of_layers" ? "estimated" : "user",
    ]),
  ),
  missing_fields: [],
  estimated_fields: ["number_of_layers"],
  assumptions: [
    "QA heuristic: architecture is estimated.",
    "QA prices are illustrative.",
  ],
  gpu_configuration: {
    instance: "qa.instance",
    gpu: "QA-GPU",
    gpu_count: 1,
    required_memory_gb_per_gpu: 10,
    usable_memory_gb_per_gpu: 24,
  },
  estimated_time_hours: 1.25,
};
assert.ok(
  parseAgentResult(result),
  "The saved-agent fixture must match the Flask response contract.",
);
async function seed(owner, state = 2, updated = "2026-10-01T00:00:00.000Z") {
  const id = randomUUID();
  ids.push(id);
  return checked(
    await db
      .from("requests")
      .insert({
        request_id: id,
        user_id: owner.user.id,
        request_state: state,
        researcher_reaction: null,
        admin_reaction: null,
        updated_at: updated,
        agent_result: result,
        chat_history: [
          {
            id: randomUUID(),
            role: "user",
            content: "QA researcher: fine-tune this model.",
            createdAt: new Date().toISOString(),
          },
          {
            id: randomUUID(),
            role: "assistant",
            content: result.message,
            createdAt: new Date().toISOString(),
          },
        ],
      })
      .select()
      .single(),
  );
}
async function row(id) {
  return checked(
    await db.from("requests").select("*").eq("request_id", id).single(),
  );
}
try {
  const statuses = checked(
    await db.from("request_statuses").select("id,name").in("id", [5, 6]),
  );
  assert.equal(statuses.find((s) => s.id === 5)?.name, "approved");
  assert.equal(statuses.find((s) => s.id === 6)?.name, "rejected");
  pass("Configured approved/rejected status mapping");
  const researcher = await account("researcher"),
    admin = await account("admin"),
    other = await account("other");
  checked(
    await db.from("users").insert({
      user_id: admin.user.id,
      email: admin.user.email,
      is_admin: true,
    }),
  );
  assert.equal(
    checked(
      await db
        .from("users")
        .select("user_id")
        .eq("user_id", researcher.user.id),
    ).length,
    0,
  );
  pass("Researcher requires no public.users row");
  const selfPromotion = await researcher.client
    .from("users")
    .insert({ user_id: researcher.user.id, is_admin: true });
  if (!selfPromotion.error)
    checked(await db.from("users").delete().eq("user_id", researcher.user.id));
  assert.ok(
    selfPromotion.error,
    "Database policies must block browser-created admin rows.",
  );
  pass("Existing database policies reject self-created admin profiles");
  const submitted = await seed(researcher),
    draft = await seed(researcher, 1),
    reviewed = await seed(researcher, 3),
    provisioning = await seed(researcher, 4),
    stale = await seed(researcher),
    race = await seed(researcher),
    nullVersion = await seed(researcher, 2, null),
    privateRow = await seed(other);
  const anonymous = await page("/admin");
  assert.equal(anonymous.response.status, 307);
  const denied = await page("/admin", researcher);
  unavailable(denied);
  assert.ok(!denied.text.includes(submitted.request_id));
  const deniedDetails = await page(
    `/admin/requests/${submitted.request_id}`,
    researcher,
  );
  unavailable(deniedDetails);
  assert.ok(!deniedDetails.text.includes("QA researcher:"));
  pass("Anonymous and profile-less researcher cannot read admin data");
  const home = await page("/", researcher);
  assert.equal(home.response.status, 200);
  assert.ok(home.text.includes("Good ideas need"));
  const editor = await page("/requests/new", researcher);
  assert.equal(editor.response.status, 200);
  assert.ok(editor.text.includes("What are you working on?"));
  pass("Profile-less researcher retains workspace and chat editor access");
  const landing = await page("/auth/continue", admin);
  assert.equal(landing.response.headers.get("location"), "/admin");
  const researcherLanding = await page("/auth/continue", researcher);
  assert.equal(researcherLanding.response.headers.get("location"), "/");
  pass("Server login landing resolves current role");
  const adminHome = await page("/admin", admin);
  assert.equal(adminHome.response.status, 200);
  assert.ok(adminHome.text.includes(submitted.request_id));
  assert.ok(adminHome.text.includes(reviewed.request_id));
  assert.ok(!adminHome.text.includes(draft.request_id));
  assert.ok(!adminHome.text.includes(provisioning.request_id));
  assert.ok(adminHome.text.includes(researcher.user.id));
  const all = await page("/admin?status=all", admin);
  assert.ok(all.text.includes(provisioning.request_id));
  assert.ok(!all.text.includes(draft.request_id));
  const draftDetail = await page(`/admin/requests/${draft.request_id}`, admin);
  unavailable(draftDetail);
  pass("Pending and all filters include submitted requests and exclude drafts");
  assert.equal((await page("/admin/analytics")).response.status, 307);
  const deniedAnalytics = await page("/admin/analytics", researcher);
  unavailable(deniedAnalytics);
  assert.ok(!deniedAnalytics.text.includes("Usage by request"));
  assert.ok(!home.text.includes('href="/admin/analytics"'));
  assert.ok(adminHome.text.includes('href="/admin/analytics"'));
  const analyticsDraft = await seed(researcher, 1, "2199-01-01T00:00:00Z");
  const uniqueInstance = `qa-${analyticsDraft.request_id}`;
  checked(
    await db
      .from("requests")
      .update({
        agent_result: {
          ...result,
          gpu_configuration: {
            ...result.gpu_configuration,
            instance: uniqueInstance,
          },
        },
        researcher_reaction: false,
      })
      .eq("request_id", analyticsDraft.request_id),
  );
  const analytics = await page("/admin/analytics", admin);
  assert.equal(analytics.response.status, 200);
  for (const label of [
    "Usage by request",
    "Avg. agent response time",
    "Input tokens",
    "Output tokens",
    "Agent cost",
    "Researcher feedback",
    "Admin feedback",
    "Recommended configurations",
    "Unavailable",
    uniqueInstance,
    `title="${analyticsDraft.request_id}"`,
  ])
    assert.ok(
      analytics.text.includes(label),
      `Missing analytics value: ${label}`,
    );
  assert.ok(
    !analytics.text.includes(
      `href="/admin/requests/${analyticsDraft.request_id}"`,
    ),
  );
  assert.ok(!analytics.text.includes("QA researcher: fine-tune this model."));
  assert.ok(!analytics.text.includes(result.message));
  assert.ok(!analytics.text.includes(researcher.user.email));
  pass(
    "Admin analytics shows all-request telemetry while keeping draft content private",
  );
  const detail = await page(`/admin/requests/${submitted.request_id}`, admin);
  assert.equal(detail.response.status, 200);
  for (const text of [
    "QA researcher: fine-tune this model.",
    result.message,
    "QA-GPU",
    "qa.instance",
    "QA heuristic: architecture is estimated.",
    "Researcher provided",
    "0.5",
    researcher.user.id,
    "Approve request",
    "Reject request",
  ])
    assert.ok(detail.text.includes(text), `Missing detail: ${text}`);
  const adminOwn = await page("/", admin);
  assert.ok(adminOwn.text.includes("Admin review"));
  assert.ok(!adminOwn.text.includes(submitted.request_id));
  pass(
    "Admin sees full saved details and can access an isolated researcher workspace",
  );
  const unauthorized = await action(
    "decideRequest",
    [submitted.request_id, submitted.updated_at, "approve"],
    researcher,
  );
  assert.equal(unauthorized.ok, false);
  assert.equal((await row(submitted.request_id)).request_state, 2);
  const anonymousAction = await action("decideRequest", [
    submitted.request_id,
    submitted.updated_at,
    "approve",
  ]);
  assert.equal(anonymousAction.ok, false);
  pass("Direct decision actions reject non-admin and anonymous users");
  checked(
    await db.from("users").insert({ user_id: other.user.id, is_admin: false }),
  );
  assert.equal(
    (
      await action(
        "decideRequest",
        [submitted.request_id, submitted.updated_at, "approve"],
        other,
      )
    ).ok,
    false,
  );
  unavailable(await page("/admin", other));
  pass("Explicit false admin flag grants no access");
  await other.client
    .from("users")
    .update({ is_admin: true })
    .eq("user_id", other.user.id);
  const changedRole = checked(
    await db
      .from("users")
      .select("is_admin")
      .eq("user_id", other.user.id)
      .single(),
  ).is_admin;
  if (changedRole)
    checked(
      await db
        .from("users")
        .update({ is_admin: false })
        .eq("user_id", other.user.id),
    );
  assert.equal(
    changedRole,
    false,
    "Database policies must block browser promotion of existing profiles.",
  );
  pass(
    "Existing database policies reject self-promotion of a non-admin profile",
  );
  for (const args of [
    ["bad-id", null, "approve"],
    [submitted.request_id, undefined, "approve"],
    [submitted.request_id, submitted.updated_at, "provision"],
    [submitted.request_id, {}, "approve"],
  ])
    assert.equal((await action("decideRequest", args, admin)).ok, false);
  assert.equal(
    (
      await action(
        "decideRequest",
        [draft.request_id, draft.updated_at, "approve"],
        admin,
      )
    ).ok,
    false,
  );
  assert.equal(
    (
      await action(
        "decideRequest",
        [
          randomUUID(),
          null,
          "reject",
          "Capacity is unavailable for this workload.",
        ],
        admin,
      )
    ).ok,
    false,
  );
  assert.equal(
    (
      await action(
        "decideRequest",
        [
          provisioning.request_id,
          provisioning.updated_at,
          "reject",
          "Capacity is unavailable for this workload.",
        ],
        admin,
      )
    ).ok,
    false,
  );
  pass(
    "Invalid inputs, missing requests, drafts, and provisioning cannot be decided",
  );
  checked(
    await db
      .from("requests")
      .update({ updated_at: new Date().toISOString() })
      .eq("request_id", stale.request_id),
  );
  assert.equal(
    (
      await action(
        "decideRequest",
        [stale.request_id, stale.updated_at, "approve"],
        admin,
      )
    ).conflict,
    true,
  );
  assert.equal((await row(stale.request_id)).request_state, 2);
  pass("Stale timestamps cannot overwrite a changed review");
  const approved = await action(
    "decideRequest",
    [submitted.request_id, submitted.updated_at, "approve"],
    admin,
  );
  assert.deepEqual(approved, { ok: true, status: 5 });
  const afterApproved = await row(submitted.request_id);
  assert.deepEqual(afterApproved.chat_history, submitted.chat_history);
  assert.deepEqual(afterApproved.agent_result, submitted.agent_result);
  assert.equal(afterApproved.user_id, researcher.user.id);
  assert.equal(
    (
      await action(
        "decideRequest",
        [submitted.request_id, submitted.updated_at, "approve"],
        admin,
      )
    ).ok,
    true,
  );
  assert.equal(
    (await row(submitted.request_id)).updated_at,
    afterApproved.updated_at,
  );
  assert.equal(
    (
      await action(
        "decideRequest",
        [
          submitted.request_id,
          afterApproved.updated_at,
          "reject",
          "Capacity is unavailable for this workload.",
        ],
        admin,
      )
    ).conflict,
    true,
  );
  pass(
    "Approval preserves workload/history, retries idempotently, and cannot be reversed",
  );
  for (const badReason of [
    undefined,
    null,
    "",
    "   ",
    123,
    {},
    "x".repeat(2001),
  ]) {
    const invalidRejection = await action(
      "decideRequest",
      [reviewed.request_id, reviewed.updated_at, "reject", badReason],
      admin,
    );
    assert.equal(invalidRejection.ok, false);
    assert.equal((await row(reviewed.request_id)).request_state, 3);
    assert.equal((await row(reviewed.request_id)).reject_reason, null);
  }
  pass(
    "Rejection requires nonempty bounded text and invalid reasons leave status unchanged",
  );
  const unauthorizedReason = await action(
    "decideRequest",
    [reviewed.request_id, reviewed.updated_at, "reject", "Forged reason"],
    researcher,
  );
  assert.equal(unauthorizedReason.ok, false);
  const staleReason = await action(
    "decideRequest",
    [reviewed.request_id, "2000-01-01T00:00:00Z", "reject", "Stale reason"],
    admin,
  );
  assert.equal(staleReason.conflict, true);
  assert.equal((await row(reviewed.request_id)).reject_reason, null);
  pass("Non-admin and stale decisions cannot write a rejection reason");
  const rejected = await action(
    "decideRequest",
    [
      reviewed.request_id,
      reviewed.updated_at,
      "reject",
      "Capacity is unavailable for this workload.",
    ],
    admin,
  );
  assert.deepEqual(rejected, { ok: true, status: 6 });
  assert.equal(
    (await row(reviewed.request_id)).reject_reason,
    "Capacity is unavailable for this workload.",
  );
  const originalRejectionTime = (await row(reviewed.request_id)).updated_at;
  const differentReason = await action(
    "decideRequest",
    [
      reviewed.request_id,
      originalRejectionTime,
      "reject",
      "A different explanation.",
    ],
    admin,
  );
  assert.equal(differentReason.conflict, true);
  assert.equal(
    (await row(reviewed.request_id)).reject_reason,
    "Capacity is unavailable for this workload.",
  );
  assert.equal(
    (await row(reviewed.request_id)).updated_at,
    originalRejectionTime,
  );
  pass(
    "Rejection saves its reason atomically and subsequent decisions cannot replace it",
  );
  assert.equal(
    (
      await action(
        "decideRequest",
        [
          reviewed.request_id,
          reviewed.updated_at,
          "reject",
          "Capacity is unavailable for this workload.",
        ],
        admin,
      )
    ).ok,
    true,
  );
  assert.equal(
    (
      await action(
        "decideRequest",
        [
          reviewed.request_id,
          (await row(reviewed.request_id)).updated_at,
          "approve",
        ],
        admin,
      )
    ).conflict,
    true,
  );
  pass("Reviewed state can be rejected, with identical retry and no reversal");
  assert.equal(
    (
      await action(
        "decideRequest",
        [nullVersion.request_id, null, "approve"],
        admin,
      )
    ).ok,
    true,
  );
  pass("Legacy null timestamps support conditional decisions");
  const racing = await Promise.all([
    action(
      "decideRequest",
      [race.request_id, race.updated_at, "approve"],
      admin,
    ),
    action(
      "decideRequest",
      [
        race.request_id,
        race.updated_at,
        "reject",
        "Capacity is unavailable for this workload.",
      ],
      admin,
    ),
  ]);
  assert.equal(racing.filter((x) => x.ok).length, 1);
  assert.equal(racing.filter((x) => x.conflict).length, 1);
  pass("Concurrent opposite decisions produce exactly one winner");
  const approvedPage = await page(
    `/requests/${submitted.request_id}`,
    researcher,
  );
  assert.ok(approvedPage.text.includes("Request approved."));
  assert.ok(approvedPage.text.includes("Not started"));
  const rejectedPage = await page(
    `/requests/${reviewed.request_id}`,
    researcher,
  );
  assert.ok(rejectedPage.text.includes("Request rejected."));
  assert.ok(rejectedPage.text.includes("Not applicable"));
  assert.ok(rejectedPage.text.includes("Reason for rejection"));
  assert.ok(
    rejectedPage.text.includes("Capacity is unavailable for this workload."),
  );
  const rejectedAdmin = await page(
    `/admin/requests/${reviewed.request_id}`,
    admin,
  );
  assert.ok(
    rejectedAdmin.text.includes("Capacity is unavailable for this workload."),
  );
  assert.equal((await row(submitted.request_id)).reject_reason, null);
  const textRequest = await seed(researcher);
  const plainReason =
    "Please reduce this workload.\n<script>alert('text only')</script>";
  assert.equal(
    (
      await action(
        "decideRequest",
        [
          textRequest.request_id,
          textRequest.updated_at,
          "reject",
          `  ${plainReason}  `,
        ],
        admin,
      )
    ).ok,
    true,
  );
  assert.equal((await row(textRequest.request_id)).reject_reason, plainReason);
  const plainPage = await page(
    `/requests/${textRequest.request_id}`,
    researcher,
  );
  assert.ok(plainPage.text.includes("&lt;script&gt;"));
  assert.ok(!plainPage.text.includes("<script>alert('text only')</script>"));
  const legacyRejection = await seed(researcher, 6);
  const legacyReasonPage = await page(
    `/requests/${legacyRejection.request_id}`,
    researcher,
  );
  assert.ok(
    legacyReasonPage.text.includes("No rejection reason was recorded."),
  );
  const bounded = await seed(researcher);
  assert.equal(
    (
      await action(
        "decideRequest",
        [bounded.request_id, bounded.updated_at, "reject", "x".repeat(2000)],
        admin,
      )
    ).ok,
    true,
  );
  pass(
    "Researcher/admin see rejection text; multiline text is escaped and legacy reasons remain honest",
  );
  const privateReason = await page(
    `/requests/${textRequest.request_id}`,
    other,
  );
  unavailable(privateReason);
  assert.ok(!privateReason.text.includes("Please reduce this workload."));
  const reasonRace = await seed(researcher);
  const competingReasons = await Promise.all([
    action(
      "decideRequest",
      [reasonRace.request_id, reasonRace.updated_at, "reject", "Reason A"],
      admin,
    ),
    action(
      "decideRequest",
      [reasonRace.request_id, reasonRace.updated_at, "reject", "Reason B"],
      admin,
    ),
  ]);
  assert.equal(competingReasons.filter((r) => r.ok).length, 1);
  assert.equal(competingReasons.filter((r) => r.conflict).length, 1);
  assert.ok(
    ["Reason A", "Reason B"].includes(
      (await row(reasonRace.request_id)).reject_reason,
    ),
  );
  pass(
    "Rejection reasons remain private to authorized viewers and concurrent explanations cannot overwrite each other",
  );
  const filtered = await page("/?status=submitted", researcher);
  assert.ok(filtered.text.includes(submitted.request_id));
  assert.ok(filtered.text.includes(reviewed.request_id));
  const approvedFilter = await page(
    `/admin?status=approved&q=${submitted.request_id}`,
    admin,
  );
  assert.ok(approvedFilter.text.includes(submitted.request_id));
  const rejectedFilter = await page(
    `/admin?status=rejected&q=${reviewed.request_id}`,
    admin,
  );
  assert.ok(rejectedFilter.text.includes(reviewed.request_id));
  const locked = await page(`/admin/requests/${submitted.request_id}`, admin);
  assert.ok(locked.text.includes("Approved. This decision is read-only."));
  assert.ok(!locked.text.includes("Approve request"));
  pass(
    "Researcher and admin views reflect final decisions without starting provisioning",
  );
  unavailable(await page(`/requests/${privateRow.request_id}`, researcher));
  assert.equal(
    (
      await action(
        "confirmRequest",
        [privateRow.request_id, privateRow.updated_at],
        researcher,
      )
    ).ok,
    false,
  );
  assert.equal(
    (
      await action(
        "confirmRequest",
        [reviewed.request_id, reviewed.updated_at],
        researcher,
      )
    ).ok,
    true,
  );
  assert.equal((await row(reviewed.request_id)).request_state, 6);
  pass("Researcher ownership and submitted locking remain enforced");
  // Feedback uses the stored response version while leaving workflow timestamps unchanged.
  const feedbackVersion = (await row(submitted.request_id)).updated_at;
  const beforeFeedback = await row(submitted.request_id);
  assert.deepEqual(
    await action(
      "reactToRequest",
      [submitted.request_id, "researcher", true, feedbackVersion],
      researcher,
    ),
    { ok: true, value: true },
  );
  assert.deepEqual(
    await action(
      "reactToRequest",
      [submitted.request_id, "admin", false, feedbackVersion],
      admin,
    ),
    { ok: true, value: false },
  );
  const independentlyRated = await row(submitted.request_id);
  assert.equal(independentlyRated.researcher_reaction, true);
  assert.equal(independentlyRated.admin_reaction, false);
  assert.equal(independentlyRated.updated_at, beforeFeedback.updated_at);
  assert.equal(independentlyRated.request_state, beforeFeedback.request_state);
  assert.deepEqual(
    independentlyRated.agent_result,
    beforeFeedback.agent_result,
  );
  assert.deepEqual(
    independentlyRated.chat_history,
    beforeFeedback.chat_history,
  );
  pass(
    "Researcher/admin ratings are independent and preserve workload, workflow, and timestamps",
  );
  const ratedAdminView = await page(
    `/admin/requests/${submitted.request_id}`,
    admin,
  );
  assert.ok(ratedAdminView.text.includes("Researcher feedback:"));
  assert.ok(ratedAdminView.text.includes("Helpful"));
  assert.ok(ratedAdminView.text.includes('aria-pressed="true"'));
  const ratedResearcherView = await page(
    `/requests/${submitted.request_id}`,
    researcher,
  );
  assert.ok(ratedResearcherView.text.includes('aria-pressed="true"'));
  for (const [path, actor] of [
    ["/", researcher],
    ["/admin?status=all", admin],
  ]) {
    const list = await page(path, actor);
    assert.ok(
      list.text.includes(`Thumbs up for request ${submitted.request_id}`),
    );
    assert.ok(
      list.text.includes(`Thumbs down for request ${submitted.request_id}`),
    );
  }
  pass("Saved feedback and controls appear on both lists and request details");
  assert.equal(
    (
      await action(
        "reactToRequest",
        [submitted.request_id, "researcher", false, feedbackVersion],
        researcher,
      )
    ).ok,
    true,
  );
  assert.equal((await row(submitted.request_id)).researcher_reaction, false);
  assert.equal(
    (
      await action(
        "reactToRequest",
        [submitted.request_id, "researcher", null, feedbackVersion],
        researcher,
      )
    ).ok,
    true,
  );
  assert.equal((await row(submitted.request_id)).researcher_reaction, null);
  assert.equal((await row(submitted.request_id)).admin_reaction, false);
  assert.equal(
    (
      await action(
        "reactToRequest",
        [submitted.request_id, "admin", null, feedbackVersion],
        admin,
      )
    ).ok,
    true,
  );
  assert.equal((await row(submitted.request_id)).admin_reaction, null);
  pass("Ratings can be changed and cleared without overwriting the other role");
  assert.equal(
    (
      await action(
        "reactToRequest",
        [
          privateRow.request_id,
          "researcher",
          true,
          (await row(privateRow.request_id)).updated_at,
        ],
        researcher,
      )
    ).ok,
    false,
  );
  assert.equal(
    (
      await action(
        "reactToRequest",
        [submitted.request_id, "admin", true, feedbackVersion],
        researcher,
      )
    ).ok,
    false,
  );
  assert.equal(
    (
      await action(
        "reactToRequest",
        [submitted.request_id, "admin", true, feedbackVersion],
        other,
      )
    ).ok,
    false,
  );
  assert.equal(
    (
      await action(
        "reactToRequest",
        [draft.request_id, "admin", true, draft.updated_at],
        admin,
      )
    ).ok,
    false,
  );
  assert.equal(
    (
      await action("reactToRequest", [
        submitted.request_id,
        "researcher",
        true,
        feedbackVersion,
      ])
    ).ok,
    false,
  );
  pass(
    "Feedback rejects anonymous users, cross-owner writes, forged roles, and admin access to drafts",
  );
  for (const args of [
    [submitted.request_id, "owner", true, feedbackVersion],
    [submitted.request_id, "researcher", "true", feedbackVersion],
    [
      submitted.request_id,
      "researcher",
      { admin_reaction: true },
      feedbackVersion,
    ],
    ["invalid", "researcher", true, null],
    [submitted.request_id, "admin", true, "bad-date"],
  ])
    assert.equal((await action("reactToRequest", args, admin)).ok, false);
  assert.equal(
    (
      await action(
        "reactToRequest",
        [submitted.request_id, "researcher", true, "2000-01-01T00:00:00Z"],
        researcher,
      )
    ).ok,
    false,
  );
  pass("Malformed feedback and stale response versions are rejected");
  // Rating is available in read-only states too; it does not reverse an admin decision.
  for (const target of [reviewed, provisioning]) {
    const current = await row(target.request_id);
    assert.equal(
      (
        await action(
          "reactToRequest",
          [target.request_id, "researcher", false, current.updated_at],
          researcher,
        )
      ).ok,
      true,
    );
    assert.equal(
      (
        await action(
          "reactToRequest",
          [target.request_id, "admin", true, current.updated_at],
          admin,
        )
      ).ok,
      true,
    );
    assert.equal(
      (await row(target.request_id)).request_state,
      current.request_state,
    );
  }
  const legacy = await seed(researcher, 1, null);
  assert.equal(
    (
      await action(
        "reactToRequest",
        [legacy.request_id, "researcher", false, null],
        researcher,
      )
    ).ok,
    true,
  );
  assert.equal((await row(legacy.request_id)).researcher_reaction, false);
  pass(
    "Rejected, provisioning, and legacy-null-version requests support feedback independently of decisions",
  );
  const draftFeedback = await seed(researcher, 1);
  assert.equal(
    (
      await action(
        "reactToRequest",
        [
          draftFeedback.request_id,
          "researcher",
          true,
          draftFeedback.updated_at,
        ],
        researcher,
      )
    ).ok,
    true,
  );
  function signedTurn(expectedUpdatedAt, recommendation, metrics) {
    const turn = {
      id: draftFeedback.request_id,
      expectedUpdatedAt,
      turnId: randomUUID(),
      createdAt: new Date().toISOString(),
      message: "Update this recommendation.",
      result: recommendation,
      metrics,
    };
    const receipt = createHmac(
      "sha256",
      process.env.GPU_BROKER_SIGNING_SECRET ||
        process.env.SUPABASE_SERVICE_ROLE_KEY,
    )
      .update(
        JSON.stringify({
          scope: "gpu-broker-turn-v1",
          userId: researcher.user.id,
          turn,
        }),
      )
      .digest("base64url");
    return { turn, receipt };
  }
  const first = signedTurn(draftFeedback.updated_at, result, {
    response_time_ms: 11,
    input_tokens: 50,
    output_tokens: 2,
    cost_usd: "0.0001200",
  });
  const firstSave = await action("saveDraft", [first], researcher);
  assert.equal(firstSave.ok, true);
  assert.equal(firstSave.row.researcher_reaction, true);
  assert.equal(firstSave.row.user_message_count, 2); // Includes one legacy user message.
  assert.equal(firstSave.row.response_time_turn_count, 1);
  const exactRetry = await action("saveDraft", [first], researcher);
  assert.equal(exactRetry.ok, true);
  assert.equal(exactRetry.row.updated_at, firstSave.row.updated_at);
  assert.equal(exactRetry.row.user_message_count, 2);
  const tampered = {
    ...first,
    turn: { ...first.turn, message: "A different message" },
  };
  assert.equal((await action("saveDraft", [tampered], researcher)).ok, false);
  const staleTurn = signedTurn(
    draftFeedback.updated_at,
    result,
    first.turn.metrics,
  );
  assert.equal(
    (await action("saveDraft", [staleTurn], researcher)).conflict,
    true,
  );
  const nextResult = {
    ...result,
    message: "QA updated response: use the new configuration.",
  };
  const next = signedTurn(firstSave.row.updated_at, nextResult, {
    response_time_ms: 16,
    input_tokens: 51,
    output_tokens: 3,
    cost_usd: "0.0001301",
  });
  const replacement = await action("saveDraft", [next], researcher);
  assert.equal(replacement.ok, true);
  assert.equal(replacement.row.user_message_count, 3);
  assert.equal(replacement.row.avg_agent_response_time_ms, 13.5);
  assert.equal(replacement.row.total_input_tokens, 101);
  assert.equal(replacement.row.total_output_tokens, 5);
  assert.equal(replacement.row.total_cost_usd, 0.0002501);
  assert.equal(replacement.row.researcher_reaction, null);
  assert.equal(replacement.row.admin_reaction, null);
  assert.equal(
    (
      await action(
        "reactToRequest",
        [
          draftFeedback.request_id,
          "researcher",
          false,
          draftFeedback.updated_at,
        ],
        researcher,
      )
    ).ok,
    false,
  );
  pass(
    "Identical saves retain feedback; a new response atomically clears ratings and rejects stale votes",
  );
  const newVersion = replacement.row.updated_at;
  assert.equal(
    (
      await action(
        "reactToRequest",
        [draftFeedback.request_id, "researcher", true, newVersion],
        researcher,
      )
    ).ok,
    true,
  );
  const submission = await action(
    "confirmRequest",
    [draftFeedback.request_id, newVersion],
    researcher,
  );
  assert.equal(submission.ok, true);
  assert.equal(submission.row.researcher_reaction, true);
  assert.equal(
    (
      await action(
        "decideRequest",
        [draftFeedback.request_id, submission.row.updated_at, "approve"],
        admin,
      )
    ).ok,
    true,
  );
  assert.equal((await row(draftFeedback.request_id)).researcher_reaction, true);
  pass(
    "Feedback does not block submission/review and survives workflow transitions",
  );

  // Keep fixture dates ahead of real records so pagination assertions do not depend on other users' requests.
  const paginated = Array.from({ length: 21 }, () => ({
    request_id: randomUUID(),
    user_id: researcher.user.id,
    request_state: 5,
    updated_at: "2099-01-01T00:00:00.000Z",
  })).sort((a, b) => a.request_id.localeCompare(b.request_id));
  ids.push(...paginated.map((row) => row.request_id));
  checked(await db.from("requests").insert(paginated));
  const firstPage = await page("/admin?status=approved&page=1", admin);
  const secondPage = await page("/admin?status=approved&page=2", admin);
  assert.ok(firstPage.text.includes(paginated[0].request_id));
  assert.ok(!firstPage.text.includes(paginated[20].request_id));
  assert.ok(secondPage.text.includes(paginated[20].request_id));
  pass(
    "Admin pagination separates 20-row pages without losing submitted requests",
  );
  const dashboard = async (pageNumber) =>
    checked(
      await admin.client.rpc("admin_request_metrics", { p_page: pageNumber }),
    );
  const metricsPageOne = await dashboard(1);
  const metricsPageTwo = await dashboard(2);
  assert.equal(metricsPageOne.requests.length, 20);
  assert.ok(metricsPageTwo.requests.length > 0);
  assert.deepEqual(metricsPageOne.summary, metricsPageTwo.summary);
  assert.deepEqual(
    metricsPageOne.configurations,
    metricsPageTwo.configurations,
  );
  assert.equal(
    metricsPageOne.configurations.find((c) => c.instance === uniqueInstance)
      ?.count,
    1,
  );
  const revisedInstance = uniqueInstance + "-revised";
  checked(
    await db
      .from("requests")
      .update({
        agent_result: {
          ...result,
          gpu_configuration: {
            ...result.gpu_configuration,
            instance: revisedInstance,
          },
        },
      })
      .eq("request_id", analyticsDraft.request_id),
  );
  const revisedRanks = (await dashboard(2)).configurations;
  assert.ok(!revisedRanks.some((c) => c.instance === uniqueInstance));
  assert.equal(
    revisedRanks.find((c) => c.instance === revisedInstance)?.count,
    1,
  );
  assert.equal(
    (await researcher.client.rpc("admin_request_metrics")).error?.code,
    "42501",
  );
  pass(
    "Analytics totals span pages, the latest configuration replaces its former rank, and direct reads require an admin",
  );
  checked(
    await db
      .from("users")
      .update({ is_admin: false })
      .eq("user_id", admin.user.id),
  );
  assert.equal(
    (
      await action(
        "decideRequest",
        [stale.request_id, (await row(stale.request_id)).updated_at, "approve"],
        admin,
      )
    ).ok,
    false,
  );
  unavailable(await page("/admin", admin));
  unavailable(await page("/admin/analytics", admin));
  assert.equal(
    (await admin.client.rpc("admin_request_metrics")).error?.code,
    "42501",
  );
  assert.equal(
    (await page("/auth/continue", admin)).response.headers.get("location"),
    "/",
  );
  assert.equal(
    (
      await action(
        "reactToRequest",
        [
          submitted.request_id,
          "admin",
          true,
          (await row(submitted.request_id)).updated_at,
        ],
        admin,
      )
    ).ok,
    false,
  );
  pass(
    "Revoked admin rights take effect for both review and feedback without signing out",
  );
  console.log(`PASS: ${checks} authenticated admin/feedback HTTP checks.`);
} finally {
  const errors = [];
  if (ids.length) {
    const deleted = await db.from("requests").delete().in("request_id", ids);
    if (deleted.error) errors.push(deleted.error.message);
  }
  for (const id of accounts) {
    const profile = await db.from("users").delete().eq("user_id", id);
    if (profile.error) errors.push(profile.error.message);
    const auth = await db.auth.admin.deleteUser(id);
    if (auth.error) errors.push(auth.error.message);
  }
  if (errors.length)
    throw new Error(`Disposable fixture cleanup failed: ${errors.join("; ")}`);
  console.log("Disposable test accounts and requests removed.");
}
