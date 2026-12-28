/** API + static-serving tests against a real server process. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const TOKEN = "test-admin-token";
let child;
let base;
let dataDir;

const validRequest = {
  kind: "newsletter",
  mobile: "09123456789",
  consent: true,
  page: "/index.html",
};

async function waitForHealth(url, attempts = 60) {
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
  dataDir = await mkdtemp(path.join(os.tmpdir(), "resane-data-"));
  const port = 21000 + Math.floor(Math.random() * 20000);
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", DATA_DIR: dataDir, ADMIN_TOKEN: TOKEN, TRUST_PROXY_HOPS: "0", APP_ENV: "test", SITE_URL: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  await waitForHealth(base);
});

after(async () => {
  child?.kill("SIGTERM");
  await new Promise((resolve) => child?.once("exit", resolve));
  await rm(dataDir, { recursive: true, force: true });
});

const post = (body, headers = {}) =>
  fetch(`${base}/api/requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("GET /api/health reports a healthy service", async () => {
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.status, "healthy");
});

test("static pages are served with strict security headers", async () => {
  const response = await fetch(`${base}/`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  const csp = response.headers.get("content-security-policy");
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.headers.get("strict-transport-security"), /max-age=/);
  const html = await response.text();
  assert.ok(html.includes("سامانه جشنواره"));
});

test("missing pages return 404.html and never leak the file system", async () => {
  const missing = await fetch(`${base}/this-page-does-not-exist`);
  assert.equal(missing.status, 404);
  assert.ok((await missing.text()).includes("این صفحه پیدا نشد"));

  const traversal = await fetch(`${base}/%2e%2e%2f%2e%2e%2fetc%2fpasswd`);
  assert.ok([400, 404].includes(traversal.status), `traversal returned ${traversal.status}`);

  const dataDir = await fetch(`${base}/data/requests.ndjson`);
  assert.equal(dataDir.status, 404);
});

test("a valid request is stored and gets a reference code", async () => {
  const response = await post(validRequest);
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.match(body.reference, /^RS-[A-Z0-9]{5}-[A-F0-9]{6}$/);
  const stored = await readFile(path.join(dataDir, "requests.ndjson"), "utf8");
  assert.ok(stored.includes("09123456789"), "mobile is stored for the secretariat");
});

test("mim-request stores the server-side estimate", async () => {
  const response = await post({
    kind: "mim-request",
    orgType: "school",
    orgName: "دبیرستان نمونه",
    city: "تهران",
    participants: "60",
    fullName: "علی رضایی",
    role: "معاون پرورشی",
    mobile: "۰۹۱۲۳۴۵۶۷۸۹",
    eventDate: "2030-05-01",
    startTime: "10:00",
    format: "in_person",
    venue: "خیابان آزادی، پلاک ۱۲",
    consent: true,
  });
  assert.equal(response.status, 201);
  const stored = (await readFile(path.join(dataDir, "requests.ndjson"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  const record = stored.find((item) => item.kind === "mim-request");
  assert.equal(record.estimate.base, 2_000_000);
  assert.equal(record.estimate.total, 4_700_000 - 1_880_000);
  assert.equal(record.data.mobile, "09123456789", "Persian digits are normalised server-side");
});

test("invalid payloads are rejected with Persian messages", async () => {
  assert.equal((await post({ kind: "newsletter", mobile: "123", consent: true })).status, 400);
  assert.equal((await post({ ...validRequest, consent: false })).status, 400);
  assert.equal((await post({ kind: "unknown-kind", mobile: "09123456789", consent: true })).status, 400);
  assert.equal((await post("{not json")).status, 400);
  assert.equal((await fetch(`${base}/api/requests`, { method: "POST", body: "a=b" })).status, 415);
  assert.equal(
    (await post({ kind: "mim-request", orgType: "school", format: "in_person", participants: 0, mobile: "09123456789", consent: true })).status,
    400,
  );
});

test("cross-origin submissions are refused", async () => {
  const response = await post(validRequest, { Origin: "https://evil.example" });
  assert.equal(response.status, 403);
});

test("unsupported methods are rejected with an Allow header", async () => {
  const response = await fetch(`${base}/api/requests`, { method: "DELETE" });
  assert.equal(response.status, 405);
  assert.ok(response.headers.get("allow").includes("GET"));
});

test("the admin listing requires a bearer token", async () => {
  assert.equal((await fetch(`${base}/api/requests`)).status, 401);
  assert.equal((await fetch(`${base}/api/requests`, { headers: { Authorization: "Bearer wrong" } })).status, 401);

  const response = await fetch(`${base}/api/requests?limit=10`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(body.count >= 1);
  assert.ok(Array.isArray(body.items));
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("rate limiting protects the endpoint", async () => {
  let sawTooMany = false;
  for (let i = 0; i < 15; i += 1) {
    const response = await post(validRequest);
    if (response.status === 429) {
      sawTooMany = true;
      assert.ok(response.headers.get("retry-after"));
      break;
    }
  }
  assert.ok(sawTooMany, "expected the rate limiter to trigger");
});

/* ------------------------------------------------------- static allow-list */

test("source, data, docs and dotfiles are never served", async () => {
  const probes = [
    "/server/index.mjs",
    "/server/lib/store.mjs",
    "/package.json",
    "/package-lock.json",
    "/.env.example",
    "/.git/config",
    "/docs/AUDIT.md",
    "/test/server.test.mjs",
    "/tools/build.mjs",
    "/deploy/Caddyfile",
    "/data/requests.ndjson",
    "/src/data/site.json",
    "/Dockerfile",
    "/legacy/site-v1/index.html",
  ];
  for (const probe of probes) {
    const response = await fetch(`${base}${probe}`);
    assert.equal(response.status, 404, `${probe} must not be reachable`);
    const body = await response.text();
    assert.ok(!body.includes("ADMIN_TOKEN"), `${probe} must not leak configuration`);
    assert.ok(!body.includes("root:"), `${probe} must not leak source code`);
  }
});

test("the public site and its assets are still served", async () => {
  for (const probe of ["/", "/index.html", "/festivals.html", "/assets/css/main.css", "/assets/images/favicon.svg", "/robots.txt", "/sitemap.xml"]) {
    const response = await fetch(`${base}${probe}`);
    assert.equal(response.status, 200, `${probe} must be served`);
  }
  const missing = await fetch(`${base}/no-such-page.html`);
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /<!doctype html>/i, "unknown pages get the styled 404 page");
});

test("path traversal and encoded tricks are refused", async () => {
  for (const probe of ["/../etc/passwd", "/assets/../../etc/passwd", "/assets/%2e%2e/%2e%2e/etc/passwd", "/assets/js/../../server/index.mjs"]) {
    const response = await fetch(`${base}${probe}`, { redirect: "manual" });
    assert.ok([400, 404].includes(response.status), `${probe} answered ${response.status}`);
  }
});

test("the runtime config is generated from the live environment", async () => {
  const response = await fetch(`${base}/assets/js/runtime-config.js`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(response.headers.get("content-type"), /javascript/);
  const body = await response.text();
  assert.match(body, /window\.RESANE_CONFIG/);
  assert.match(body, /"apiBase": "\/api"/);
  assert.match(body, /"festivalBaseUrl": ""/, "an empty FESTIVAL_BASE_URL must stay empty, not become a broken host");
});

test("health never discloses filesystem paths", async () => {
  const response = await fetch(`${base}/api/health`);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.storage, undefined);
  assert.ok(!JSON.stringify(body).includes("/tmp/"));
});
