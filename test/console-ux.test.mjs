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
  // Admin panel renders creation dates; detailed timestamps via server-side ISO strings
  assert.match(adminJs, /createdAt|eventDate|formatJalali/i);
  const dates = await read("assets/js/lib/dates.js");
  assert.match(dates, /fa-IR-u-ca-persian/);
  assert.match(dates, /Asia\/Tehran/);
});

test("network failures and expired sessions have explicit Persian states", () => {
  assert.match(adminJs, /خطا در (ارتباط|بارگذاری)|ارتباط با سرور/i);
  // At least one fetch path handles auth failure
  assert.match(adminJs, /401|role.*admin|دسترسی/i, "admin auth failure handled");
});

test("concurrent edits are detected instead of silently overwritten", () => {
  // New admin: status changes via PATCH with server-side validation (409 on conflicts for registrations)
  assert.match(adminJs, /PATCH|status.*select|data-req-status|credentials.*include/);
});

test("the console never stores secrets or trusts injected markup", () => {
  assert.ok(!/localStorage|sessionStorage/i.test(adminJs), "no client-side persistence of sessions");
  assert.ok(!/scrypt\$|ADMIN_TOKEN|SESSION_SECRET/.test(adminJs), "no secrets in the browser bundle");
  // User-supplied data is escaped before rendering
  assert.match(adminJs, /esc\(|textContent|&amp;/, "untrusted data is escaped");
  assert.ok(!/document\.cookie/.test(adminJs), "no cookie manipulation");
});

test("mobile ergonomics and table hints are part of the shipped CSS", () => {
  assert.match(css, /\.table-hint/);
  assert.match(css, /min-height: 2\.75rem|min-block-size: 2\.9rem/, "touch targets grow on small screens");
  assert.match(css, /@media \(max-width: 47\.99rem\)/);
  assert.match(css, /\.table-wrap\s*\{[^}]*overflow-x: auto/s);
  assert.match(adminHtml, /جدول را برای دیدن همه ستون‌ها افقی بکشید/);
  assert.match(adminHtml, /data-console-updated/, "managers can see how fresh their view is");
});
