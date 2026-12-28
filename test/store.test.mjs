/**
 * Storage-layer tests: durability, concurrency, corruption tolerance, file
 * permissions, status history and the read-only filesystem failure mode.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile, chmod } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const dir = await mkdtemp(path.join(os.tmpdir(), "resane-store-"));
process.env.DATA_DIR = dir;

const store = await import("../server/lib/store.mjs");

const sample = (overrides = {}) => ({
  reference: overrides.reference ?? `RS-TEST-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
  kind: "newsletter",
  receivedAt: new Date().toISOString(),
  data: { mobile: "09123456789", fullName: "کاربر آزمایشی", city: "تهران" },
  ...overrides,
});

before(async () => {
  await rm(path.join(dir, "requests.ndjson"), { force: true });
  store.resetReferenceCache();
});

after(async () => {
  await chmod(dir, 0o750).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

test("concurrent submissions are serialised and all references are unique", async () => {
  const references = await Promise.all(
    Array.from({ length: 60 }, async () => {
      const reference = await store.createReference();
      await store.saveRequest(sample({ reference }));
      return reference;
    }),
  );
  assert.equal(new Set(references).size, 60, "references must be unique");
  const { items, corrupt } = await store.readAll(store.FILES.requests);
  assert.equal(corrupt, 0);
  assert.equal(items.length, 60, "every concurrent write must be stored");
  assert.equal(new Set(items.map((item) => item.reference)).size, 60);
});

test("stored data and directory permissions are restrictive", async () => {
  const file = await stat(store.FILES.requests);
  const folder = await stat(dir);
  assert.equal(file.mode & 0o777, 0o600, "requests file must be 0600");
  assert.equal(folder.mode & 0o007, 0, "the data directory must not be world-accessible");
  assert.equal(folder.mode & 0o070, 0, "the data directory must not be group-writable");
});

test("a damaged line does not break listing", async () => {
  await writeFile(store.FILES.requests, `${await readFile(store.FILES.requests, "utf8")}{broken json\n`, { mode: 0o600 });
  const { items, corrupt } = await store.readAll(store.FILES.requests);
  assert.equal(corrupt, 1, "the damaged line is counted");
  assert.ok(items.length >= 60, "valid records are still returned");
  const listed = await store.listRequests({ pageSize: 100 });
  assert.equal(listed.corrupt.requests, 1);
  assert.ok(listed.items.length > 0);
});

test("status changes are append-only events with an audit trail", async () => {
  const reference = "RS-AUDIT-0001";
  await store.saveRequest(sample({ reference }));

  const created = await store.getRequest(reference);
  assert.equal(created.record.status, "new");
  assert.equal(created.history.length, 0);

  await store.changeStatus({ reference, status: "reviewing", actor: "دبیرخانه", ip: "127.0.0.1" });
  const second = await store.changeStatus({ reference, status: "approved", actor: "دبیرخانه", ip: "127.0.0.1", note: "تأیید تلفنی" });
  assert.equal(second.event.from, "reviewing");
  assert.equal(second.record.status, "approved");

  const detail = await store.getRequest(reference);
  assert.equal(detail.record.status, "approved");
  assert.equal(detail.record.statusLabel, "تأیید شده");
  assert.equal(detail.history.length, 2, "history keeps every transition");

  const audit = await store.listAudit({ pageSize: 10 });
  const entry = audit.items.find((item) => item.reference === reference);
  assert.ok(entry, "status change must be audited");
  assert.equal(entry.action, "status_changed");
  assert.equal(entry.detail.to, "approved");

  // The original submission line is never rewritten.
  const raw = await readFile(store.FILES.requests, "utf8");
  assert.ok(raw.includes(`"reference":"${reference}"`));
});

test("invalid transitions are rejected with typed errors", async () => {
  const reference = "RS-AUDIT-0002";
  await store.saveRequest(sample({ reference }));

  await assert.rejects(() => store.changeStatus({ reference, status: "nonsense", actor: "x" }), (error) => error.status === 422 && error.code === "INVALID_STATUS");
  await assert.rejects(() => store.changeStatus({ reference, status: "rejected", actor: "x" }), (error) => error.status === 422 && error.code === "NOTE_REQUIRED");
  await assert.rejects(() => store.changeStatus({ reference, status: "new", actor: "x" }), (error) => error.status === 409 && error.code === "UNCHANGED");
  await assert.rejects(() => store.changeStatus({ reference: "RS-NOPE-9999", status: "reviewing", actor: "x" }), (error) => error.status === 404 && error.code === "NOT_FOUND");
  // new → completed is not a legal jump (a decision has to be recorded first)
  await assert.rejects(() => store.changeStatus({ reference, status: "completed", actor: "x" }), (error) => error.status === 422 && error.code === "INVALID_TRANSITION");
});

test("listing supports search, filters, status counts and pagination", async () => {
  await store.saveRequest(sample({ reference: "RS-FIND-0001", kind: "workshop-signup", data: { mobile: "09351234567", fullName: "زهرا محمدی", workshop: "عکاسی خبری" } }));
  await store.saveRequest(sample({ reference: "RS-FIND-0002", kind: "mim-request", data: { mobile: "09121112233", orgName: "دبیرستان نمونه", city: "اصفهان" } }));

  const byKind = await store.listRequests({ kind: "workshop-signup" });
  assert.ok(byKind.items.every((item) => item.kind === "workshop-signup"));
  assert.ok(byKind.items.some((item) => item.reference === "RS-FIND-0001"));

  const persianDigits = await store.listRequests({ q: "۰۹۳۵۱۲۳۴۵۶۷" });
  assert.equal(persianDigits.items.length, 1, "Persian digits must match stored ASCII digits");
  assert.equal(persianDigits.items[0].reference, "RS-FIND-0001");

  const byText = await store.listRequests({ q: "اصفهان" });
  assert.ok(byText.items.some((item) => item.reference === "RS-FIND-0002"));

  const byStatus = await store.listRequests({ status: "approved" });
  assert.ok(byStatus.items.some((item) => item.reference === "RS-AUDIT-0001"));
  assert.ok(byStatus.counts.approved >= 1);
  assert.equal(byStatus.counts.all, byStatus.counts.all);
  assert.equal(
    Object.entries(byStatus.counts).filter(([key]) => key !== "all").reduce((sum, [, value]) => sum + value, 0),
    byStatus.counts.all,
    "status counts must add up to the total",
  );

  const firstPage = await store.listRequests({ pageSize: 2, page: 1 });
  const secondPage = await store.listRequests({ pageSize: 2, page: 2 });
  assert.equal(firstPage.items.length, 2);
  assert.notEqual(firstPage.items[0].reference, secondPage.items[0]?.reference);
  assert.ok(firstPage.pages >= 2);

  const future = await store.listRequests({ from: "2999-01-01" });
  assert.equal(future.items.length, 0);
});

test("a non-writable data directory fails loudly instead of pretending success", async () => {
  const locked = await mkdtemp(path.join(os.tmpdir(), "resane-locked-"));
  await chmod(locked, 0o500);
  try {
    // Use the real module against the locked directory through a child process to
    // keep this test independent from the module-level DATA_DIR.
    const { spawnSync } = await import("node:child_process");
    const script = `
      process.env.DATA_DIR = ${JSON.stringify(locked)};
      const store = await import(${JSON.stringify(path.resolve(import.meta.dirname, "../server/lib/store.mjs"))});
      try {
        await store.appendRecord(store.FILES.requests, { reference: "RS-X" });
        console.log("UNEXPECTED_SUCCESS");
      } catch (error) {
        console.log("FAILED:" + error.code);
      }
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
    assert.match(result.stdout, /FAILED:EACCES|FAILED:EPERM|FAILED:EROFS/);
  } finally {
    await chmod(locked, 0o700);
    await rm(locked, { recursive: true, force: true });
  }
});
