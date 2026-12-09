import assert from "node:assert/strict";
import { beforeEach, afterEach, test } from "node:test";
import { createRequire, Module } from "node:module";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";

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
const { POST } = loadModule("../app/api/private-dining-enquiry/route.ts");
const fixture = {
  bookingOption: "Group booking", eventType: "On-Premise", date: "2027-01-15", guests: "12",
  startTime: "18:30", firstName: "Test", lastName: "Customer", mobile: "+44123456789",
  email: "customer@example.com", message: "A birthday dinner", website: "",
};
const envNames = ["RESEND_API_KEY", "FORMSUBMIT_PRIMARY_ENABLED", "FORMSUBMIT_ACTIVATION_CONFIRMED", "FORMSUBMIT_ALLOW_NO_CAPTCHA"];
let savedEnv;
let calls;
let logs;
let requestNumber = 0;
const json = (data, status = 200) => Response.json(data, { status });
function request(payload = fixture, ip = `test-${++requestNumber}`) {
  return new Request("https://www.oleasocial.co.uk/api/private-dining-enquiry", {
    method: "POST", headers: { "Content-Type": "application/json", "x-real-ip": ip }, body: JSON.stringify(payload),
  });
}
function providers(t, ...responses) {
  const handler = async (url, options) => {
    calls.push({ url, ...options, body: JSON.parse(options.body) });
    const response = responses.shift();
    assert.ok(response, "Unexpected provider attempt");
    return typeof response === "function" ? response(options) : response;
  };
  t.mock.method(globalThis, "fetch", handler);
  return handler;
}
beforeEach((t) => {
  savedEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  process.env.RESEND_API_KEY = "test-secret";
  for (const name of envNames.slice(1)) process.env[name] = "true";
  calls = [];
  logs = [];
  t.mock.method(console, "info", (entry) => logs.push(JSON.parse(entry)));
  providers(t);
});
afterEach(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  for (const entry of logs) {
    assert.match(entry.correlationId, /^[\da-f-]{36}$/);
    assert.ok(!JSON.stringify(entry).includes(fixture.email));
    assert.ok(!JSON.stringify(entry).includes("test-secret"));
    assert.ok(!JSON.stringify(entry).includes(fixture.message));
  }
});

test("FormSubmit acceptance never calls Resend and only sends allowlisted fields", async (t) => {
  providers(t, json({ success: "true" }));
  const result = await POST(request({ ...fixture, _cc: "attacker@example.com", _subject: "injected", _next: "https://evil.example", _captcha: "true", _webhook: "https://evil.example" }));
  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
  const primary = calls[0];
  assert.equal(primary.url, "https://formsubmit.co/ajax/booking@oleasocial.co.uk");
  assert.equal(primary.body._replyto, fixture.email);
  assert.equal(primary.body._url, "https://www.oleasocial.co.uk/private-dining");
  assert.equal(primary.body._captcha, "false");
  assert.equal(primary.body._subject, "Private dining enquiry from Test Customer");
  for (const control of ["_cc", "_next", "_webhook"]) assert.ok(!(control in primary.body));
  for (const name of Object.keys(fixture).filter((name) => name !== "website")) {
    assert.ok(primary.body.message.includes(fixture[name]), `Missing ${name}`);
  }
  assert.ok(primary.signal instanceof AbortSignal);
});

test("explicit FormSubmit rejection uses Resend fallback", async (t) => {
  providers(t, json({ success: "false" }), json({ id: "resend-id" }));
  assert.equal((await POST(request())).status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, "https://api.resend.com/emails");
  assert.equal(calls[1].body.to[0], "booking@oleasocial.co.uk");
  assert.equal(calls[1].body.reply_to, fixture.email);
  assert.equal(logs[0].correlationId, logs[1].correlationId);
});

for (const name of envNames.slice(1)) {
  test(`FormSubmit requires explicit ${name} opt-in; Resend remains available`, async (t) => {
    delete process.env[name];
    providers(t, json({ id: "resend-id" }));
    assert.equal((await POST(request())).status, 200);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /api.resend.com/);
  });
}

test("missing Resend key does not prevent primary success", async (t) => {
  delete process.env.RESEND_API_KEY;
  providers(t, json({ success: true }));
  assert.equal((await POST(request())).status, 200);
  assert.equal(calls.length, 1);
});

test("both providers reject", async (t) => {
  providers(t, json({ success: false }), json({}, 403));
  assert.equal((await POST(request())).status, 502);
  assert.equal(calls.length, 2);
});

test("no configuration fails without contacting providers", async () => {
  delete process.env.RESEND_API_KEY;
  delete process.env.FORMSUBMIT_PRIMARY_ENABLED;
  assert.equal((await POST(request())).status, 502);
  assert.equal(calls.length, 0);
});

test("invalid fields, malformed JSON and honeypot never contact providers", async () => {
  const invalid = await POST(request({ ...fixture, email: "invalid" }));
  assert.equal(invalid.status, 400);
  assert.ok((await invalid.json()).fieldErrors.email);
  assert.equal((await POST(new Request("https://example.com", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" }))).status, 400);
  assert.equal((await POST(request({ ...fixture, website: "spam" }))).status, 200);
  assert.equal(calls.length, 0);
});

test("sixth valid submission from an IP is locally rate limited", async (t) => {
  const ip = `limited-${++requestNumber}`;
  providers(t, ...Array.from({ length: 5 }, () => json({ success: true })));
  for (let i = 0; i < 5; i++) assert.equal((await POST(request(fixture, ip))).status, 200);
  assert.equal((await POST(request(fixture, ip))).status, 429);
  assert.equal(calls.length, 5);
});

for (const status of [408, 409, 500, 503]) {
  test(`ambiguous primary HTTP ${status} does not send a duplicate through fallback`, async (t) => {
    providers(t, json({}, status));
    const result = await POST(request());
    assert.equal(result.status, 502);
    assert.equal((await result.json()).code, "DELIVERY_UNCONFIRMED");
    assert.equal(calls.length, 1);
  });
}

for (const response of [() => new Response("<html>gateway</html>"), () => json({}), () => json(null), () => json({ success: "yes" })]) {
  test("malformed primary success is unconfirmed and skips fallback", async (t) => {
    providers(t, response());
    assert.equal((await (await POST(request())).json()).code, "DELIVERY_UNCONFIRMED");
    assert.equal(calls.length, 1);
  });
}

test("network failure is unconfirmed and does not retry", async (t) => {
  providers(t, () => { throw new Error("network failure with sensitive data"); });
  assert.equal((await (await POST(request())).json()).code, "DELIVERY_UNCONFIRMED");
  assert.equal(calls.length, 1);
});

for (const provider of ["resend", "formsubmit"]) {
  for (const phase of ["headers", "body"]) {
    test(`${provider} timeout during ${phase} is bounded and unconfirmed`, async (t) => {
      if (provider === "resend") delete process.env.FORMSUBMIT_PRIMARY_ENABLED;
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
      t.mock.timers.tick(8_000);
      const result = await operation;
      assert.equal(result.status, 502);
      assert.equal((await result.json()).code, "DELIVERY_UNCONFIRMED");
      assert.equal(calls.length, 1);
      assert.ok(calls[0].signal.aborted);
    });
  }
}

for (const data of [{ success: false }, { success: "false" }, { success: true, message: "This form needs activation" }]) {
  test(`FormSubmit rejection uses fallback: ${JSON.stringify(data)}`, async (t) => {
    providers(t, json(data), json({ id: "fallback-id" }));
    assert.equal((await POST(request())).status, 200);
    assert.equal(calls.length, 2);
  });
}

for (const response of [() => new Response("<html>error</html>"), () => json({}), () => json({}, 503)]) {
  test("malformed or failed Resend response never reports acceptance", async (t) => {
    providers(t, json({ success: false }), response());
    assert.equal((await POST(request())).status, 502);
    assert.equal(calls.length, 2);
  });
}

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
  class TestFormData { entries() { return Object.entries(fixture)[Symbol.iterator](); } }
  overrideGlobal(t, "FormData", TestFormData);
  overrideGlobal(t, "sessionStorage", { setItem: (key, value) => storage.set(key, value) });
  const { PrivateDiningEnquiryForm } = compile(resolve("components/private-dining-enquiry-form.tsx"), {
    react: { useState(initial) { const index = cursor++; if (!(index in states)) states[index] = initial; return [states[index], (value) => { states[index] = typeof value === "function" ? value(states[index]) : value; }]; } },
    "next/navigation": { useRouter: () => ({ push: (url) => navigation.push(url) }) },
    "@/components/private-dining-thank-you": storageKeys,
  });
  return { storage, navigation, render() { cursor = 0; return PrivateDiningEnquiryForm({ phone: "+44 20 3149 1016" }); } };
}
function elements(node) {
  if (!node || typeof node !== "object") return [];
  return [node, ...[node.props?.children].flat(Infinity).flatMap(elements)];
}
function words(node) { return typeof node === "string" ? node : node?.props ? [node.props.children].flat(Infinity).map(words).join("") : ""; }

for (const primaryFails of [false, true]) {
  test(`form redirects and hands conversion to thank-you after ${primaryFails ? "fallback" : "primary"} acceptance`, async (t) => {
    const harness = formHarness(t);
    const routeFetch = providers(t, ...(primaryFails ? [json({ success: "false" }), json({ id: "id" })] : [json({ success: "true" })]));
    t.mock.method(globalThis, "fetch", async (url, options) => {
      return url === "/api/private-dining-enquiry" ? POST(request(JSON.parse(options.body))) : routeFetch(url, options);
    });
    const tree = harness.render();
    await tree.props.onSubmit({ preventDefault() {}, currentTarget: {} });
    assert.deepEqual(harness.navigation, ["/private-dining/thank-you"]);
    assert.equal(harness.storage.get(storageKeys.ENQUIRY_SENT_FLAG), "1");
    assert.equal(harness.storage.get(storageKeys.ENQUIRY_FIRST_NAME), fixture.firstName);
    assert.ok(elements(harness.render()).find((element) => element.type === "fieldset").props.disabled);
  });
}

test("both failures retain form values, unlock fields and show retry and telephone", async (t) => {
  const harness = formHarness(t);
  let form = harness.render();
  elements(form).find((element) => element.type === "textarea").props.onChange({ target: { value: fixture.message } });
  t.mock.method(globalThis, "fetch", async () => json({ error: "Unavailable" }, 502));
  await form.props.onSubmit({ preventDefault() {}, currentTarget: {} });
  form = harness.render();
  assert.deepEqual(harness.navigation, []);
  assert.equal(harness.storage.size, 0);
  assert.equal(elements(form).find((element) => element.type === "textarea").props.value, fixture.message);
  assert.equal(elements(form).find((element) => element.type === "fieldset").props.disabled, false);
  assert.match(words(elements(form).find((element) => element.props?.role === "alert")), /try again.*\+44 20 3149 1016/i);
});

test("unconfirmed send asks customer to call before resubmitting", async (t) => {
  const harness = formHarness(t);
  t.mock.method(globalThis, "fetch", async () => json({ code: "DELIVERY_UNCONFIRMED" }, 502));
  await harness.render().props.onSubmit({ preventDefault() {}, currentTarget: {} });
  assert.match(words(elements(harness.render()).find((element) => element.props?.role === "alert")), /call us before resubmitting/i);
  assert.equal(harness.storage.size, 0);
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
