import assert from "node:assert/strict";
import { beforeEach, afterEach, test } from "node:test";
import { createRequire, Module } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { randomUUID } from "node:crypto";

// Use the existing TypeScript compiler and Node test runner; no new test dependencies.
const loadModule = createRequire(import.meta.url);
const ts = loadModule("typescript");
function compile(file, stubs = {}) {
  const instance = new Module(file);
  instance.filename = file;
  instance.paths = Module._nodeModulePaths(dirname(file));
  const originalRequire = instance.require.bind(instance);
  instance.require = (name) => Object.hasOwn(stubs, name) ? stubs[name] : originalRequire(name);
  const output = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    fileName: file,
  });
  instance._compile(output.outputText, file);
  return instance.exports;
}
loadModule.extensions[".ts"] = (instance, file) => { instance.exports = compile(file); };

const fixture = {
  bookingOption: "Group booking", eventType: "On-Premise", date: "2027-01-15", guests: "12",
  startTime: "18:30", firstName: "Test", lastName: "Customer", mobile: "+44123456789",
  email: "customer@example.com", message: "A birthday dinner", website: "",
};
// Customer data that must never appear in a log line.
const personalData = [`${fixture.firstName} ${fixture.lastName}`, fixture.lastName, fixture.mobile, fixture.email, fixture.message];
const uuidV4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
// Mailgun switched on and fully configured, as planned for production. Tests that need it off change one of these.
const mailgunEnv = {
  MAILGUN_PRIMARY_ENABLED: "true",
  MAILGUN_API_KEY: "test-mailgun-key",
  MAILGUN_DOMAIN: "notify.oleasocial.co.uk",
  MAILGUN_API_BASE: "https://api.eu.mailgun.net",
};
const envNames = ["RESEND_API_KEY", ...Object.keys(mailgunEnv), "SUPABASE_URL", "SUPABASE_SECRET_KEY", "ENQUIRY_FAULT", "VERCEL_ENV", "CRON_SECRET"];
const mailgunUrl = "https://api.eu.mailgun.net/v3/notify.oleasocial.co.uk/messages";
const resendUrl = "https://api.resend.com/emails";
// Text that a provider puts in a response body or an error message: it must never reach a log line.
const providerSecret = "provider-body-secret";
// Secrets that must never appear in a log line: both API keys, the encoded Mailgun credentials and provider text.
const secrets = ["test-secret", "test-mailgun-key", Buffer.from("api:test-mailgun-key").toString("base64"), providerSecret];

// In-memory stand-in for the Supabase client, covering only the calls lib/enquiry-store.ts makes. It keeps
// submission_id unique (INSERT ... ON CONFLICT DO NOTHING) and runs the claim like the SQL function: a
// conditional update that one caller wins. Scripted modes simulate failures: "error" is a 4xx carrying the
// failing row in its details (as PostgREST reports a constraint error), "server-error" a 5xx, "hang" never
// answers, and "write-then-hang" does the work but the answer never arrives.
function createDatabase() {
  const state = { rows: [], calls: [], script: {}, started: {}, now: () => Date.now() };
  const failingRow = `Failing row contains (${fixture.firstName}, ${fixture.lastName}, ${fixture.email}, ${fixture.mobile}, ${fixture.message})`;
  function answer(op, signal, perform) {
    state.calls.push(op);
    state.started[op]?.resolve();
    const mode = state.script[op];
    if (mode === "error") {
      return Promise.resolve({ data: null, error: { code: "23514", message: failingRow, details: failingRow, hint: null }, status: 400 });
    }
    if (mode === "server-error") {
      return Promise.resolve({ data: null, error: { code: "", message: failingRow, details: failingRow, hint: null }, status: 503 });
    }
    if (mode === "hang" || mode === "write-then-hang") {
      if (mode === "write-then-hang") perform();
      return new Promise((settle) => signal.addEventListener("abort", () => settle({
        data: null, error: { code: "", message: "AbortError: This operation was aborted", details: "" }, status: 0,
      }), { once: true }));
    }
    return Promise.resolve(perform());
  }
  class Query {
    filters = {};
    upsert(values, options) { this.op = "insert"; this.values = values; this.options = options; return this; }
    update(values) { this.op = "mark"; this.values = values; return this; }
    select(columns) { this.op ??= "read"; this.columns = columns.split(",").map((column) => column.trim()); return this; }
    eq(column, value) { this.filters[column] = value; return this; }
    limit(count) { this.limitCount = count; return this; }
    abortSignal(signal) { this.signal = signal; return this; }
    maybeSingle() { this.single = true; return this; }
    then(onFulfilled, onRejected) { return answer(this.op, this.signal, () => this.perform()).then(onFulfilled, onRejected); }
    perform() {
      const pick = (row) => Object.fromEntries(this.columns.map((column) => [column, row[column]]));
      const matches = state.rows.filter((row) => Object.entries(this.filters).every(([column, value]) => row[column] === value));
      if (this.op === "insert") {
        assert.deepEqual(this.options, { onConflict: "submission_id", ignoreDuplicates: true });
        if (state.rows.some((row) => row.submission_id === this.values.submission_id)) return { data: [], error: null, status: 201 };
        const row = {
          id: randomUUID(), created_at: new Date(state.now()).toISOString(), notification_status: "pending",
          notification_provider: null, send_claimed_at: null, notified_at: null, team_status: "new", ...this.values,
        };
        state.rows.push(row);
        return { data: [pick(row)], error: null, status: 201 };
      }
      if (this.op === "mark") {
        for (const row of matches) Object.assign(row, this.values);
        return { data: matches.map(pick), error: null, status: 200 };
      }
      const found = matches.map(pick).slice(0, this.limitCount ?? Infinity);
      return { data: this.single ? found[0] ?? null : found, error: null, status: 200 };
    }
  }
  state.client = {
    from(table) { assert.equal(table, "private_dining_enquiries"); return new Query(); },
    rpc(name, args) {
      assert.equal(name, "claim_private_dining_enquiry_send");
      return {
        abortSignal(signal) { this.signal = signal; return this; },
        then(onFulfilled, onRejected) {
          return answer("claim", this.signal, () => {
            const row = state.rows.find((candidate) => candidate.id === args.p_id);
            const now = state.now();
            const claimable = row?.notification_status === "pending" &&
              (row.send_claimed_at === null || Date.parse(row.send_claimed_at) < now - 120_000);
            if (claimable) row.send_claimed_at = new Date(now).toISOString();
            return { data: Boolean(claimable), error: null, status: 200 };
          }).then(onFulfilled, onRejected);
        },
      };
    },
  };
  // A row saved by an earlier request, e.g. one whose answer never reached the browser.
  state.seed = (overrides = {}) => {
    const row = {
      id: randomUUID(), submission_id: randomUUID(), created_at: new Date(state.now()).toISOString(), booking_option: fixture.bookingOption,
      event_date: fixture.date, start_time: fixture.startTime, guests: 12, event_type: fixture.eventType, first_name: fixture.firstName,
      last_name: fixture.lastName, email: fixture.email, mobile: fixture.mobile, message: fixture.message, notification_status: "pending",
      notification_provider: null, correlation_id: randomUUID(), send_claimed_at: null, notified_at: null, team_status: "new", ...overrides,
    };
    state.rows.push(row);
    return row;
  };
  return state;
}

let db;
let events;
const realStore = compile(resolve("lib/enquiry-store.ts"), { "./supabase-admin": { getSupabaseAdmin: () => db.client } });
// The route's store calls go through this stub (hence the relative import in route.ts). Each call runs the real
// lib/enquiry-store.ts against the in-memory database; `events` records the order of store and provider calls.
const storeStub = Object.fromEntries(["saveEnquiry", "claimSend", "markNotification"].map((name) => [name, (...args) => {
  events.push(name);
  return realStore[name](...args);
}]));
const { POST } = compile(resolve("app/api/private-dining-enquiry/route.ts"), { "../../../lib/enquiry-store": storeStub });

let savedEnv;
let calls;
let logs;
let requestNumber = 0;
const json = (data, status = 200) => Response.json(data, { status });
// Every request carries a fresh submissionId unless the payload sets one (undefined leaves it out).
function request(payload = fixture, ip = `test-${++requestNumber}`) {
  return new Request("https://www.oleasocial.co.uk/api/private-dining-enquiry", {
    method: "POST", headers: { "Content-Type": "application/json", "x-real-ip": ip },
    body: JSON.stringify({ submissionId: randomUUID(), ...payload }),
  });
}
// A provider request's body as an object: Mailgun gets multipart form fields, Resend a JSON string.
function readBody(body) {
  if (!(body instanceof FormData)) return JSON.parse(body);
  const fields = {};
  for (const [name, value] of body) {
    assert.ok(!Object.hasOwn(fields, name), `Repeated form field ${name}`);
    fields[name] = value;
  }
  return fields;
}
function providers(t, ...responses) {
  const handler = async (url, options) => {
    events.push("fetch");
    calls.push({ url, ...options, body: readBody(options.body), raw: options.body });
    const response = responses.shift();
    assert.ok(response, "Unexpected provider attempt");
    return typeof response === "function" ? response(options) : response;
  };
  t.mock.method(globalThis, "fetch", handler);
  return handler;
}
function onlyRow() {
  assert.equal(db.rows.length, 1, "Expected exactly one stored enquiry");
  return db.rows[0];
}
const storeLogs = (op) => logs.filter((entry) => entry.event === "enquiry_store" && entry.op === op);
const emailLogs = () => logs.filter((entry) => entry.event === "enquiry_email").map((entry) => [entry.provider, entry.outcome]);
const mailgunAccepted = () => json({ id: "<20261210143000.1.ABCDEF@notify.oleasocial.co.uk>", message: "Queued. Thank you." });
// Mailgun's error bodies are JSON with a message; this one echoes customer data, as a real one could.
const mailgunRejected = (status = 400) => json({ message: `${providerSecret} ${fixture.email}` }, status);
const resendAccepted = () => json({ id: "resend-id" });
beforeEach((t) => {
  savedEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  for (const name of envNames) delete process.env[name];
  process.env.RESEND_API_KEY = "test-secret";
  Object.assign(process.env, mailgunEnv);
  calls = [];
  logs = [];
  events = [];
  db = createDatabase();
  for (const level of ["info", "error"]) t.mock.method(console, level, (entry) => logs.push(JSON.parse(entry)));
  providers(t);
});
afterEach(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  for (const entry of logs) {
    assert.match(entry.correlationId, /^[\da-f-]{36}$/);
    const line = JSON.stringify(entry);
    for (const value of [...personalData, ...secrets, "Failing row"]) assert.ok(!line.includes(value), `A log line contains "${value}"`);
  }
});

// Provider routing: Mailgun first; Resend only when Mailgun is off or explicitly rejects. Each check keeps its
// provider assertions; once saved, the customer always gets 200 and the email outcome is recorded on the row.

test("Mailgun acceptance sends one multipart request to the EU API with Basic auth and never calls Resend", async (t) => {
  providers(t, mailgunAccepted());
  const submissionId = randomUUID();
  const result = await POST(request({ ...fixture, submissionId, cc: "attacker@example.com", "o:tag": "injected", "v:customer": "injected", "h:Bcc": "attacker@example.com" }));
  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
  const [mailgun] = calls;
  assert.equal(mailgun.url, mailgunUrl);
  assert.equal(mailgun.method, "POST");
  assert.equal(mailgun.redirect, "error");
  assert.equal(mailgun.cache, "no-store");
  assert.ok(mailgun.signal instanceof AbortSignal);
  assert.deepEqual(mailgun.headers, {
    Accept: "application/json",
    Authorization: `Basic ${Buffer.from("api:test-mailgun-key").toString("base64")}`,
  });
  // No hand-set Content-Type: fetch writes the form's multipart boundary into it.
  assert.ok(mailgun.raw instanceof FormData);
  assert.match(new Request(mailgun.url, { method: "POST", body: mailgun.raw }).headers.get("content-type"), /^multipart\/form-data; boundary=/);
  // Exactly these fields: nothing from the request body, and no o:tag or v: variables carrying customer data.
  assert.deepEqual(mailgun.body, {
    from: "Olea Social <bookings@notify.oleasocial.co.uk>",
    to: "booking@oleasocial.co.uk",
    subject: "Private dining enquiry from Test Customer",
    text: mailgun.body.text,
    "h:Reply-To": fixture.email,
    "o:tracking": "no",
    "o:tracking-clicks": "no",
    "o:tracking-opens": "no",
  });
  for (const name of Object.keys(fixture).filter((name) => name !== "website")) {
    assert.ok(mailgun.body.text.includes(fixture[name]), `Missing ${name}`);
  }
  assert.ok(!JSON.stringify(mailgun.body).includes(submissionId));
  const row = onlyRow();
  assert.equal(row.submission_id, submissionId);
  assert.equal(row.notification_status, "sent");
  assert.equal(row.notification_provider, "mailgun");
  assert.ok(row.notified_at);
  for (const control of ["cc", "o:tag", "v:customer", "h:Bcc", "website"]) assert.ok(!(control in row));
  assert.deepEqual(emailLogs(), [["mailgun", "accepted"]]);
});

test("the US Mailgun host is used when MAILGUN_API_BASE names it", async (t) => {
  process.env.MAILGUN_API_BASE = "https://api.mailgun.net";
  providers(t, mailgunAccepted());
  assert.equal((await POST(request())).status, 200);
  assert.deepEqual(calls.map((call) => call.url), ["https://api.mailgun.net/v3/notify.oleasocial.co.uk/messages"]);
  assert.equal(onlyRow().notification_provider, "mailgun");
});

test("explicit Mailgun rejection uses the Resend fallback, which still sends JSON", async (t) => {
  providers(t, mailgunRejected(), resendAccepted());
  assert.equal((await POST(request())).status, 200);
  assert.deepEqual(calls.map((call) => call.url), [mailgunUrl, resendUrl]);
  const [, resend] = calls;
  assert.deepEqual(resend.headers, { "Content-Type": "application/json", Accept: "application/json", Authorization: "Bearer test-secret" });
  assert.equal(typeof resend.raw, "string");
  assert.deepEqual(resend.body, {
    from: "Olea Social <bookings@mail.oleasocial.co.uk>",
    to: ["booking@oleasocial.co.uk"],
    reply_to: fixture.email,
    subject: "Private dining enquiry from Test Customer",
    text: calls[0].body.text,
  });
  const [first, second] = logs.filter((entry) => entry.event === "enquiry_email");
  assert.equal(first.correlationId, second.correlationId);
  assert.deepEqual(emailLogs(), [["mailgun", "rejected"], ["resend", "accepted"]]);
  assert.equal(onlyRow().notification_status, "sent");
  assert.equal(onlyRow().notification_provider, "resend");
});

for (const flag of [undefined, "false", "", "TRUE", "1", "yes", " true"]) {
  test(`MAILGUN_PRIMARY_ENABLED=${JSON.stringify(flag) ?? "unset"} makes no Mailgun request and sends through Resend`, async (t) => {
    if (flag === undefined) delete process.env.MAILGUN_PRIMARY_ENABLED; else process.env.MAILGUN_PRIMARY_ENABLED = flag;
    providers(t, resendAccepted());
    assert.equal((await POST(request())).status, 200);
    assert.deepEqual(calls.map((call) => call.url), [resendUrl]);
    assert.deepEqual(emailLogs(), [["mailgun", "unavailable"], ["resend", "accepted"]]);
    assert.equal(onlyRow().notification_status, "sent");
    assert.equal(onlyRow().notification_provider, "resend");
  });
}

for (const [name, value] of [
  ["MAILGUN_API_KEY", undefined],
  ["MAILGUN_API_KEY", "   "],
  ["MAILGUN_DOMAIN", undefined],
  ["MAILGUN_DOMAIN", "notify"],
  ["MAILGUN_DOMAIN", "notify.oleasocial.co.uk/../../v4/domains"],
  ["MAILGUN_DOMAIN", "notify.oleasocial.co.uk?x=1"],
  ["MAILGUN_API_BASE", undefined],
  ["MAILGUN_API_BASE", ""],
  ["MAILGUN_API_BASE", "https://api.eu.mailgun.net/"],
  ["MAILGUN_API_BASE", "http://api.eu.mailgun.net"],
  ["MAILGUN_API_BASE", " https://api.eu.mailgun.net"],
  ["MAILGUN_API_BASE", "https://api.eu.mailgun.net.example.com"],
  ["MAILGUN_API_BASE", "https://api.au.mailgun.net"],
  ["MAILGUN_API_BASE", "https://example.com"],
]) {
  test(`Mailgun is not configured when ${name} is ${JSON.stringify(value) ?? "missing"}: no Mailgun request, Resend is used`, async (t) => {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
    providers(t, resendAccepted());
    assert.equal((await POST(request())).status, 200);
    assert.deepEqual(calls.map((call) => call.url), [resendUrl]);
    assert.deepEqual(emailLogs(), [["mailgun", "unavailable"], ["resend", "accepted"]]);
    assert.equal(onlyRow().notification_provider, "resend");
  });
}

test("missing Resend key does not prevent Mailgun success", async (t) => {
  delete process.env.RESEND_API_KEY;
  providers(t, mailgunAccepted());
  assert.equal((await POST(request())).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(onlyRow().notification_status, "sent");
  assert.equal(onlyRow().notification_provider, "mailgun");
});

test("both providers reject: the customer still gets 200 and the row is failed", async (t) => {
  providers(t, mailgunRejected(), json({}, 403));
  assert.equal((await POST(request())).status, 200);
  assert.equal(calls.length, 2);
  assert.deepEqual(emailLogs(), [["mailgun", "rejected"], ["resend", "rejected"]]);
  assert.equal(onlyRow().notification_status, "failed");
  assert.equal(onlyRow().notification_provider, "resend");
  assert.equal(onlyRow().notified_at, null);
});

test("no configuration fails without contacting providers: 200 and a failed row", async () => {
  delete process.env.RESEND_API_KEY;
  delete process.env.MAILGUN_PRIMARY_ENABLED;
  assert.equal((await POST(request())).status, 200);
  assert.equal(calls.length, 0);
  assert.equal(onlyRow().notification_status, "failed");
});

test("invalid fields, malformed JSON and honeypot never contact providers or save", async () => {
  const invalid = await POST(request({ ...fixture, email: "invalid" }));
  assert.equal(invalid.status, 400);
  assert.ok((await invalid.json()).fieldErrors.email);
  assert.equal((await POST(new Request("https://example.com", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" }))).status, 400);
  assert.equal((await POST(request({ ...fixture, website: "spam" }))).status, 200);
  assert.equal(calls.length, 0);
  assert.deepEqual(db.calls, []);
  assert.deepEqual(events, []);
});

test("sixth valid submission from an IP is locally rate limited and not saved", async (t) => {
  const ip = `limited-${++requestNumber}`;
  providers(t, ...Array.from({ length: 5 }, () => mailgunAccepted()));
  for (let i = 0; i < 5; i++) assert.equal((await POST(request(fixture, ip))).status, 200);
  assert.equal((await POST(request(fixture, ip))).status, 429);
  assert.equal(calls.length, 5);
  assert.equal(db.rows.length, 5);
});

// 420 is Mailgun's recipient rate limit and 404 an unknown domain (e.g. the wrong region's host).
for (const status of [400, 401, 403, 404, 420, 429]) {
  test(`Mailgun HTTP ${status} is an explicit rejection: Resend is tried once and its result is recorded`, async (t) => {
    providers(t, mailgunRejected(status), resendAccepted());
    assert.equal((await POST(request())).status, 200);
    assert.deepEqual(calls.map((call) => call.url), [mailgunUrl, resendUrl]);
    assert.deepEqual(emailLogs(), [["mailgun", "rejected"], ["resend", "accepted"]]);
    assert.equal(logs.find((entry) => entry.event === "enquiry_email").status, status);
    assert.equal(onlyRow().notification_status, "sent");
    assert.equal(onlyRow().notification_provider, "resend");
  });
}

for (const status of [408, 409, 500, 502, 503, 504]) {
  test(`ambiguous Mailgun HTTP ${status} does not send a duplicate through Resend`, async (t) => {
    providers(t, json({ message: providerSecret }, status));
    const result = await POST(request());
    assert.equal(result.status, 200);
    assert.equal(onlyRow().notification_status, "unconfirmed");
    assert.equal(onlyRow().notification_provider, "mailgun");
    assert.deepEqual(calls.map((call) => call.url), [mailgunUrl]);
  });
}

for (const [label, response] of [
  ["no id", () => json({ message: "Queued. Thank you." })],
  ["an empty id", () => json({ id: "  ", message: "Queued. Thank you." })],
  ["a numeric id", () => json({ id: 42 })],
  ["a null body", () => json(null)],
  ["a JSON string", () => json("Queued")],
  ["a non-JSON body", () => new Response(`<html>${providerSecret}</html>`)],
  ["HTTP 202 and no id", () => json({}, 202)],
]) {
  test(`Mailgun success with ${label} is unconfirmed and skips Resend`, async (t) => {
    providers(t, response());
    assert.equal((await POST(request())).status, 200);
    assert.equal(onlyRow().notification_status, "unconfirmed");
    assert.equal(onlyRow().notification_provider, "mailgun");
    assert.equal(calls.length, 1);
  });
}

test("a Mailgun network failure is unconfirmed and does not retry or fall back", async (t) => {
  providers(t, () => { throw new TypeError(`fetch failed: ${providerSecret} ${fixture.email}`); });
  assert.equal((await POST(request())).status, 200);
  assert.equal(onlyRow().notification_status, "unconfirmed");
  assert.equal(onlyRow().notification_provider, "mailgun");
  assert.equal(calls.length, 1);
});

// With redirect: "error", fetch rejects a redirect; a 3xx answer that does arrive is treated the same way.
for (const [label, response] of [
  ["rejected by fetch", (options) => { assert.equal(options.redirect, "error"); throw new TypeError("fetch failed: redirect"); }],
  ["answered as 302", () => new Response(null, { status: 302, headers: { location: "https://example.com/" } })],
]) {
  test(`a Mailgun redirect (${label}) is unconfirmed and skips Resend`, async (t) => {
    providers(t, response);
    assert.equal((await POST(request())).status, 200);
    assert.equal(onlyRow().notification_status, "unconfirmed");
    assert.equal(onlyRow().notification_provider, "mailgun");
    assert.equal(calls.length, 1);
  });
}

for (const provider of ["resend", "mailgun"]) {
  for (const phase of ["headers", "body"]) {
    test(`${provider} timeout during ${phase} is bounded at 8s and unconfirmed`, async (t) => {
      if (provider === "resend") delete process.env.MAILGUN_PRIMARY_ENABLED;
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const started = Promise.withResolvers();
      providers(t, ({ signal }) => {
        const pending = () => {
          started.resolve();
          return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
        };
        return phase === "headers" ? pending() : { ok: true, status: 200, json: pending };
      });
      const operation = POST(request());
      await started.promise;
      t.mock.timers.tick(7_999);
      assert.ok(!calls[0].signal.aborted, "still waiting just before the deadline");
      t.mock.timers.tick(1);
      const result = await operation;
      assert.equal(result.status, 200);
      assert.equal(onlyRow().notification_status, "unconfirmed");
      assert.equal(onlyRow().notification_provider, provider);
      assert.equal(calls.length, 1);
      assert.ok(calls[0].signal.aborted);
    });
  }
}

for (const response of [() => new Response("<html>error</html>"), () => json({}), () => json({}, 503)]) {
  test("malformed or failed Resend response never reports acceptance", async (t) => {
    providers(t, mailgunRejected(), response());
    assert.equal((await POST(request())).status, 200);
    assert.equal(calls.length, 2);
    assert.equal(onlyRow().notification_status, "unconfirmed");
    assert.equal(onlyRow().notification_provider, "resend");
  });
}

// sendEnquiryEmail on its own: the result names the provider whose attempt decided the outcome.
const { sendEnquiryEmail } = compile(resolve("lib/enquiry-email.ts"));
const sampleEmail = { subject: "Private dining enquiry from Test Customer", replyTo: fixture.email, text: "Synthetic enquiry text" };

for (const [label, responses, expected] of [
  ["Mailgun accepts", [mailgunAccepted], { outcome: "accepted", provider: "mailgun" }],
  ["Mailgun is uncertain", [() => json({}, 500)], { outcome: "unknown", provider: "mailgun" }],
  ["Mailgun rejects, Resend accepts", [mailgunRejected, resendAccepted], { outcome: "accepted", provider: "resend" }],
  ["Mailgun rejects, Resend is uncertain", [mailgunRejected, () => json({}, 500)], { outcome: "unknown", provider: "resend" }],
  ["both reject", [mailgunRejected, () => json({}, 422)], { outcome: "rejected", provider: "resend" }],
]) {
  test(`sendEnquiryEmail when ${label}: ${expected.outcome} / ${expected.provider}`, async (t) => {
    providers(t, ...responses.map((response) => response()));
    assert.deepEqual(await sendEnquiryEmail(sampleEmail, randomUUID()), expected);
    assert.equal(calls.length, responses.length);
  });
}

test("a line break in the customer's name cannot add a header to the Mailgun message", async (t) => {
  providers(t, mailgunAccepted());
  await sendEnquiryEmail({ ...sampleEmail, subject: "Private dining enquiry from Test\r\nBcc: attacker@example.com" }, randomUUID());
  assert.equal(calls[0].body.subject, "Private dining enquiry from Test Bcc: attacker@example.com");
  assert.ok(!Object.keys(calls[0].body).some((name) => /bcc/i.test(name)));
});

test("email log lines hold only provider, outcome, status, correlation ID and fault", async (t) => {
  providers(t, mailgunRejected(403), () => { throw new Error(`${providerSecret} ${fixture.email} test-secret`); });
  assert.equal((await POST(request())).status, 200);
  const entries = logs.filter((entry) => entry.event === "enquiry_email");
  assert.equal(entries.length, 2);
  const allowed = new Set(["event", "provider", "outcome", "correlationId", "status", "fault"]);
  for (const entry of entries) for (const key of Object.keys(entry)) assert.ok(allowed.has(key), `Unexpected log field ${key}`);
  assert.deepEqual(entries.map((entry) => [entry.provider, entry.outcome, entry.status]), [["mailgun", "rejected", 403], ["resend", "unknown", undefined]]);
  // The afterEach check also scans every line for customer data, both API keys and provider response text.
});

// Storage: save first, record the outcome, one email per submission.

test("the enquiry is saved before any provider is contacted", async (t) => {
  providers(t, mailgunAccepted());
  assert.equal((await POST(request())).status, 200);
  assert.deepEqual(events, ["saveEnquiry", "claimSend", "fetch", "markNotification"]);
  assert.deepEqual(db.calls, ["insert", "claim", "mark"]);
  const row = onlyRow();
  for (const [column, value] of Object.entries({
    booking_option: fixture.bookingOption, event_date: fixture.date, start_time: fixture.startTime, guests: 12,
    event_type: fixture.eventType, first_name: fixture.firstName, last_name: fixture.lastName, email: fixture.email,
    mobile: fixture.mobile, message: fixture.message,
  })) assert.equal(row[column], value, column);
  assert.match(row.correlation_id, uuidV4);
  assert.ok(logs.filter((entry) => entry.event === "enquiry_email").every((entry) => entry.correlationId === row.correlation_id));
});

test("an empty mobile and message are stored as null", async (t) => {
  providers(t, mailgunAccepted());
  assert.equal((await POST(request({ ...fixture, mobile: "", message: "" }))).status, 200);
  assert.equal(onlyRow().mobile, null);
  assert.equal(onlyRow().message, null);
});

test("a failed save answers 503 ENQUIRY_NOT_SAVED and contacts no provider", async () => {
  db.script.insert = "error";
  const result = await POST(request());
  assert.equal(result.status, 503);
  assert.deepEqual(await result.json(), { code: "ENQUIRY_NOT_SAVED", error: "We couldn't save your enquiry. Please call us." });
  assert.equal(calls.length, 0);
  // A 4xx means nothing was written, so there is no recovery read, claim or status update.
  assert.deepEqual(db.calls, ["insert"]);
  assert.deepEqual(events, ["saveEnquiry"]);
  assert.equal(storeLogs("insert")[0].code, "23514");
});

test("an unconfigured store reports a save error without touching the database or a provider", async () => {
  const unconfigured = compile(resolve("lib/enquiry-store.ts"), {
    "./supabase-admin": { getSupabaseAdmin: () => { throw new Error("Supabase is not configured"); } },
  });
  const result = await unconfigured.saveEnquiry(fixture, randomUUID(), randomUUID());
  assert.deepEqual(result, { status: "error" });
  assert.equal(storeLogs("save")[0].reason, "not_configured");
  assert.equal(calls.length, 0);
});

test("each email outcome is recorded as the matching notification status", async (t) => {
  const cases = [
    { setup: () => providers(t, mailgunAccepted()), status: "sent", provider: "mailgun" },
    { setup: () => providers(t, mailgunRejected(), resendAccepted()), status: "sent", provider: "resend" },
    { setup: () => providers(t, json({}, 500)), status: "unconfirmed", provider: "mailgun" },
    { setup: () => providers(t, mailgunRejected(), json({}, 422)), status: "failed", provider: "resend" },
    { setup: () => { delete process.env.RESEND_API_KEY; providers(t, mailgunRejected()); }, status: "failed", provider: "resend" },
  ];
  for (const { setup, status, provider } of cases) {
    process.env.RESEND_API_KEY = "test-secret";
    setup();
    const submissionId = randomUUID();
    assert.equal((await POST(request({ ...fixture, submissionId }))).status, 200);
    const row = db.rows.find((candidate) => candidate.submission_id === submissionId);
    assert.equal(row.notification_status, status);
    assert.equal(row.notification_provider, provider);
    assert.equal(Boolean(row.notified_at), status === "sent");
  }
});

test("if recording the result fails the customer still gets 200 and the row stays pending", async (t) => {
  providers(t, mailgunAccepted());
  db.script.mark = "error";
  assert.equal((await POST(request())).status, 200);
  assert.equal(calls.length, 1);
  const row = onlyRow();
  assert.equal(row.notification_status, "pending");
  assert.ok(row.send_claimed_at);
  assert.equal(storeLogs("mark")[0].outcome, "error");
});

test("if the claim fails nothing is sent and the row stays pending and unclaimed", async () => {
  db.script.claim = "error";
  assert.equal((await POST(request())).status, 200);
  assert.equal(calls.length, 0);
  assert.equal(onlyRow().notification_status, "pending");
  assert.equal(onlyRow().send_claimed_at, null);
});

test("a repeated submissionId is saved once and emailed once", async (t) => {
  providers(t, mailgunAccepted());
  const payload = { ...fixture, submissionId: randomUUID() };
  assert.equal((await POST(request(payload))).status, 200);
  const second = await POST(request(payload));
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), { message: "Thank you. Your enquiry has been received." });
  assert.equal(calls.length, 1);
  assert.equal(onlyRow().notification_status, "sent");
  assert.equal(storeLogs("save")[1].outcome, "duplicate");
});

for (const status of ["sent", "unconfirmed", "failed"]) {
  test(`a duplicate of a ${status} enquiry answers 200 without claiming or sending`, async () => {
    const row = db.seed({ notification_status: status, send_claimed_at: new Date(Date.now() - 600_000).toISOString() });
    assert.equal((await POST(request({ ...fixture, submissionId: row.submission_id }))).status, 200);
    assert.equal(calls.length, 0);
    assert.deepEqual(db.calls, ["insert", "read"]);
    assert.equal(onlyRow().notification_status, status);
  });
}

test("a duplicate claimed under 2 minutes ago is left to the request already sending it", async () => {
  const row = db.seed({ send_claimed_at: new Date(Date.now() - 30_000).toISOString() });
  assert.equal((await POST(request({ ...fixture, submissionId: row.submission_id }))).status, 200);
  assert.equal(calls.length, 0);
  assert.equal(storeLogs("claim")[0].outcome, "not_claimed");
  assert.equal(onlyRow().notification_status, "pending");
});

test("a retry on an unclaimed pending row claims it and sends once", async (t) => {
  providers(t, mailgunAccepted());
  const row = db.seed();
  assert.equal((await POST(request({ ...fixture, submissionId: row.submission_id }))).status, 200);
  assert.equal((await POST(request({ ...fixture, submissionId: row.submission_id }))).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(onlyRow().notification_status, "sent");
});

test("a pending row whose claim is over 2 minutes old is claimed again and sent once", async (t) => {
  providers(t, mailgunAccepted());
  const row = db.seed({ send_claimed_at: new Date(Date.now() - 180_000).toISOString() });
  assert.equal((await POST(request({ ...fixture, submissionId: row.submission_id }))).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(onlyRow().notification_status, "sent");
});

test("two retries at the same moment send exactly one email", async (t) => {
  providers(t, mailgunAccepted());
  const row = db.seed();
  const payload = { ...fixture, submissionId: row.submission_id };
  const results = await Promise.all([POST(request(payload)), POST(request(payload))]);
  assert.deepEqual(results.map((result) => result.status), [200, 200]);
  assert.equal(calls.length, 1);
  assert.deepEqual(storeLogs("claim").map((entry) => entry.outcome).sort(), ["claimed", "not_claimed"]);
  assert.equal(onlyRow().notification_status, "sent");
});

test("a double submit of a new enquiry stores one row and sends one email", async (t) => {
  providers(t, mailgunAccepted());
  const payload = { ...fixture, submissionId: randomUUID() };
  const results = await Promise.all([POST(request(payload)), POST(request(payload))]);
  assert.deepEqual(results.map((result) => result.status), [200, 200]);
  assert.equal(calls.length, 1);
  assert.equal(onlyRow().notification_status, "sent");
});

test("an insert that times out after writing the row is recovered and sent once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  providers(t, mailgunAccepted());
  db.script.insert = "write-then-hang";
  db.started.insert = Promise.withResolvers();
  const operation = POST(request());
  await db.started.insert.promise;
  t.mock.timers.tick(4_000);
  const result = await operation;
  assert.equal(result.status, 200);
  assert.deepEqual(db.calls, ["insert", "read", "claim", "mark"]);
  assert.equal(calls.length, 1);
  assert.equal(onlyRow().notification_status, "sent");
  assert.equal(storeLogs("insert")[0].reason, "timeout");
  assert.equal(storeLogs("save").at(-1).outcome, "recovered");
});

test("an insert that times out without writing answers 503 and sends nothing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  db.script.insert = "hang";
  db.started.insert = Promise.withResolvers();
  const operation = POST(request());
  await db.started.insert.promise;
  t.mock.timers.tick(4_000);
  const result = await operation;
  assert.equal(result.status, 503);
  assert.equal((await result.json()).code, "ENQUIRY_NOT_SAVED");
  assert.deepEqual(db.calls, ["insert", "read"]);
  assert.equal(calls.length, 0);
});

test("a server error on insert is re-checked before answering 503", async () => {
  db.script.insert = "server-error";
  const result = await POST(request());
  assert.equal(result.status, 503);
  assert.deepEqual(db.calls, ["insert", "read"]);
  assert.equal(calls.length, 0);
});

test("a missing submissionId is generated on the server", async (t) => {
  providers(t, mailgunAccepted());
  assert.equal((await POST(request({ ...fixture, submissionId: undefined }))).status, 200);
  assert.match(onlyRow().submission_id, uuidV4);
  assert.equal(logs.find((entry) => entry.event === "enquiry_received").submissionIdFrom, "server");
});

test("a submissionId sent in upper case is stored in lower case", async (t) => {
  providers(t, mailgunAccepted());
  const submissionId = randomUUID();
  assert.equal((await POST(request({ ...fixture, submissionId: submissionId.toUpperCase() }))).status, 200);
  assert.equal(onlyRow().submission_id, submissionId);
});

for (const submissionId of ["not-a-uuid", 12345, null, "6ba7b810-9dad-11d1-80b4-00c04fd430c8"]) {
  test(`an invalid submissionId (${JSON.stringify(submissionId)}) is refused before anything is saved`, async () => {
    const result = await POST(request({ ...fixture, submissionId }));
    assert.equal(result.status, 400);
    assert.deepEqual(db.calls, []);
    assert.equal(calls.length, 0);
  });
}

// Fault injection (ENQUIRY_FAULT) for local and staging checks. A simulated failure contacts no provider or database.

test("ENQUIRY_FAULT=mailgun_reject skips Mailgun and falls back to Resend", async (t) => {
  process.env.ENQUIRY_FAULT = "mailgun_reject";
  providers(t, resendAccepted());
  assert.equal((await POST(request())).status, 200);
  assert.deepEqual(calls.map((call) => call.url), [resendUrl]);
  assert.equal(onlyRow().notification_status, "sent");
  assert.equal(onlyRow().notification_provider, "resend");
  assert.equal(logs.find((entry) => entry.event === "enquiry_email").fault, "mailgun_reject");
  assert.deepEqual(emailLogs(), [["mailgun", "rejected"], ["resend", "accepted"]]);
});

test("ENQUIRY_FAULT=mailgun_timeout is unconfirmed and sends nothing else", async () => {
  process.env.ENQUIRY_FAULT = "mailgun_timeout";
  assert.equal((await POST(request())).status, 200);
  assert.equal(calls.length, 0);
  assert.equal(onlyRow().notification_status, "unconfirmed");
  assert.equal(onlyRow().notification_provider, "mailgun");
  assert.equal(logs.find((entry) => entry.event === "enquiry_email").fault, "mailgun_timeout");
});

test("ENQUIRY_FAULT=resend_fail with Mailgun off records a failed email", async () => {
  process.env.ENQUIRY_FAULT = "resend_fail";
  process.env.MAILGUN_PRIMARY_ENABLED = "false";
  assert.equal((await POST(request())).status, 200);
  assert.equal(calls.length, 0);
  assert.equal(onlyRow().notification_status, "failed");
  assert.equal(onlyRow().notification_provider, "resend");
});

for (const vercelEnv of [undefined, "preview", "development"]) {
  test(`ENQUIRY_FAULT=db_fail answers 503 with no database call or email (VERCEL_ENV=${vercelEnv ?? "unset"})`, async () => {
    process.env.ENQUIRY_FAULT = "db_fail";
    if (vercelEnv) process.env.VERCEL_ENV = vercelEnv;
    const result = await POST(request());
    assert.equal(result.status, 503);
    assert.equal((await result.json()).code, "ENQUIRY_NOT_SAVED");
    assert.deepEqual(db.calls, []);
    assert.equal(calls.length, 0);
  });
}

test("ENQUIRY_FAULT=mark_fail answers 200 and leaves the row pending", async (t) => {
  process.env.ENQUIRY_FAULT = "mark_fail";
  providers(t, mailgunAccepted());
  assert.equal((await POST(request())).status, 200);
  assert.equal(calls.length, 1);
  assert.deepEqual(db.calls, ["insert", "claim"]);
  assert.equal(onlyRow().notification_status, "pending");
  assert.ok(onlyRow().send_claimed_at);
});

for (const fault of ["mailgun_reject", "mailgun_timeout", "resend_fail", "db_fail", "mark_fail"]) {
  test(`ENQUIRY_FAULT=${fault} has no effect when VERCEL_ENV is production`, async (t) => {
    process.env.ENQUIRY_FAULT = fault;
    process.env.VERCEL_ENV = "production";
    // resend_fail only matters when Resend is used, so Mailgun is off for that case.
    const viaResend = fault === "resend_fail";
    if (viaResend) process.env.MAILGUN_PRIMARY_ENABLED = "false";
    providers(t, viaResend ? resendAccepted() : mailgunAccepted());
    assert.equal((await POST(request())).status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, viaResend ? resendUrl : mailgunUrl);
    assert.deepEqual(db.calls, ["insert", "claim", "mark"]);
    assert.equal(onlyRow().notification_status, "sent");
    assert.ok(logs.every((entry) => !entry.fault && !String(entry.reason).startsWith("fault_")));
  });
}

// The FormSubmit fault names were removed with FormSubmit; like any unknown value they now do nothing.
for (const fault of ["everything", "formsubmit_reject", "formsubmit_timeout"]) {
  test(`an unknown ENQUIRY_FAULT value (${fault}) is ignored`, async (t) => {
    process.env.ENQUIRY_FAULT = fault;
    providers(t, mailgunAccepted());
    assert.equal((await POST(request())).status, 200);
    assert.deepEqual(calls.map((call) => call.url), [mailgunUrl]);
    assert.equal(onlyRow().notification_status, "sent");
    assert.ok(logs.every((entry) => !entry.fault));
  });
}

// Server-only configuration.

test("the Supabase client is created on first use with the secret key and no session handling", () => {
  const created = [];
  process.env.SUPABASE_URL = "https://staging-ref.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test-value";
  const admin = compile(resolve("lib/supabase-admin.ts"), {
    "server-only": {},
    "@supabase/supabase-js": { createClient: (...args) => { created.push(args); return { client: created.length }; } },
  });
  assert.equal(created.length, 0);
  const client = admin.getSupabaseAdmin();
  assert.equal(admin.getSupabaseAdmin(), client);
  assert.deepEqual(created, [["https://staging-ref.supabase.co", "sb_secret_test-value", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  }]]);
});

for (const [url, key] of [[undefined, "sb_secret_test-value"], ["https://staging-ref.supabase.co", undefined], ["https://staging-ref.supabase.co", "sb_publishable_test-value"]]) {
  test(`missing or wrong Supabase settings fail without revealing the key (${url ? "url" : "no url"}, ${key?.split("_")[1] ?? "no key"})`, () => {
    if (url) process.env.SUPABASE_URL = url;
    if (key) process.env.SUPABASE_SECRET_KEY = key;
    const admin = compile(resolve("lib/supabase-admin.ts"), {
      "server-only": {},
      "@supabase/supabase-js": { createClient: () => assert.fail("createClient must not be called") },
    });
    assert.throws(() => admin.getSupabaseAdmin(), (error) => {
      assert.match(error.message, /SUPABASE_/);
      assert.ok(!error.message.includes("test-value"));
      return true;
    });
  });
}

test("enquiry storage stays server-only and never uses a publishable or public key", () => {
  const admin = readFileSync(resolve("lib/supabase-admin.ts"), "utf8");
  assert.match(admin, /^import "server-only";/);
  for (const file of ["lib/supabase-admin.ts", "lib/enquiry-store.ts", "lib/enquiry-email.ts", "app/api/private-dining-enquiry/route.ts", "app/api/cron/keepalive/route.ts"]) {
    assert.doesNotMatch(readFileSync(resolve(file), "utf8"), /NEXT_PUBLIC_|SUPABASE_PUBLISHABLE_KEY|SUPABASE_ANON_KEY/, file);
  }
  for (const file of ["components/private-dining-enquiry-form.tsx", "components/private-dining-thank-you.tsx"]) {
    assert.doesNotMatch(readFileSync(resolve(file), "utf8"), /supabase|enquiry-store/i, file);
  }
});

test("the migration keeps enquiries server-only and claims with a conditional update", () => {
  const sql = readFileSync(resolve("supabase/migrations/20261209210146_private_dining_enquiries.sql"), "utf8").replace(/\s+/g, " ");
  assert.match(sql, /alter table public\.private_dining_enquiries enable row level security;/);
  assert.match(sql, /revoke all on table public\.private_dining_enquiries from public, anon, authenticated, service_role;/);
  assert.match(sql, /grant select, insert, update on table public\.private_dining_enquiries to service_role;/);
  assert.doesNotMatch(sql, /grant [^;]*delete/i);
  assert.doesNotMatch(sql, /grant [^;]* to (anon|authenticated)/i);
  assert.match(sql, /revoke all on function public\.claim_private_dining_enquiry_send\(uuid\) from public, anon, authenticated;/);
  assert.match(sql, /set send_claimed_at = now\(\) where id = p_id and notification_status = 'pending' and \(send_claimed_at is null or send_claimed_at < now\(\) - interval '2 minutes'\)/);
  assert.match(sql, /submission_id uuid not null unique/);
});

test("the provider migration allows mailgun, keeps historic providers and comes after the applied migration", () => {
  const files = readdirSync(resolve("supabase/migrations")).sort();
  assert.deepEqual(files, ["20261209210146_private_dining_enquiries.sql", "20261210143227_notification_provider_mailgun.sql"]);
  const sql = readFileSync(resolve(`supabase/migrations/${files[1]}`), "utf8").replace(/--.*$/gm, "").replace(/\s+/g, " ");
  assert.match(sql, /alter table public\.private_dining_enquiries drop constraint if exists private_dining_enquiries_notification_provider_check;/);
  assert.match(sql, /add constraint private_dining_enquiries_notification_provider_check check \(notification_provider in \('mailgun', 'resend', 'formsubmit', 'postmark'\)\);/);
  // Every provider the app can record must be allowed, or recording it fails and the row stays pending.
  const providerType = readFileSync(resolve("lib/enquiry-email.ts"), "utf8").match(/export type Provider = ([^;]+);/)[1];
  for (const provider of providerType.match(/"[^"]+"/g).map((value) => JSON.parse(value))) {
    assert.ok(sql.includes(`'${provider}'`), `the migration must allow ${provider}`);
  }
  // The applied migration is unchanged: it still declares the original inline CHECK.
  const original = readFileSync(resolve(`supabase/migrations/${files[0]}`), "utf8");
  assert.match(original, /notification_provider text check \(notification_provider in \('formsubmit', 'resend', 'postmark'\)\),/);
});

test("FormSubmit is gone from the email path and its settings, and Mailgun settings are server-only", () => {
  for (const file of ["lib/enquiry-email.ts", "lib/enquiry-fault.ts", "app/api/private-dining-enquiry/route.ts", ".env.example"]) {
    assert.doesNotMatch(readFileSync(resolve(file), "utf8"), /formsubmit/i, file);
  }
  const example = readFileSync(resolve(".env.example"), "utf8");
  for (const name of Object.keys(mailgunEnv)) assert.match(example, new RegExp(`^${name}=`, "m"), name);
  assert.doesNotMatch(example, /NEXT_PUBLIC_(MAILGUN|RESEND)/);
});

// The daily keepalive (Vercel Cron) that stops the Free-plan Supabase project from pausing.

const { GET: keepalive } = compile(resolve("app/api/cron/keepalive/route.ts"), {
  "../../../../lib/enquiry-store": { pingStore: (...args) => { events.push("pingStore"); return realStore.pingStore(...args); } },
});
const cronSecret = "test-cron-secret-0123456789abcdef";
const cronRequest = (authorization) => new Request("https://www.oleasocial.co.uk/api/cron/keepalive", {
  headers: authorization === undefined ? {} : { authorization },
});
const keepaliveLogs = () => logs.filter((entry) => entry.event === "enquiry_keepalive");

for (const [name, authorization, reason] of [
  ["no Authorization header", undefined, "missing_token"],
  ["a wrong token of the same length", `Bearer ${cronSecret.slice(0, -1)}X`, "wrong_token"],
  ["a wrong token of another length", "Bearer short", "wrong_token"],
  ["the secret without the Bearer prefix", cronSecret, "wrong_token"],
  ["an empty Bearer token", "Bearer ", "wrong_token"],
]) {
  test(`keepalive refuses ${name} with 401 and never touches the database`, async () => {
    process.env.CRON_SECRET = cronSecret;
    const response = await keepalive(cronRequest(authorization));
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { error: "Unauthorized" });
    assert.deepEqual(db.calls, []);
    assert.deepEqual(events, []);
    assert.deepEqual(keepaliveLogs().map((entry) => [entry.outcome, entry.reason]), [["unauthorized", reason]]);
    assert.ok(!JSON.stringify(logs).includes(cronSecret));
  });
}

test("keepalive refuses every request while CRON_SECRET is not set", async () => {
  for (const authorization of [undefined, "Bearer ", "Bearer undefined", `Bearer ${cronSecret}`]) {
    assert.equal((await keepalive(cronRequest(authorization))).status, 401);
  }
  assert.deepEqual(db.calls, []);
  assert.ok(keepaliveLogs().every((entry) => entry.reason === "not_configured"));
});

test("keepalive with the right token reads one id, changes nothing and returns no data", async () => {
  process.env.CRON_SECRET = cronSecret;
  db.seed();
  db.seed({ notification_status: "sent" });
  const before = structuredClone(db.rows);
  const queries = [];
  const from = db.client.from;
  db.client.from = (table) => { const query = from(table); queries.push(query); return query; };
  const response = await keepalive(cronRequest(`Bearer ${cronSecret}`));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { ok: true });
  assert.deepEqual(queries.map((query) => [query.op, query.columns, query.limitCount]), [["read", ["id"], 1]]);
  assert.deepEqual(db.calls, ["read"]);
  assert.deepEqual(db.rows, before);
  assert.equal(logs.length, 1);
  assert.deepEqual(keepaliveLogs().map((entry) => entry.outcome), ["ok"]);
});

test("keepalive reports a database error as 503 with no data and no database message", async () => {
  process.env.CRON_SECRET = cronSecret;
  db.script.read = "error";
  const response = await keepalive(cronRequest(`Bearer ${cronSecret}`));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false });
  const [entry] = keepaliveLogs();
  assert.deepEqual([entry.outcome, entry.reason, entry.code, entry.status], ["error", "db_error", "23514", 400]);
});

test("keepalive gives up on a database that never answers after its 8s deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  process.env.CRON_SECRET = cronSecret;
  db.script.read = "hang";
  db.started.read = Promise.withResolvers();
  const operation = keepalive(cronRequest(`Bearer ${cronSecret}`));
  await db.started.read.promise;
  t.mock.timers.tick(7_999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(keepaliveLogs().length, 0, "still waiting just before the deadline");
  t.mock.timers.tick(1);
  const response = await operation;
  assert.equal(response.status, 503);
  assert.equal(keepaliveLogs()[0].reason, "timeout");
});

test("the keepalive only reads: no write calls in its route or in pingStore", () => {
  const route = readFileSync(resolve("app/api/cron/keepalive/route.ts"), "utf8");
  // The route never queries the database itself (its only .update( is the hash); pingStore does the one read.
  assert.doesNotMatch(route, /supabase|\.from\(|\.(insert|upsert|delete|rpc)\(/);
  assert.match(route, /timingSafeEqual/);
  const store = readFileSync(resolve("lib/enquiry-store.ts"), "utf8");
  const ping = store.slice(store.indexOf("export async function pingStore"));
  assert.ok(ping.length > 0 && ping.length < store.length);
  assert.doesNotMatch(ping, /\.(insert|upsert|update|delete|rpc)\(/);
});

test("vercel.json runs the keepalive once a day and keeps the deployment rules", () => {
  const config = JSON.parse(readFileSync(resolve("vercel.json"), "utf8"));
  assert.deepEqual(config.git, { deploymentEnabled: { main: true, staging: true, "**": false } });
  assert.deepEqual(config.crons.map((cron) => cron.path), ["/api/cron/keepalive"]);
  // A fixed minute and hour, every day: Hobby allows at most one run a day.
  assert.match(config.crons[0].schedule, /^\d{1,2} \d{1,2} \* \* \*$/);
});

// The form and thank-you page.

function overrideGlobal(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  });
}

const storageKeys = { ENQUIRY_FIRST_NAME: "olea:privateDiningFirstName", ENQUIRY_SENT_FLAG: "olea:privateDiningEnquirySent" };
function formHarness(t) {
  let states = [];
  let cursor = 0;
  const storage = new Map();
  const navigation = [];
  // What the customer has typed; a test changes a field by assigning to it before the next submit.
  const values = { ...fixture };
  // The form reads its fields with new FormData(form). The route runs in this same process and builds the Mailgun
  // request with new FormData() and no form, which gets Node's real FormData.
  const NodeFormData = globalThis.FormData;
  class TestFormData {
    constructor(form) { if (form === undefined) return new NodeFormData(); }
    entries() { return Object.entries(values)[Symbol.iterator](); }
  }
  overrideGlobal(t, "FormData", TestFormData);
  overrideGlobal(t, "sessionStorage", { setItem: (key, value) => storage.set(key, value) });
  const hook = (create) => { const index = cursor++; if (!(index in states)) states[index] = create(); return states[index]; };
  const { PrivateDiningEnquiryForm } = compile(resolve("components/private-dining-enquiry-form.tsx"), {
    react: {
      useState(initial) {
        const index = cursor;
        hook(() => initial);
        return [states[index], (value) => { states[index] = typeof value === "function" ? value(states[index]) : value; }];
      },
      useRef: (initial) => hook(() => ({ current: initial })),
    },
    "next/navigation": { useRouter: () => ({ push: (url) => navigation.push(url) }) },
    "@/components/private-dining-thank-you": storageKeys,
  });
  return {
    storage, navigation, values,
    render() { cursor = 0; return PrivateDiningEnquiryForm({ phone: "+44 20 3149 1016" }); },
    // A new page visit: fresh component state.
    remount() { states = []; },
  };
}
function elements(node) {
  if (!node || typeof node !== "object") return [];
  return [node, ...[node.props?.children].flat(Infinity).flatMap(elements)];
}
function words(node) { return typeof node === "string" ? node : node?.props ? [node.props.children].flat(Infinity).map(words).join("") : ""; }

for (const primaryFails of [false, true]) {
  test(`form redirects and hands conversion to thank-you after ${primaryFails ? "fallback" : "primary"} acceptance`, async (t) => {
    const harness = formHarness(t);
    const routeFetch = providers(t, ...(primaryFails ? [mailgunRejected(), resendAccepted()] : [mailgunAccepted()]));
    const sent = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
      if (url !== "/api/private-dining-enquiry") return routeFetch(url, options);
      sent.push(JSON.parse(options.body));
      return POST(request(JSON.parse(options.body)));
    });
    const tree = harness.render();
    await tree.props.onSubmit({ preventDefault() {}, currentTarget: {} });
    assert.deepEqual(harness.navigation, ["/private-dining/thank-you"]);
    assert.equal(harness.storage.get(storageKeys.ENQUIRY_SENT_FLAG), "1");
    assert.equal(harness.storage.get(storageKeys.ENQUIRY_FIRST_NAME), fixture.firstName);
    assert.ok(elements(harness.render()).find((element) => element.type === "fieldset").props.disabled);
    assert.match(sent[0].submissionId, uuidV4);
    assert.equal(onlyRow().submission_id, sent[0].submissionId);
  });
}

test("a failed save keeps the form values, unlocks the fields and shows retry and telephone", async (t) => {
  const harness = formHarness(t);
  let form = harness.render();
  elements(form).find((element) => element.type === "textarea").props.onChange({ target: { value: fixture.message } });
  t.mock.method(globalThis, "fetch", async () => json({ code: "ENQUIRY_NOT_SAVED", error: "We couldn't save your enquiry. Please call us." }, 503));
  await form.props.onSubmit({ preventDefault() {}, currentTarget: {} });
  form = harness.render();
  assert.deepEqual(harness.navigation, []);
  assert.equal(harness.storage.size, 0);
  assert.equal(elements(form).find((element) => element.type === "textarea").props.value, fixture.message);
  assert.equal(elements(form).find((element) => element.type === "fieldset").props.disabled, false);
  assert.match(words(elements(form).find((element) => element.props?.role === "alert")), /try again.*\+44 20 3149 1016/i);
});

test("after a lost connection the retry reuses the submission ID; a new visit gets a new one", async (t) => {
  const harness = formHarness(t);
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    sent.push(JSON.parse(options.body));
    if (sent.length === 1) throw new TypeError("Failed to fetch");
    return json({ message: "Thank you. Your enquiry has been received." });
  });
  await harness.render().props.onSubmit({ preventDefault() {}, currentTarget: {} });
  const form = harness.render();
  assert.match(words(elements(form).find((element) => element.props?.role === "alert")), /try again.*\+44 20 3149 1016/i);
  assert.doesNotMatch(words(elements(form).find((element) => element.props?.role === "alert")), /before resubmitting/i);
  await form.props.onSubmit({ preventDefault() {}, currentTarget: {} });
  assert.deepEqual(harness.navigation, ["/private-dining/thank-you"]);
  harness.remount();
  await harness.render().props.onSubmit({ preventDefault() {}, currentTarget: {} });
  assert.equal(sent.length, 3);
  assert.match(sent[0].submissionId, uuidV4);
  assert.equal(sent[1].submissionId, sent[0].submissionId);
  assert.notEqual(sent[2].submissionId, sent[0].submissionId);
});

test("after an error, changing any field gives a new submission ID; retrying identical values keeps it", async (t) => {
  const harness = formHarness(t);
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    sent.push(JSON.parse(options.body));
    return json({ code: "ENQUIRY_NOT_SAVED", error: "We couldn't save your enquiry. Please call us." }, 503);
  });
  const submit = () => harness.render().props.onSubmit({ preventDefault() {}, currentTarget: {} });
  await submit();
  await submit();
  assert.match(sent[0].submissionId, uuidV4);
  assert.equal(sent[1].submissionId, sent[0].submissionId);
  const seen = new Set([sent[0].submissionId]);
  for (const name of Object.keys(fixture)) {
    harness.values[name] = `${harness.values[name]}1`;
    await submit();
    const edited = sent.at(-1);
    assert.equal(edited[name], harness.values[name]);
    assert.match(edited.submissionId, uuidV4);
    assert.ok(!seen.has(edited.submissionId), `changing ${name} after an error must give a new submission ID`);
    seen.add(edited.submissionId);
    await submit();
    assert.equal(sent.at(-1).submissionId, edited.submissionId, `retrying unchanged after editing ${name} keeps its ID`);
  }
  assert.equal(sent.length, 2 + 2 * Object.keys(fixture).length);
});

test("thank-you emits conversion once, never on refresh or a direct visit", (t) => {
  const storage = new Map(Object.values(storageKeys).map((key) => [key, key === storageKeys.ENQUIRY_SENT_FLAG ? "1" : "Test"]));
  const browser = {};
  overrideGlobal(t, "window", browser);
  overrideGlobal(t, "sessionStorage", { getItem: (key) => storage.get(key), removeItem: (key) => storage.delete(key) });
  const { PrivateDiningThankYou } = compile(resolve("components/private-dining-thank-you.tsx"), {
    react: { useState: () => ["", () => {}], useEffect: (effect) => effect() }, "next/link": () => null,
  });
  PrivateDiningThankYou({ phone: "+44 20 3149 1016" });
  PrivateDiningThankYou({ phone: "+44 20 3149 1016" });
  assert.deepEqual(browser.dataLayer, [{ event: "private_dining_enquiry_submitted" }]);
  assert.equal(storage.size, 0);
});

test("thank-you says the enquiry was received, not that the email was sent", (t) => {
  overrideGlobal(t, "sessionStorage", { getItem: () => null, removeItem: () => {} });
  const { PrivateDiningThankYou } = compile(resolve("components/private-dining-thank-you.tsx"), {
    react: { useState: () => ["", () => {}], useEffect: () => {} }, "next/link": () => null,
  });
  assert.match(words(PrivateDiningThankYou({ phone: "+44 20 3149 1016" })), /Your enquiry has been received\./);
});
