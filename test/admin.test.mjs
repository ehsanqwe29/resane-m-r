/**
 * Administrator console tests against a real server process: session login,
 * cookie flags, CSRF enforcement, authorisation boundaries, the read-only
 * automation token, request management, filters, pagination and audit trail.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { hashPassword } from "../server/lib/security.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const PASSWORD = "correct horse battery staple";
const TOKEN = "read-only-automation-token";

let child;
let base;
let dataDir;
let cookie = "";
let csrf = "";

async function waitForHealth(url, attempts = 80) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch(`${url}/api/health`);
      if (response.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("server did not start");
}

before(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "resane-admin-"));
  const hash = await hashPassword(PASSWORD);
  const port = 23000 + Math.floor(Math.random() * 20000);
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: dataDir,
      ADMIN_PASSWORD_HASH: hash,
      ADMIN_NAME: "دبیرخانه آزمایشی",
      ADMIN_TOKEN: TOKEN,
      TRUST_PROXY_HOPS: "0",
      APP_ENV: "test",
      SITE_URL: "",
      COOKIE_SECURE: "false",
      SESSION_SECRET: "test-session-secret-0123456789abcdef",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForHealth(base);
});

after(async () => {
  child?.kill("SIGTERM");
  await new Promise((resolve) => child?.once("exit", resolve));
  await rm(dataDir, { recursive: true, force: true });
});

const login = (password) =>
  fetch(`${base}/api/admin/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });

const adminFetch = (pathname, { method = "GET", body, token, csrfToken, withCookie = true } = {}) => {
  const headers = { "Content-Type": "application/json" };
  if (withCookie && cookie) headers.Cookie = cookie;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (csrfToken !== undefined) headers["x-csrf-token"] = csrfToken;
  return fetch(`${base}${pathname}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
};

const seed = (kind, extra) =>
  fetch(`${base}/api/requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, consent: true, ...extra }),
  });

describe("administrator session", () => {
  test("rejects a wrong password without leaking whether the account exists", async () => {
    const response = await login("wrong-password");
    assert.equal(response.status, 401);
    const payload = await response.json();
    assert.equal(payload.ok, false);
    assert.match(payload.error, /گذرواژه/);
    assert.equal(response.headers.get("set-cookie"), null, "no cookie on failure");
  });

  test("issues a hardened session cookie and a CSRF token", async () => {
    const response = await login(PASSWORD);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.ok, true);
    assert.ok(payload.csrf.length >= 20);
    assert.equal(payload.actor, "دبیرخانه آزمایشی");
    assert.equal(payload.statuses.reviewing, "در حال بررسی");

    const setCookie = response.headers.get("set-cookie");
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Path=\//);
    assert.ok(!/Secure/.test(setCookie), "COOKIE_SECURE=false must not send the Secure flag over http");

    cookie = setCookie.split(";")[0];
    csrf = payload.csrf;
    assert.ok(cookie.startsWith("resane_admin="));
  });

  test("exposes the current session but not the password or token", async () => {
    const response = await adminFetch("/api/admin/session");
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.csrf, csrf);
    assert.equal(payload.readOnly, false);
    assert.equal(payload.actor, "دبیرخانه آزمایشی");
    const raw = JSON.stringify(payload);
    assert.ok(!raw.includes(PASSWORD));
    assert.ok(!raw.includes(TOKEN));
  });

  test("rejects a forged cookie signature", async () => {
    const forged = cookie.replace(/resane_admin=([^.]+)\./, "resane_admin=$1.aaaa");
    const response = await fetch(`${base}/api/admin/session`, { headers: { Cookie: forged } });
    assert.equal(response.status, 401);
  });

  test("rate-limits password guessing", async () => {
    let last = 0;
    for (let i = 0; i < 4; i += 1) {
      const response = await login("still-wrong");
      last = response.status;
      if (last === 429) break;
    }
    assert.equal(last, 429, "repeated failures must be throttled");
    const limited = await login(PASSWORD);
    assert.equal(limited.status, 429, "the limiter also applies to a correct password while locked");
  });
});

describe("authorisation boundaries", () => {
  test("unauthenticated listing is refused", async () => {
    const response = await adminFetch("/api/admin/requests", { withCookie: false });
    assert.equal(response.status, 401);
  });

  test("a bad token is refused", async () => {
    const response = await adminFetch("/api/admin/requests", { token: "nope", withCookie: false });
    assert.equal(response.status, 401);
  });

  test("the automation token may read but never write", async () => {
    const list = await adminFetch("/api/admin/requests", { token: TOKEN, withCookie: false });
    assert.equal(list.status, 200);
    const session = await adminFetch("/api/admin/session", { token: TOKEN, withCookie: false });
    const payload = await session.json();
    assert.equal(payload.readOnly, true);

    const write = await adminFetch("/api/admin/requests/RS-ANY-0001", { method: "PATCH", token: TOKEN, withCookie: false, body: { status: "approved" } });
    assert.equal(write.status, 403, "privilege escalation through the token must fail");

    const audit = await adminFetch("/api/admin/audit", { token: TOKEN, withCookie: false });
    assert.equal(audit.status, 403, "the audit trail is session-only");
  });

  test("unknown admin routes 404 and API is never served as a file", async () => {
    const response = await adminFetch("/api/admin/whatever");
    assert.equal(response.status, 404);
  });
});

const references = [];

describe("request management", () => {

  test("seeded public submissions appear in the inbox", async () => {
    const seeds = [
      await seed("newsletter", { mobile: "09120000001" }),
      await seed("workshop-signup", { mobile: "09120000002", fullName: "سارا رضایی", workshop: "عکاسی خبری" }),
      await seed("mim-request", {
        mobile: "09120000003",
        orgName: "دبیرستان شهید بهشتی",
        city: "تهران",
        orgType: "school",
        participants: "60",
        fullName: "محمد احمدی",
        role: "معاون",
        eventDate: "2999-05-01",
        startTime: "10:00",
        format: "in_person",
        venue: "خیابان آزادی پلاک ۱۲",
      }),
    ];
    for (const response of seeds) {
      assert.equal(response.status, 201);
      references.push((await response.json()).reference);
    }

    const list = await adminFetch("/api/admin/requests?pageSize=50");
    assert.equal(list.status, 200);
    const payload = await list.json();
    assert.ok(payload.total >= 3);
    assert.equal(payload.counts.new, payload.total);
    const found = payload.items.find((item) => item.reference === references[2]);
    assert.ok(found, "the mim request must be listed");
    assert.equal(found.statusLabel, "جدید");
    assert.ok(found.estimate.total > 0, "the server-side tariff estimate is stored");
    assert.equal(found.estimate.discountRate, 0.4, "the school subsidy must be applied server-side");
  });

  test("filters by kind, status, free text and Persian digits", async () => {
    const byKind = await (await adminFetch("/api/admin/requests?kind=workshop-signup&pageSize=50")).json();
    assert.ok(byKind.items.every((item) => item.kind === "workshop-signup"));
    assert.ok(byKind.items.some((item) => item.reference === references[1]));

    const bySearch = await (await adminFetch(`/api/admin/requests?q=${encodeURIComponent("دبیرستان شهید")}`)).json();
    assert.ok(bySearch.items.some((item) => item.reference === references[2]));

    const byDigits = await (await adminFetch(`/api/admin/requests?q=${encodeURIComponent("۰۹۱۲۰۰۰۰۰۰۲")}`)).json();
    assert.equal(byDigits.items.length, 1);
    assert.equal(byDigits.items[0].reference, references[1]);

    const byStatus = await (await adminFetch("/api/admin/requests?status=approved")).json();
    assert.equal(byStatus.items.length, 0);

    const invalidStatus = await adminFetch("/api/admin/requests?status=whatever");
    assert.equal(invalidStatus.status, 422);
  });

  test("paginates without losing or repeating records", async () => {
    const first = await (await adminFetch("/api/admin/requests?pageSize=1&page=1")).json();
    const second = await (await adminFetch("/api/admin/requests?pageSize=1&page=2")).json();
    assert.equal(first.items.length, 1);
    assert.equal(second.items.length, 1);
    assert.notEqual(first.items[0].reference, second.items[0].reference);
    assert.ok(first.pages >= 2);
    assert.equal(first.pageSize, 1);
  });

  test("status changes require the session CSRF token", async () => {
    const reference = references[0];
    const missing = await adminFetch(`/api/admin/requests/${reference}`, { method: "PATCH", body: { status: "reviewing" } });
    assert.equal(missing.status, 403);

    const wrong = await adminFetch(`/api/admin/requests/${reference}`, { method: "PATCH", csrfToken: "x".repeat(24), body: { status: "reviewing" } });
    assert.equal(wrong.status, 403);

    const ok = await adminFetch(`/api/admin/requests/${reference}`, {
      method: "PATCH",
      csrfToken: csrf,
      body: { status: "reviewing", note: "در حال بررسی تلفنی" },
    });
    assert.equal(ok.status, 200);
    const payload = await ok.json();
    assert.equal(payload.record.status, "reviewing");
    assert.equal(payload.history.length, 1);
    assert.equal(payload.history[0].actor, "دبیرخانه آزمایشی");
  });

  test("rejects invalid transitions with clear server errors", async () => {
    const reference = references[0];
    const invalid = await adminFetch(`/api/admin/requests/${reference}`, { method: "PATCH", csrfToken: csrf, body: { status: "teleported" } });
    assert.equal(invalid.status, 422);

    const noNote = await adminFetch(`/api/admin/requests/${reference}`, { method: "PATCH", csrfToken: csrf, body: { status: "rejected" } });
    assert.equal(noNote.status, 422);

    const same = await adminFetch(`/api/admin/requests/${reference}`, { method: "PATCH", csrfToken: csrf, body: { status: "reviewing" } });
    assert.equal(same.status, 409);

    const unknown = await adminFetch("/api/admin/requests/RS-NOPE-9999", { method: "PATCH", csrfToken: csrf, body: { status: "approved" } });
    assert.equal(unknown.status, 404);

    const detail = await adminFetch("/api/admin/requests/RS-NOPE-9999");
    assert.equal(detail.status, 404);
  });

  test("status counts follow the transitions", async () => {
    const payload = await (await adminFetch("/api/admin/requests?pageSize=50")).json();
    assert.ok(payload.counts.reviewing >= 1);
    assert.equal(payload.counts.new, payload.counts.all - payload.counts.reviewing);
  });

  test("the audit trail records the login and the status change", async () => {
    const response = await adminFetch("/api/admin/audit?pageSize=50");
    assert.equal(response.status, 200);
    const payload = await response.json();
    const actions = payload.items.map((item) => item.action);
    assert.ok(actions.includes("login"));
    assert.ok(actions.includes("status_changed"));
    assert.ok(actions.includes("login_failed"));
    const change = payload.items.find((item) => item.action === "status_changed");
    assert.equal(change.actor, "دبیرخانه آزمایشی");
    assert.ok(!JSON.stringify(payload).includes("09120000001"), "the audit trail must not store phone numbers");
  });
});

/* ------------------------------------------- transition policy over HTTP */

describe("status workflow over the API", () => {
  test("an illegal jump is refused with a machine-readable code", async () => {
    const reference = references[1];
    const response = await fetch(`${base}/api/admin/requests/${reference}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, "x-csrf-token": csrf },
      body: JSON.stringify({ status: "completed" }),
    });
    assert.equal(response.status, 422);
    assert.equal(response.headers.get("x-transition-error"), "INVALID_TRANSITION");
    const payload = await response.json();
    assert.match(payload.error, /مجاز نیست/);

    const detail = await (await adminFetch(`/api/admin/requests/${reference}`)).json();
    assert.deepEqual(detail.record.allowedTransitions, ["reviewing", "follow_up", "approved", "rejected"]);
    assert.equal(detail.record.terminal, false);
  });

  test("notes shorter than three characters are refused by the API, not just by the console", async () => {
    const created = await seed("newsletter", { mobile: "09120000009" });
    assert.equal(created.status, 201);
    const { reference } = await created.json();

    const patch = (body) =>
      fetch(`${base}/api/admin/requests/${reference}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie, "x-csrf-token": csrf },
        body: JSON.stringify(body),
      });

    for (const status of ["rejected", "follow_up"]) {
      const shortNote = await patch({ status, note: "اب" });
      assert.equal(shortNote.status, 422, `${status} needs a real note`);
      assert.equal(shortNote.headers.get("x-transition-error"), "NOTE_TOO_SHORT");
      assert.match((await shortNote.json()).error, /۳ نویسه/);
    }

    // Whitespace padding must not turn a two-letter note into a valid one.
    const padded = await patch({ status: "follow_up", note: "   اب   " });
    assert.equal(padded.status, 422);
    assert.equal(padded.headers.get("x-transition-error"), "NOTE_TOO_SHORT");

    const blank = await patch({ status: "rejected", note: "     " });
    assert.equal(blank.status, 422);
    assert.equal(blank.headers.get("x-transition-error"), "NOTE_REQUIRED");

    const accepted = await patch({ status: "follow_up", note: "پیگیری" });
    assert.equal(accepted.status, 200);
    const acceptedBody = await accepted.json();
    assert.equal(acceptedBody.auditPending, false, "a healthy write finishes its audit inline");
    assert.equal(acceptedBody.record.status, "follow_up");

    const rejected = await patch({ status: "rejected", note: "رد شد" });
    assert.equal(rejected.status, 200);

    const reopenTooShort = await patch({ status: "reviewing", reopen: true, note: "اب", expectedStatus: "rejected" });
    assert.equal(reopenTooShort.status, 422);
    assert.equal(reopenTooShort.headers.get("x-transition-error"), "NOTE_TOO_SHORT");

    const reopened = await patch({ status: "reviewing", reopen: true, note: "بازگشایی", expectedStatus: "rejected" });
    assert.equal(reopened.status, 200);
    const reopenedBody = await reopened.json();
    assert.equal(reopenedBody.history.at(-1).action, "reopened");
    assert.equal(reopenedBody.record.status, "reviewing");

    // None of the refused attempts may leave an audit line behind.
    const audit = await (await adminFetch("/api/admin/audit?pageSize=200")).json();
    const forReference = audit.items.filter((item) => item.reference === reference);
    assert.equal(forReference.filter((item) => item.action === "status_changed").length, 2);
    assert.equal(forReference.filter((item) => item.action === "status_reopened").length, 1);
    assert.ok(forReference.every((item) => item.detail?.note === null || String(item.detail.note).length >= 3));
  });

  test("a stale decision is rejected and the newer status survives", async () => {
    const reference = references[1];
    const fresh = await (await adminFetch(`/api/admin/requests/${reference}`)).json();
    const current = fresh.record.status;

    const moved = await fetch(`${base}/api/admin/requests/${reference}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, "x-csrf-token": csrf },
      body: JSON.stringify({ status: "reviewing", expectedStatus: current }),
    });
    assert.equal(moved.status, 200);
    assert.equal((await moved.json()).record.status, "reviewing");

    const stale = await fetch(`${base}/api/admin/requests/${reference}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, "x-csrf-token": csrf },
      body: JSON.stringify({ status: "approved", expectedStatus: current }),
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.headers.get("x-transition-error"), "STALE");

    const detail = await (await adminFetch(`/api/admin/requests/${reference}`)).json();
    assert.equal(detail.record.status, "reviewing", "the stale decision must not be applied");
  });

  test("a terminal request needs an explicit, noted reopen", async () => {
    const reference = references[1];
    // reviewing → rejected (terminal)
    const rejected = await fetch(`${base}/api/admin/requests/${reference}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, "x-csrf-token": csrf },
      body: JSON.stringify({ status: "rejected", note: "شرایط برگزاری فراهم نشد", expectedStatus: "reviewing" }),
    });
    assert.equal(rejected.status, 200);
    const afterReject = await rejected.json();
    assert.equal(afterReject.record.status, "rejected");
    assert.equal(afterReject.record.terminal, true);
    assert.deepEqual(afterReject.record.allowedTransitions, []);

    const plainChange = await fetch(`${base}/api/admin/requests/${reference}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, "x-csrf-token": csrf },
      body: JSON.stringify({ status: "reviewing", note: "بدون بازگشایی", expectedStatus: "rejected" }),
    });
    assert.equal(plainChange.status, 409);
    assert.equal(plainChange.headers.get("x-transition-error"), "TERMINAL");

    const reopenWithoutNote = await fetch(`${base}/api/admin/requests/${reference}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, "x-csrf-token": csrf },
      body: JSON.stringify({ status: "reviewing", reopen: true, expectedStatus: "rejected" }),
    });
    assert.equal(reopenWithoutNote.status, 422);
    assert.equal(reopenWithoutNote.headers.get("x-transition-error"), "NOTE_REQUIRED");

    const reopened = await fetch(`${base}/api/admin/requests/${reference}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie, "x-csrf-token": csrf },
      body: JSON.stringify({ status: "reviewing", reopen: true, note: "درخواست تجدیدنظر دبیرخانه", expectedStatus: "rejected" }),
    });
    assert.equal(reopened.status, 200);
    const payload = await reopened.json();
    assert.equal(payload.record.status, "reviewing");
    assert.equal(payload.history.at(-1).action, "reopened");
    assert.equal(payload.history.at(-1).from, "rejected");

    const audit = await (await adminFetch("/api/admin/audit?pageSize=50")).json();
    assert.ok(audit.items.some((item) => item.action === "status_reopened" && item.reference === reference));
  });

  test("the automation token still cannot change a status", async () => {
    const response = await adminFetch(`/api/admin/requests/${references[1]}`, {
      method: "PATCH",
      token: TOKEN,
      withCookie: false,
      body: { status: "approved" },
    });
    assert.equal(response.status, 403);
  });
});

/* ---------------------------------------------------- hardened environments */

async function startServer(extraEnv, seed) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "resane-env-"));
  // Optional pre-boot hook: writes files into the data directory of the *fresh*
  // server, which is how the startup-recovery test simulates a crash.
  if (seed) await seed(directory);
  const port = 25000 + Math.floor(Math.random() * 12000);
  const child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: directory,
      ADMIN_PASSWORD_HASH: await hashPassword(PASSWORD),
      ADMIN_NAME: "دبیرخانه",
      SESSION_SECRET: "a".repeat(48),
      TRUST_PROXY_HOPS: "0",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  // stdout carries the structured JSON log (startup recovery events included).
  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  // Registered immediately so an early exit (fail-fast configuration) is never missed.
  const exited = new Promise((resolve) => child.once("exit", (code) => resolve(code ?? 1)));
  const url = `http://127.0.0.1:${port}`;
  if (!extraEnv.EXPECT_FAILURE) await waitForHealth(url).catch(() => {});
  return {
    base: url,
    dataDir: directory,
    child,
    stderr: () => stderr,
    stdout: () => stdout,
    async waitForExit() {
      return child.exitCode !== null ? child.exitCode : exited;
    },
    async stop() {
      if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
      await rm(directory, { recursive: true, force: true });
    },
  };
}

describe("cookie hardening", () => {
  test("staging over https issues a Secure, HttpOnly, SameSite=Strict cookie", async () => {
    const server = await startServer({
      APP_ENV: "staging",
      SITE_URL: "https://stage.example.test",
      FESTIVAL_BASE_URL: "https://festival.stage.example.test",
    });
    try {
      const response = await fetch(`${server.base}/api/admin/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: PASSWORD }),
      });
      assert.equal(response.status, 200);
      const setCookie = response.headers.get("set-cookie");
      assert.match(setCookie, /HttpOnly/);
      assert.match(setCookie, /SameSite=Strict/);
      assert.match(setCookie, /Secure/);
      assert.match(setCookie, /Path=\//);
      assert.ok(!/Domain=/i.test(setCookie), "the session cookie must stay host-only");
      const body = await response.json();
      assert.ok(!JSON.stringify(body).includes("scrypt$"), "the password hash must never leave the server");
      assert.ok(!JSON.stringify(body).includes("a".repeat(48)), "the signing secret must never leave the server");
    } finally {
      await server.stop();
    }
  });

  test("staging without https refuses to start", async () => {
    const server = await startServer({ APP_ENV: "staging", SITE_URL: "http://stage.example.test", EXPECT_FAILURE: "1" });
    const code = await server.waitForExit();
    assert.equal(code, 1, "the process must fail fast");
    assert.match(server.stderr(), /SITE_URL|COOKIE_SECURE/i);
    await server.stop();
  });

  test("staging without a strong SESSION_SECRET refuses to start", async () => {
    const server = await startServer({ APP_ENV: "production", SITE_URL: "https://example.test", SESSION_SECRET: "short", EXPECT_FAILURE: "1" });
    const code = await server.waitForExit();
    assert.equal(code, 1);
    assert.match(server.stderr(), /SESSION_SECRET/);
    await server.stop();
  });

  test("development over http still works and warns instead of failing", async () => {
    const server = await startServer({ APP_ENV: "development", SITE_URL: "", SESSION_SECRET: "" });
    const health = await fetch(`${server.base}/api/health`);
    assert.equal(health.status, 200);
    const login = await fetch(`${server.base}/api/admin/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: PASSWORD }),
    });
    assert.equal(login.status, 200);
    assert.ok(!/Secure/.test(login.headers.get("set-cookie")), "development may run without Secure over http");
    await server.stop();
  });
});

describe("session lifetime and proxy trust", () => {
  test("an expired session is rejected", async () => {
    const server = await startServer({
      APP_ENV: "development",
      SITE_URL: "",
      SESSION_SECRET: "",
      SESSION_TTL_MINUTES: "0.02",
      SESSION_IDLE_MINUTES: "60",
      TRUST_PROXY_HOPS: "1",
    });
    try {
      const login = await fetch(`${server.base}/api/admin/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: PASSWORD }),
      });
      const cookieValue = login.headers.get("set-cookie").split(";")[0];
      const alive = await fetch(`${server.base}/api/admin/session`, { headers: { Cookie: cookieValue } });
      assert.equal(alive.status, 200);

      await new Promise((resolve) => setTimeout(resolve, 1600));
      const expired = await fetch(`${server.base}/api/admin/session`, { headers: { Cookie: cookieValue } });
      assert.equal(expired.status, 401, "sessions must expire on the server");

      // With TRUST_PROXY_HOPS=1 the right-most X-Forwarded-For entry is used.
      await fetch(`${server.base}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.9" },
        body: JSON.stringify({ kind: "newsletter", mobile: "09123334444", consent: true }),
      });
      const relogin = await fetch(`${server.base}/api/admin/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: PASSWORD }),
      });
      const fresh = (await relogin.headers.get("set-cookie")).split(";")[0];
      const list = await fetch(`${server.base}/api/admin/requests?pageSize=5`, { headers: { Cookie: fresh } });
      const payload = await list.json();
      assert.equal(payload.items[0].ip, "203.0.113.9");
    } finally {
      await server.stop();
    }
  });

  test("with TRUST_PROXY_HOPS=0 a forged X-Forwarded-For is ignored", async () => {
    await fetch(`${base}/api/requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.7" },
      body: JSON.stringify({ kind: "newsletter", mobile: "09125556666", consent: true }),
    });
    const payload = await (await adminFetch("/api/admin/requests?pageSize=1")).json();
    assert.equal(payload.items[0].ip, "127.0.0.1");
  });
});

/* --------------------------------------------- audit durability over HTTP */

describe("audit durability over HTTP", () => {
  test("a failed audit write answers with the committed status and repairs itself", async () => {
    const server = await startServer({ APP_ENV: "test" });
    const auditFile = path.join(server.dataDir, "audit.ndjson");
    try {
      const login = await fetch(`${server.base}/api/admin/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: PASSWORD }),
      });
      assert.equal(login.status, 200);
      const cookieValue = login.headers.get("set-cookie").split(";")[0];
      const { csrf: token } = await login.json();

      const created = await fetch(`${server.base}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "newsletter", mobile: "09127778899", consent: true }),
      });
      assert.equal(created.status, 201);
      const { reference } = await created.json();
      const auditReady = await readFile(auditFile, "utf8");
      assert.ok(auditReady.includes("login"), "the login audit line exists before the fault");

      // Fault injection: the audit file becomes read-only while events stay writable.
      await chmod(auditFile, 0o444);
      let response;
      let body;
      try {
        response = await fetch(`${server.base}/api/admin/requests/${reference}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: cookieValue, "x-csrf-token": token },
          body: JSON.stringify({ status: "reviewing", note: "بررسی آزمایشی" }),
        });
        body = await response.json();
      } finally {
        await chmod(auditFile, 0o600);
      }

      assert.equal(response.status, 200, "the committed change must not be reported as a failure");
      assert.equal(body.auditPending, true, "the pending audit line must be disclosed");
      assert.equal(body.record.status, "reviewing");

      const detail = await (await fetch(`${server.base}/api/admin/requests/${reference}`, {
        headers: { Cookie: cookieValue },
      })).json();
      assert.equal(detail.record.status, "reviewing", "the status survives a server restart by design");

      // Reading the audit trail replays the journal and completes the missing line.
      const audit = await (await fetch(`${server.base}/api/admin/audit?pageSize=100`, {
        headers: { Cookie: cookieValue },
      })).json();
      const lines = audit.items.filter((item) => item.reference === reference && item.action === "status_changed");
      assert.equal(lines.length, 1, "exactly one audit line is written by the replay");
      assert.equal(lines[0].detail.to, "reviewing");
      assert.equal(lines[0].actor, "دبیرخانه");

      const second = await (await fetch(`${server.base}/api/admin/audit?pageSize=100`, {
        headers: { Cookie: cookieValue },
      })).json();
      assert.equal(
        second.items.filter((item) => item.reference === reference).length,
        1,
        "a second replay must not duplicate anything",
      );

      // Now the event log itself fails: nothing may be reported as changed.
      const eventsFile = path.join(server.dataDir, "status-events.ndjson");
      await chmod(eventsFile, 0o444);
      let failure;
      let failureBody;
      try {
        failure = await fetch(`${server.base}/api/admin/requests/${reference}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: cookieValue, "x-csrf-token": token },
          body: JSON.stringify({ status: "approved", note: "تأیید آزمایشی" }),
        });
        failureBody = await failure.json();
      } finally {
        await chmod(eventsFile, 0o600);
      }
      assert.equal(failure.status, 503);
      assert.equal(failure.headers.get("x-transition-error"), "STORE_WRITE_FAILED");
      assert.match(failureBody.error, /هیچ تغییری ثبت نشد/);

      const afterFailure = await (await fetch(`${server.base}/api/admin/requests/${reference}`, {
        headers: { Cookie: cookieValue },
      })).json();
      assert.equal(afterFailure.record.status, "reviewing", "a failed write must not change the status");
      assert.equal(afterFailure.history.length, 1);
    } finally {
      await server.stop();
    }
  });
});

/* ------------------------------------------- recovery at startup (real boot) */

describe("startup recovery", () => {
  test("a crash between commit and audit is repaired before the server accepts work", async () => {
    const reference = "RS-RC-STRT-01";
    const txid = "f00dbabe00000001";
    const at = new Date().toISOString();

    const server = await startServer({ APP_ENV: "test" }, async (directory) => {
      // Exactly the state a crash leaves behind: intent + committed event, no audit.
      await writeFile(
        path.join(directory, "requests.ndjson"),
        `${JSON.stringify({
          reference,
          kind: "newsletter",
          receivedAt: at,
          data: { mobile: "09120000777", fullName: "آزمون بازیابی" },
        })}\n`,
      );
      await writeFile(
        path.join(directory, "status-journal.ndjson"),
        `${JSON.stringify({
          txid,
          phase: "intent",
          at,
          reference,
          action: "transition",
          from: "new",
          to: "reviewing",
          note: "پیش از خطا",
          actor: "دبیرخانه",
          ip: null,
        })}\n`,
      );
      await writeFile(
        path.join(directory, "status-events.ndjson"),
        `${JSON.stringify({
          reference,
          action: "transition",
          status: "reviewing",
          from: "new",
          note: "پیش از خطا",
          actor: "دبیرخانه",
          ip: null,
          at,
          txid,
        })}\n`,
      );
    });

    try {
      const health = await fetch(`${server.base}/api/health`);
      assert.equal(health.status, 200);

      // The repair happens before listen(), so this is already the recovered state.
      assert.match(server.stdout(), /status_journal_recovered/, "the boot log reports the recovery");

      const auditFile = await readFile(path.join(server.dataDir, "audit.ndjson"), "utf8").catch(() => "");
      const lines = auditFile
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.txid === txid);
      assert.equal(lines.length, 1, "the audit line is written exactly once at boot");
      assert.equal(lines[0].action, "status_changed");
      assert.equal(lines[0].detail.to, "reviewing");

      const journal = (await readFile(path.join(server.dataDir, "status-journal.ndjson"), "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.txid === txid)
        .map((entry) => entry.phase);
      assert.deepEqual(journal, ["intent", "done"], "the transaction is closed, not aborted");

      // And the API agrees with what is on disk.
      const login = await fetch(`${server.base}/api/admin/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: PASSWORD }),
      });
      const cookieValue = login.headers.get("set-cookie").split(";")[0];
      const detail = await (await fetch(`${server.base}/api/admin/requests/${reference}`, {
        headers: { Cookie: cookieValue },
      })).json();
      assert.equal(detail.record.status, "reviewing");
      assert.equal(detail.history.length, 1, "history stays append-only through recovery");
    } finally {
      await server.stop();
    }
  });
});

/* The shared cookie is destroyed here, so this suite must stay last. */
describe("logout", () => {
  test("logout invalidates the session server-side (runs last: it ends the shared session)", async () => {
    const response = await adminFetch("/api/admin/session", { method: "DELETE", csrfToken: csrf });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("set-cookie") ?? "", /resane_admin=;.*Max-Age=0/);

    const after = await adminFetch("/api/admin/session");
    assert.equal(after.status, 401, "the cookie must no longer be accepted");
});
});
