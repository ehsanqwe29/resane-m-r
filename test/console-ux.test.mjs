/**
 * Static guarantees for the administrator console (no browser available here).
 *
 * These are contract checks on the shipped assets: Persian/RTL markup, Jalali
 * timestamps, explicit handling of network failures, expired sessions and
 * concurrent edits. Behaviour that needs a real browser (visual layout, touch
 * gestures) is listed as "not executed" in docs/QA-REPORT.md instead of being
 * claimed here.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (relative) => readFile(path.join(ROOT, relative), "utf8");

const [adminHtml, adminJs, css] = await Promise.all([
  read("admin.html"),
  read("assets/js/admin.js"),
  read("assets/css/main.css"),
]);

test("the console page is Persian and right-to-left", () => {
  assert.match(adminHtml, /<html[^>]+lang="fa"/);
  assert.match(adminHtml, /<html[^>]+dir="rtl"/);
  assert.match(adminHtml, /<h1[^>]*>[^<]*[\u0600-\u06FF]/, "the page heading is Persian");
  assert.match(adminHtml, /<title>[^<]*[\u0600-\u06FF]/, "the page title is Persian");
  assert.match(adminHtml, /data-console-login/);
  assert.match(adminHtml, /data-console-fallback/);
  assert.match(adminHtml, /aria-live="polite"/);
});

test("timestamps are rendered in the Persian calendar with the clock time", async () => {
  assert.match(adminJs, /formatJalaliDateTime/);
  assert.match(adminJs, /from "\.\/lib\/dates\.js"/);
  const dates = await read("assets/js/lib/dates.js");
  assert.match(dates, /fa-IR-u-ca-persian/);
  assert.match(dates, /Asia\/Tehran/);
  // The list column keeps the day only; history and audit show date + time.
  assert.match(adminJs, /detailRow\("زمان ثبت", formatJalaliDateTime/);
});

test("network failures and expired sessions have explicit Persian states", () => {
  assert.match(adminJs, /status === 0/, "an unreachable server must be handled explicitly");
  assert.match(adminJs, /ارتباط با سرور برقرار نشد/);
  assert.match(adminJs, /NETWORK_TIMEOUT_MS/, "a hanging request must time out");
  assert.match(adminJs, /window\.addEventListener\("offline"/);
  assert.match(adminJs, /window\.addEventListener\("online"/);
  // 401 always returns to the login card with a Persian notice.
  const unauthorized = adminJs.match(/status === 401\)\s*return showLogin\(/g) ?? [];
  assert.ok(unauthorized.length >= 3, "every fetch path must handle 401");
});

test("concurrent edits are detected instead of silently overwritten", () => {
  assert.match(adminJs, /expectedStatus: state\.detail\?\.record\?\.status/);
  assert.match(adminJs, /code === 409 \|\| code === 422/);
  assert.match(adminJs, /openDetail\(state\.selected\), loadRequests\(state\.page\)/);
  assert.match(adminJs, /auditPending/, "a committed change with a pending audit line is disclosed");
  assert.match(adminJs, /code === 503/);
});

test("the console never stores secrets or trusts injected markup", () => {
  assert.ok(!/localStorage|sessionStorage|document\.cookie/.test(adminJs), "no client-side persistence of sessions");
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(adminJs), "all values are rendered as text");
  assert.ok(!/csrf=/i.test(adminJs), "the CSRF token never travels in a URL");
  assert.match(adminJs, /x-csrf-token/);
  assert.ok(!/scrypt\$|ADMIN_TOKEN|SESSION_SECRET/.test(adminJs), "no secrets in the browser bundle");
});

test("mobile ergonomics and table hints are part of the shipped CSS", () => {
  assert.match(css, /\.table-hint/);
  assert.match(css, /min-height: 2\.75rem/, "touch targets grow on small screens");
  assert.match(css, /@media \(max-width: 47\.99rem\)/);
  assert.match(css, /\.table-wrap\s*\{[^}]*overflow-x: auto/s);
  assert.match(adminHtml, /جدول را برای دیدن همه ستون‌ها افقی بکشید/);
  assert.match(adminHtml, /data-console-updated/, "managers can see how fresh their view is");
});
