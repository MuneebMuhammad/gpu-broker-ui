import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { FIELD_LABELS } from "../lib/broker.ts";

// Load the production route, receipt functions, and action in one Node process.
// Supply the request-bound framework services that normally require a Next server.
const moduleUrl = (code) => "data:text/javascript," + encodeURIComponent(code);
const sessionModule = moduleUrl(
  "let client; export const setClient = v => { client = v }; export const createClient = async () => client",
);
const aliases = new Map([
  ["server-only", moduleUrl("")],
  [
    "next/server",
    moduleUrl(
      `export { NextResponse } from "${import.meta.resolve("next/server.js")}"; export const connection = async () => {}`,
    ),
  ],
  ["next/cache", moduleUrl("export const revalidatePath = () => {}")],
  ["next/navigation", import.meta.resolve("next/navigation.js")],
  ["@/lib/requests", new URL("../lib/requests.ts", import.meta.url).href],
  ["@/lib/broker", new URL("../lib/broker.ts", import.meta.url).href],
  ["@/lib/supabase/server", sessionModule],
]);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return aliases.has(specifier)
      ? { url: aliases.get(specifier), shortCircuit: true }
      : next(specifier, context);
  },
});
const { setClient } = await import(sessionModule);
const { POST } = await import("../app/api/gpu/chat/route.ts");
const { saveDraft } = await import("../app/actions.ts");
hooks.deregister();

const baseResult = {
  status: "needs_input",
  message: "What is the workload?",
  state: {
    values: { model_name: "Llama" },
    pending_fields: ["workload_type"],
    unresolved_fields: [],
  },
  fields: Object.fromEntries(Object.keys(FIELD_LABELS).map((k) => [k, null])),
  field_sources: Object.fromEntries(
    Object.keys(FIELD_LABELS).map((k) => [k, "unset"]),
  ),
  missing_fields: ["workload_type"],
  estimated_fields: [],
  assumptions: [],
  estimated_time_hours: null,
  gpu_configuration: null,
};
const usage = {
  response_time_ms: 13,
  input_tokens: 42,
  output_tokens: 2,
  cost_usd: "0.0000881",
};

function harness(t) {
  const fixture = {
    user: randomUUID(),
    calls: [],
    rows: new Map(),
    upstream: { ...baseResult, turn_metrics: usage },
  };
  const testUrl = "https://database.invalid";
  const db = createClient(testUrl, "offline-test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      // Exercise the real Supabase query builder, including predicates on writes.
      fetch: async (url, { method, body }) => {
        const { hostname, pathname, searchParams } = new URL(url);
        assert.equal(hostname, "database.invalid");
        assert.equal(pathname, "/rest/v1/requests");
        if (method === "POST") {
          const row = JSON.parse(body);
          if (fixture.rows.has(row.request_id))
            return Response.json({ code: "23505" }, { status: 409 });
          fixture.rows.set(row.request_id, row);
          return Response.json([row], { status: 201 });
        }
        const rows = [...fixture.rows.values()].filter((row) =>
          [...searchParams].every(
            ([column, value]) =>
              column === "select" ||
              (value === "is.null"
                ? row[column] === null
                : value === "eq." + row[column]),
          ),
        );
        if (method === "PATCH")
          rows.forEach((row) => Object.assign(row, JSON.parse(body)));
        else assert.equal(method, "GET");
        return Response.json(rows);
      },
    },
  });
  t.mock.method(db.auth, "getUser", async () => ({
    data: { user: fixture.user ? { id: fixture.user } : null },
    error: null,
  }));
  setClient(db);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://flask.invalid/api/gpu/chat");
    fixture.calls.push(JSON.parse(options.body));
    return Response.json(fixture.upstream);
  });
  const envKeys = [
    "SUPABASE_SERVICE_ROLE_KEY",
    "GPU_BROKER_SIGNING_SECRET",
    "NEXT_PUBLIC_FLASK_URL",
  ];
  const originalEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.GPU_BROKER_SIGNING_SECRET = "offline-test-signing-secret";
  process.env.NEXT_PUBLIC_FLASK_URL = "https://flask.invalid";
  t.after(() => {
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  fixture.post = (id, expectedUpdatedAt = null) =>
    POST(
      new Request("https://ui.invalid/api/gpu/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id,
          expectedUpdatedAt,
          message: "Same question",
        }),
      }),
    );
  fixture.turn = async (...args) => {
    const response = await fixture.post(...args);
    assert.equal(response.status, 200);
    return response.json();
  };
  return fixture;
}

test("signed turns persist measured history once, including intentionally repeated identical messages", async (t) => {
  const h = harness(t),
    id = randomUUID();
  const first = await h.turn(id);
  assert.deepEqual(first.turn.metrics, usage);
  assert.deepEqual(first.turn.result, baseResult);
  assert.deepEqual(h.calls[0], { message: "Same question", state: null });
  const writes = await Promise.all([saveDraft(first), saveDraft(first)]);
  assert.ok(writes.every((write) => write.ok));
  assert.equal(h.rows.get(id).chat_history.length, 2);
  const version = writes[0].row.updated_at;
  const second = await h.turn(id, version);
  assert.notEqual(first.turn.turnId, second.turn.turnId);
  assert.deepEqual(h.calls[1].state, baseResult.state);
  const otherTab = await h.turn(id, version);
  const saved = await saveDraft(second);
  assert.ok(saved.ok);
  assert.deepEqual(saved.row.agent_result, baseResult);
  assert.deepEqual(
    saved.row.chat_history.map((m) => [m.role, m.metrics]),
    [
      ["user", undefined],
      ["assistant", usage],
      ["user", undefined],
      ["assistant", usage],
    ],
  );
  assert.deepEqual(await saveDraft(second), saved);
  assert.equal((await saveDraft(otherTab)).conflict, true);
  assert.equal((await h.post(id, version)).status, 409);
  assert.equal(h.calls.length, 3);
  assert.equal(h.rows.get(id).chat_history.length, 4);
});

test("receipt verification binds message, metrics, draft, revision, and researcher", async (t) => {
  const h = harness(t),
    id = randomUUID();
  const signed = await h.turn(id);
  for (const change of [
    { id: randomUUID() },
    { message: "different" },
    { metrics: { ...usage, input_tokens: 1 } },
    { expectedUpdatedAt: new Date().toISOString() },
  ]) {
    assert.equal(
      (await saveDraft({ ...signed, turn: { ...signed.turn, ...change } })).ok,
      false,
    );
  }
  assert.equal(h.rows.size, 0);
  const saved = await saveDraft(signed);
  assert.ok(saved.ok);
  h.user = randomUUID();
  assert.equal((await saveDraft(signed)).ok, false);
  assert.equal((await h.post(id, saved.row.updated_at)).status, 409);
  const collision = await h.post(id);
  if (collision.ok) {
    assert.deepEqual(h.calls.at(-1).state, null);
    assert.equal((await saveDraft(await collision.json())).ok, false);
  } else assert.equal(collision.status, 409);
  assert.deepEqual(h.rows.get(id), saved.row);
  h.user = null;
  assert.equal((await h.post(randomUUID())).status, 401);
  assert.equal((await saveDraft(signed)).ok, false);
});

test("Flask can report unknown usage while malformed or missing telemetry cannot be signed", async (t) => {
  const h = harness(t),
    id = randomUUID();
  const partial = {
    response_time_ms: 18,
    input_tokens: null,
    output_tokens: null,
    cost_usd: null,
  };
  h.upstream = { ...baseResult, turn_metrics: partial };
  const saved = await saveDraft(await h.turn(id));
  assert.ok(saved.ok);
  assert.deepEqual(saved.row.chat_history.at(-1).metrics, partial);
  for (const invalid of [undefined, { ...usage, response_time_ms: -1 }]) {
    h.upstream = { ...baseResult, turn_metrics: invalid };
    const response = await h.post(id, saved.row.updated_at);
    assert.equal(response.status, 502);
    assert.equal((await response.json()).receipt, undefined);
  }
  assert.equal(h.rows.get(id).chat_history.length, 2);
});
