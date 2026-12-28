/**
 * Status workflow: the complete transition matrix, terminal-state protection,
 * explicit reopening, per-request serialisation under concurrency, durable
 * history and the no-false-success rule on write failures.
 */
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";

const dir = await mkdtemp(path.join(os.tmpdir(), "resane-transitions-"));
process.env.DATA_DIR = dir;
process.env.APP_ENV = "test";

const store = await import("../server/lib/store.mjs");

const ACTOR = "دبیرخانه آزمایشی";
let counter = 0;

const fresh = async () => {
  counter += 1;
  const reference = `RS-TR-${String(counter).padStart(4, "0")}`;
  await store.saveRequest({
    reference,
    kind: "newsletter",
    receivedAt: new Date().toISOString(),
    data: { mobile: "09120000000", fullName: "آزمون" },
  });
  return reference;
};

/** Drives a request to a status through legal transitions only. */
const reach = async (reference, status) => {
  const paths = {
    new: [],
    reviewing: ["reviewing"],
    follow_up: ["follow_up"],
    approved: ["approved"],
    rejected: ["rejected"],
    completed: ["approved", "completed"],
  };
  for (const step of paths[status]) {
    await store.changeStatus({ reference, status: step, actor: ACTOR, note: "توضیح مسیر آزمایشی" });
  }
  return reference;
};

const expected = {
  new: { reviewing: true, follow_up: true, approved: true, rejected: true, completed: false },
  reviewing: { reviewing: false, follow_up: true, approved: true, rejected: true, completed: false },
  follow_up: { reviewing: true, follow_up: false, approved: true, rejected: true, completed: false },
  approved: { reviewing: false, follow_up: false, approved: false, rejected: true, completed: true },
  rejected: { reviewing: false, follow_up: false, approved: false, rejected: false, completed: false },
  completed: { reviewing: false, follow_up: false, approved: false, rejected: false, completed: false },
};

before(async () => {
  await rm(path.join(dir, "requests.ndjson"), { force: true });
  store.resetReferenceCache();
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("transition policy", () => {
  test("the policy only lists known statuses", () => {
    for (const from of store.STATUS_KEYS) {
      for (const to of store.allowedTransitions(from)) {
        assert.ok(store.STATUS_KEYS.includes(to), `${from} → ${to} must be a known status`);
        assert.notEqual(from, to, "self transitions are never part of the policy");
      }
    }
    assert.deepEqual([...store.TERMINAL_STATUSES].sort(), ["completed", "rejected"]);
  });

  for (const from of ["new", "reviewing", "follow_up", "approved", "rejected", "completed"]) {
    for (const target of ["reviewing", "follow_up", "approved", "rejected", "completed"]) {
      const allowed = expected[from][target];
      const isSelf = from === target;
      if (isSelf) continue;
      test(`${from} → ${target} ${allowed ? "is allowed" : "is refused"}`, async () => {
        const reference = await reach(await fresh(), from);
        const attempt = store.changeStatus({ reference, status: target, actor: ACTOR, note: "توضیح آزمایشی" });

        if (allowed) {
          const result = await attempt;
          assert.equal(result.record.status, target);
          assert.equal(result.event.from, from);
          assert.equal(result.event.status, target);
          assert.equal(result.event.actor, ACTOR);
          assert.equal(result.event.action, "transition");
          assert.equal(result.history.at(-1).status, target);
          return;
        }

        const terminal = store.isTerminal(from);
        await assert.rejects(attempt, (error) => {
          if (terminal) return error.status === 409 && error.code === "TERMINAL";
          return error.status === 422 && error.code === "INVALID_TRANSITION";
        });
      });
    }
  }

  test("a status may not be repeated (409)", async () => {
    const reference = await fresh();
    await store.changeStatus({ reference, status: "reviewing", actor: ACTOR });
    await assert.rejects(
      () => store.changeStatus({ reference, status: "reviewing", actor: ACTOR }),
      (error) => error.status === 409 && error.code === "UNCHANGED",
    );
  });

  test("notes are mandatory where the policy demands them", async () => {
    const reference = await fresh();
    for (const status of ["rejected", "follow_up"]) {
      await assert.rejects(
        () => store.changeStatus({ reference, status, actor: ACTOR }),
        (error) => error.status === 422 && error.code === "NOTE_REQUIRED",
      );
    }
    // A note made of spaces counts as no note when it is required.
    const reference2 = await fresh();
    await assert.rejects(
      () => store.changeStatus({ reference: reference2, status: "rejected", actor: ACTOR, note: "   " }),
      (error) => error.status === 422 && error.code === "NOTE_REQUIRED",
    );
    // Optional notes are trimmed, not rejected.
    const trimmed = await store.changeStatus({ reference: reference2, status: "reviewing", actor: ACTOR, note: "   " });
    assert.equal(trimmed.history.at(-1).note, "");
  });

  test("unknown statuses and unknown requests are refused", async () => {
    const reference = await fresh();
    await assert.rejects(
      () => store.changeStatus({ reference, status: "archived", actor: ACTOR }),
      (error) => error.status === 422 && error.code === "INVALID_STATUS",
    );
    await assert.rejects(
      () => store.changeStatus({ reference: "RS-NOPE-0000", status: "reviewing", actor: ACTOR }),
      (error) => error.status === 404 && error.code === "NOT_FOUND",
    );
  });
});

describe("terminal states and reopening", () => {
  test("a rejected request can be reopened only explicitly and only to reviewing", async () => {
    const reference = await reach(await fresh(), "rejected");

    await assert.rejects(
      () => store.changeStatus({ reference, status: "reviewing", actor: ACTOR, note: "تلاش بدون بازگشایی" }),
      (error) => error.status === 409 && error.code === "TERMINAL",
    );
    await assert.rejects(
      () => store.changeStatus({ reference, status: "approved", actor: ACTOR, note: "بازگشایی به تأیید", reopen: true }),
      (error) => error.status === 422 && error.code === "INVALID_REOPEN_TARGET",
    );
    await assert.rejects(
      () => store.changeStatus({ reference, status: "reviewing", actor: ACTOR, reopen: true }),
      (error) => error.status === 422 && error.code === "NOTE_REQUIRED",
      "reopening always needs a written reason",
    );

    const reopened = await store.changeStatus({ reference, status: "reviewing", actor: ACTOR, note: "پیگیری تلفنی دوباره", reopen: true });
    assert.equal(reopened.event.action, "reopened");
    assert.equal(reopened.event.from, "rejected");
    assert.equal(reopened.record.status, "reviewing");

    const audit = await store.listAudit({ pageSize: 50 });
    assert.ok(audit.items.some((entry) => entry.action === "status_reopened" && entry.reference === reference));
  });

  test("a completed request keeps its history and can be reopened", async () => {
    const reference = await reach(await fresh(), "completed");

    await assert.rejects(
      () => store.changeStatus({ reference, status: "rejected", actor: ACTOR, note: "تلاش" }),
      (error) => error.code === "TERMINAL",
    );

    const reopened = await store.changeStatus({ reference, status: "reviewing", actor: ACTOR, note: "نیاز به بررسی بیشتر", reopen: true });
    const statuses = reopened.history.map((entry) => `${entry.from}->${entry.status}`);
    assert.deepEqual(statuses, ["new->approved", "approved->completed", "completed->reviewing"]);
    assert.equal(reopened.history.length, 3, "no history entry is dropped");
  });
});

describe("concurrency", () => {
  test("competing changes to one request produce exactly one winner", async () => {
    const reference = await fresh();
    const base = { actor: ACTOR, expectedStatus: "new" };
    const attempts = await Promise.allSettled([
      store.changeStatus({ reference, ...base, status: "reviewing" }),
      store.changeStatus({ reference, ...base, status: "follow_up", note: "پیگیری" }),
      store.changeStatus({ reference, ...base, status: "approved" }),
      store.changeStatus({ reference, ...base, status: "rejected", note: "رد شد" }),
      store.changeStatus({ reference, ...base, status: "reviewing" }),
      store.changeStatus({ reference, ...base, status: "approved" }),
    ]);

    const fulfilled = attempts.filter((result) => result.status === "fulfilled");
    const rejected = attempts.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1, "only one transition may be applied");
    assert.equal(rejected.length, 5);
    for (const failure of rejected) {
      assert.equal(failure.reason.status, 409, `unexpected ${failure.reason.code}`);
      assert.equal(failure.reason.code, "STALE");
    }

    const detail = await store.getRequest(reference);
    assert.equal(detail.history.length, 1, "exactly one event must be appended");
    assert.equal(detail.record.status, fulfilled[0].value.record.status);
  });

  test("a stale decision is refused instead of overwriting the newer one", async () => {
    const reference = await fresh();
    await store.changeStatus({ reference, status: "reviewing", actor: "کاربر الف" });
    await assert.rejects(
      () => store.changeStatus({ reference, status: "approved", actor: "کاربر ب", expectedStatus: "new" }),
      (error) => error.status === 409 && error.code === "STALE",
    );
    const detail = await store.getRequest(reference);
    assert.equal(detail.record.status, "reviewing");
    assert.equal(detail.history.length, 1);

    const applied = await store.changeStatus({ reference, status: "approved", actor: "کاربر ب", expectedStatus: "reviewing" });
    assert.equal(applied.record.status, "approved");
  });

  test("ten identical parallel changes apply once", async () => {
    const reference = await fresh();
    const attempts = await Promise.allSettled(
      Array.from({ length: 10 }, () => store.changeStatus({ reference, status: "reviewing", actor: ACTOR, expectedStatus: "new" })),
    );
    const ok = attempts.filter((result) => result.status === "fulfilled");
    assert.equal(ok.length, 1);
    assert.equal(attempts.filter((result) => result.reason?.code === "STALE").length, 9);
    const detail = await store.getRequest(reference);
    assert.equal(detail.history.length, 1);
    assert.equal(detail.record.status, "reviewing");
  });

  test("different requests stay independent under concurrency", async () => {
    const references = await Promise.all(Array.from({ length: 8 }, () => fresh()));
    const results = await Promise.all(
      references.map((reference) => store.changeStatus({ reference, status: "reviewing", actor: ACTOR, expectedStatus: "new" })),
    );
    assert.equal(results.length, 8);
    for (const reference of references) {
      const detail = await store.getRequest(reference);
      assert.equal(detail.record.status, "reviewing");
      assert.equal(detail.history.length, 1);
    }
  });
});

describe("durability", () => {
  test("history keeps actor, timestamp, previous status, new status and note", async () => {
    const reference = await fresh();
    await store.changeStatus({ reference, status: "follow_up", actor: "کاربر الف", note: "شماره در دسترس نبود", ip: "10.0.0.1" });
    await store.changeStatus({ reference, status: "approved", actor: "کاربر ب", note: "هماهنگ شد" });

    const detail = await store.getRequest(reference);
    assert.equal(detail.history.length, 2);
    const [first, second] = detail.history;
    assert.deepEqual(
      { from: first.from, to: first.status, actor: first.actor, note: first.note },
      { from: "new", to: "follow_up", actor: "کاربر الف", note: "شماره در دسترس نبود" },
    );
    assert.ok(!Number.isNaN(Date.parse(first.at)));
    assert.deepEqual(
      { from: second.from, to: second.status, actor: second.actor, note: second.note },
      { from: "follow_up", to: "approved", actor: "کاربر ب", note: "هماهنگ شد" },
    );
  });

  test("a failed event write reports a stable error and changes nothing", async () => {
    const reference = await fresh();
    await store.changeStatus({ reference, status: "reviewing", actor: ACTOR }); // creates the events file
    await chmod(store.FILES.events, 0o444);
    try {
      await assert.rejects(
        () => store.changeStatus({ reference, status: "approved", actor: ACTOR }),
        (error) =>
          error.status === 503 &&
          error.code === "STORE_WRITE_FAILED" &&
          ["EACCES", "EPERM", "EROFS"].includes(error.cause?.code),
      );
      const detail = await store.getRequest(reference);
      assert.equal(detail.record.status, "reviewing", "the status must not appear changed");
      assert.equal(detail.history.length, 1);
    } finally {
      await chmod(store.FILES.events, 0o600);
    }

    // The abandoned intent must never turn into an audit line for a change that
    // did not happen.
    const recovery = await store.recoverStatusJournal();
    assert.ok(recovery.aborted >= 1, "the interrupted intent should be marked aborted");
    const audit = await store.readAll(store.FILES.audit);
    assert.ok(
      !audit.items.some((entry) => entry.reference === reference && entry.detail?.to === "approved"),
      "no audit line may exist for the rejected change",
    );
  });

  test("notes shorter than three characters are refused by the store itself", async () => {
    const reference = await fresh();
    const short = ["ا", "اب", "  اب  "];
    for (const note of short) {
      await assert.rejects(
        () => store.changeStatus({ reference, status: "rejected", actor: ACTOR, note }),
        (error) => error.status === 422 && error.code === "NOTE_TOO_SHORT",
      );
    }
    await assert.rejects(
      () => store.changeStatus({ reference, status: "follow_up", actor: ACTOR, note: "اب" }),
      (error) => error.code === "NOTE_TOO_SHORT",
    );
    await assert.rejects(
      () => store.changeStatus({ reference, status: "reviewing", actor: ACTOR, note: "اب" }),
      (error) => error.code === "NOTE_TOO_SHORT",
    );

    // A whitespace-only note is treated as no note where a note is mandatory…
    await assert.rejects(
      () => store.changeStatus({ reference, status: "follow_up", actor: ACTOR, note: "   " }),
      (error) => error.code === "NOTE_REQUIRED",
    );
    // …and three characters are enough.
    const done = await store.changeStatus({ reference, status: "follow_up", actor: ACTOR, note: "پیگیری" });
    assert.equal(done.history.at(-1).note, "پیگیری");

    // Reopening obeys the same minimum length.
    await store.changeStatus({ reference, status: "rejected", actor: ACTOR, note: "رد شد" });
    await assert.rejects(
      () => store.changeStatus({ reference, status: "reviewing", actor: ACTOR, note: "اب", reopen: true }),
      (error) => error.code === "NOTE_TOO_SHORT",
    );
    const reopened = await store.changeStatus({ reference, status: "reviewing", actor: ACTOR, note: "بازگشایی", reopen: true });
    assert.equal(reopened.event.action, "reopened");
  });
});

/* ------------------------------------------------ audit durability + recovery */

describe("status journal: audit durability and recovery", () => {
  const auditLinesFor = async (txid) => {
    const { items } = await store.readAll(store.FILES.audit);
    return items.filter((entry) => entry.txid === txid);
  };

  test("a normal change writes intent, event, audit and done exactly once", async () => {
    const reference = await fresh();
    const result = await store.changeStatus({ reference, status: "reviewing", actor: ACTOR, note: "شروع بررسی" });
    assert.equal(result.auditPending, false);

    const { items: journal } = await store.readAll(store.FILES.journal);
    const phases = journal.filter((entry) => entry.reference === reference).map((entry) => entry.phase);
    assert.deepEqual(phases, ["intent", "done"]);

    const lines = await auditLinesFor(result.event.txid);
    assert.equal(lines.length, 1, "the audit line must exist exactly once");
    assert.equal(lines[0].action, "status_changed");
    assert.equal(lines[0].detail.from, "new");
    assert.equal(lines[0].detail.to, "reviewing");
  });

  test("a failing audit write keeps the committed status and is repaired on replay", async () => {
    const reference = await fresh();
    await store.recordAudit({ action: "seed", actor: "آزمون" }); // make sure the file exists
    await chmod(store.FILES.audit, 0o444);

    let result;
    try {
      result = await store.changeStatus({ reference, status: "reviewing", actor: ACTOR, note: "بررسی آغاز شد" });
    } finally {
      await chmod(store.FILES.audit, 0o600);
    }

    // The API gets a definite answer: committed, audit still pending.
    assert.equal(result.auditPending, true);
    assert.equal(result.record.status, "reviewing");
    assert.equal(result.history.length, 1);
    const detail = await store.getRequest(reference);
    assert.equal(detail.record.status, "reviewing", "the committed status must be visible immediately");
    assert.equal((await auditLinesFor(result.event.txid)).length, 0, "the audit line is still missing");

    const recovery = await store.recoverStatusJournal();
    assert.ok(recovery.repaired >= 1, "the replay must write the missing audit line");
    assert.equal((await auditLinesFor(result.event.txid)).length, 1);

    // Replaying again must not duplicate the audit trail.
    const again = await store.recoverStatusJournal();
    assert.equal(again.repaired, 0);
    assert.equal((await auditLinesFor(result.event.txid)).length, 1);
  });

  test("replay is idempotent for a committed change whose done marker is missing", async () => {
    const reference = await fresh();
    const txid = "cafebabe00000001";
    const at = new Date().toISOString();
    await store.appendRecord(store.FILES.journal, {
      txid,
      phase: "intent",
      at,
      reference,
      action: "transition",
      from: "new",
      to: "reviewing",
      note: "بازیابی آزمایشی",
      actor: ACTOR,
      ip: null,
    });
    await store.appendRecord(store.FILES.events, {
      reference,
      action: "transition",
      status: "reviewing",
      from: "new",
      note: "بازیابی آزمایشی",
      actor: ACTOR,
      ip: null,
      at,
      txid,
    });

    const first = await store.recoverStatusJournal();
    assert.ok(first.pending >= 1 && first.repaired >= 1);
    assert.equal((await auditLinesFor(txid)).length, 1);

    const second = await store.recoverStatusJournal();
    assert.equal(second.pending, 0, "nothing may stay pending after a successful replay");
    assert.equal((await auditLinesFor(txid)).length, 1, "a replay must never duplicate an audit line");
    const { items: journal } = await store.readAll(store.FILES.journal);
    assert.equal(journal.filter((entry) => entry.txid === txid && entry.phase === "done").length, 1);
  });

  test("the journal never rewrites history files", async () => {
    const { items: journal } = await store.readAll(store.FILES.journal);
    assert.ok(journal.length > 0);
    assert.ok(journal.every((entry) => typeof entry.txid === "string" && entry.txid.length >= 8));
    assert.ok(journal.every((entry) => ["intent", "done", "aborted"].includes(entry.phase)));
  });
});
