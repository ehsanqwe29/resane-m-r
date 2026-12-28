/**
 * Journal recovery vs. in-flight status transactions.
 *
 * Every race in this file is driven by explicit gates/hooks (no sleeps):
 * `setJournalHooks` parks a transaction at a named point of its write path and
 * the test decides when it continues, while a recovery pass is requested at the
 * same moment. Each await on "everything finished" is wrapped in a deadline that
 * only exists to turn a deadlock into a fast failure instead of a hang, and every
 * gate is opened in a `finally` so a failing assertion can never strand a
 * transaction (and with it the coordinator).
 */
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, test } from "node:test";

const dir = await mkdtemp(path.join(os.tmpdir(), "resane-journal-race-"));
process.env.DATA_DIR = dir;
process.env.APP_ENV = "test";

const store = await import("../server/lib/store.mjs");

const ACTOR = "دبیرخانه آزمایشی";
let counter = 0;

const fresh = async () => {
  counter += 1;
  const reference = `RS-RC-${String(counter).padStart(4, "0")}`;
  await store.saveRequest({
    reference,
    kind: "newsletter",
    receivedAt: new Date().toISOString(),
    data: { mobile: "09120000000", fullName: "آزمون هم‌زمانی" },
  });
  return reference;
};

/**
 * A one-shot gate: `entered` resolves when the transaction reaches the hook,
 * `open()` releases it. Both are plain promises — no timers involved.
 */
function gate() {
  let open;
  const opened = new Promise((resolve) => {
    open = resolve;
  });
  let enter;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  return { opened, entered, enter, open };
}

/** Hang guard only — never used as synchronization. */
function deadline(promise, label, ms = 15_000) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`deadlock suspected: ${label} did not settle in ${ms}ms`)), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

const journalEntries = async () => (await store.readAll(store.FILES.journal)).items;
const eventEntries = async () => (await store.readAll(store.FILES.events)).items;
const auditEntries = async () => (await store.readAll(store.FILES.audit)).items;

const journalFor = async (predicate) => (await journalEntries()).filter(predicate);
const auditFor = async (txid) => (await auditEntries()).filter((entry) => entry.txid === txid);

/** True when a promise has not settled yet, checked without any delay. */
const isPending = async (promise) => (await Promise.race([promise.then(() => "settled"), Promise.resolve("pending")])) === "pending";

beforeEach(() => {
  store.setJournalHooks({});
});

after(async () => {
  store.setJournalHooks({});
  await chmod(store.FILES.audit, 0o600).catch(() => {});
  await chmod(store.FILES.events, 0o600).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

describe("recovery must not settle an active transaction", () => {
  test("recovery waits while the event of a running transaction is still missing", async () => {
    const reference = await fresh();
    const parked = gate();
    store.setJournalHooks({
      afterIntent: async () => {
        parked.enter();
        await parked.opened;
      },
    });

    const transaction = store.changeStatus({ reference, status: "reviewing", actor: ACTOR, note: "بررسی آغاز شد" });
    let recoveryPromise;
    let recovery;
    let result;
    try {
      await deadline(parked.entered, "transaction reaching its intent");

      // The intent is on disk, the event is not — the dangerous window.
      assert.equal(store.inFlightTransactions(), 1, "the transaction must be counted as in flight");
      const intents = await journalFor((entry) => entry.reference === reference && entry.phase === "intent");
      assert.equal(intents.length, 1, "the intent is durable");
      assert.equal((await eventEntries()).filter((entry) => entry.reference === reference).length, 0);

      recoveryPromise = store.recoverStatusJournal();
      // A recovery that inspected the journal right now would mark this intent "aborted".
      assert.ok(await isPending(recoveryPromise), "recovery must block while a transaction holds the shared slot");
    } finally {
      parked.open();
    }

    result = await deadline(transaction, "transaction completion");
    recovery = await deadline(recoveryPromise, "recovery completion");

    assert.equal(recovery.aborted, 0, "a committed transaction must never be aborted");
    const phases = (await journalFor((entry) => entry.txid === result.event.txid)).map((entry) => entry.phase);
    assert.deepEqual(phases, ["intent", "done"]);
    assert.equal((await auditFor(result.event.txid)).length, 1, "the transaction wrote its own audit line");
    assert.equal((await store.getRequest(reference)).record.status, "reviewing");
  });

  test("recovery waits while the audit of a committed transaction is being written", async () => {
    const reference = await fresh();
    const parked = gate();
    store.setJournalHooks({
      afterEvent: async () => {
        parked.enter();
        await parked.opened;
      },
    });

    const transaction = store.changeStatus({ reference, status: "follow_up", actor: ACTOR, note: "پیگیری تلفنی" });
    let recoveryPromise;
    try {
      await deadline(parked.entered, "transaction reaching its committed event");
      recoveryPromise = store.recoverStatusJournal();
      assert.ok(
        await isPending(recoveryPromise),
        "recovery must not run between the commit point and the audit line",
      );
    } finally {
      parked.open();
    }

    const result = await deadline(transaction, "transaction completion");
    const recovery = await deadline(recoveryPromise, "recovery completion");

    assert.equal(result.auditPending, false);
    assert.equal(recovery.repaired, 0, "the transaction finished its own audit; nothing to repair");
    assert.equal((await auditFor(result.event.txid)).length, 1);
    assert.equal((await store.getRequest(reference)).record.status, "follow_up");
  });

  test("two concurrent recovery passes both wait for the transaction and settle once", async () => {
    const reference = await fresh();
    const parked = gate();
    store.setJournalHooks({
      afterIntent: async () => {
        parked.enter();
        await parked.opened;
      },
    });

    const transaction = store.changeStatus({ reference, status: "reviewing", actor: ACTOR, note: "بررسی آغاز شد" });
    let first;
    let second;
    try {
      await deadline(parked.entered, "transaction reaching its intent");
      first = store.recoverStatusJournal();
      second = store.recoverStatusJournal();
      assert.ok(await isPending(first), "the first recovery waits for the in-flight transaction");
      assert.ok(await isPending(second), "recovery passes are serialised behind the transaction");
    } finally {
      parked.open();
    }

    const result = await deadline(transaction, "transaction completion");
    const [a, b] = await deadline(Promise.all([first, second]), "both recovery passes");

    assert.equal(a.aborted + b.aborted, 0, "neither recovery pass may abort a committed transaction");
    assert.equal((await auditFor(result.event.txid)).length, 1, "the audit line exists exactly once");
    const phases = (await journalFor((entry) => entry.txid === result.event.txid)).map((entry) => entry.phase);
    assert.deepEqual(phases, ["intent", "done"]);
  });

  test("a failing audit write stays pending while recovery is requested and repairs once", async () => {
    const reference = await fresh();
    await store.recordAudit({ action: "seed", actor: ACTOR }); // ensure the file exists
    await chmod(store.FILES.audit, 0o444);

    let result;
    try {
      result = await store.changeStatus({ reference, status: "reviewing", actor: ACTOR, note: "بررسی آغاز شد" });
      const failingPass = await store.recoverStatusJournal();
      assert.ok(failingPass.pending >= 1, "the transaction is still open");
      assert.ok(failingPass.failed >= 1, "recovery must report the failure instead of pretending");
      assert.equal(failingPass.repaired, 0);
      assert.equal((await auditFor(result.event.txid)).length, 0);
    } finally {
      await chmod(store.FILES.audit, 0o600);
    }

    assert.equal(result.auditPending, true);

    const repaired = await store.recoverStatusJournal();
    assert.ok(repaired.repaired >= 1, "a failed recovery must succeed on a later attempt");
    assert.equal((await auditFor(result.event.txid)).length, 1, "exactly one audit line");

    const again = await store.recoverStatusJournal();
    assert.equal(again.repaired, 0);
    assert.equal((await auditFor(result.event.txid)).length, 1, "replays never duplicate the audit trail");
  });
});

describe("interrupted transactions", () => {
  test("interrupted before the event commit: aborted, status untouched, never audited", async () => {
    const reference = await fresh();
    store.setJournalHooks({
      afterIntent: () => {
        throw new Error("simulated crash before commit");
      },
    });

    await assert.rejects(
      () => store.changeStatus({ reference, status: "approved", actor: ACTOR }),
      /simulated crash before commit/,
    );

    const recovery = await store.recoverStatusJournal();
    assert.ok(recovery.aborted >= 1, "the dead intent must be marked aborted");

    const detail = await store.getRequest(reference);
    assert.equal(detail.record.status, "new", "no status change may be visible");
    assert.equal(detail.history.length, 0);

    const [intent] = await journalFor((entry) => entry.reference === reference && entry.phase === "intent");
    assert.ok(intent, "the intent itself stays in the journal for traceability");
    const phases = (await journalFor((entry) => entry.txid === intent.txid)).map((entry) => entry.phase);
    assert.deepEqual(phases, ["intent", "aborted"]);
    assert.equal((await auditFor(intent.txid)).length, 0, "an uncommitted change must never be audited");
  });

  test("interrupted after the event commit: repaired exactly once, never aborted", async () => {
    const reference = await fresh();
    store.setJournalHooks({
      afterEvent: () => {
        throw new Error("simulated crash after commit");
      },
    });

    await assert.rejects(
      () => store.changeStatus({ reference, status: "reviewing", actor: ACTOR, note: "بررسی آغاز شد" }),
      /simulated crash after commit/,
    );

    // The event is the commit point: the status is already the truth on disk.
    assert.equal((await store.getRequest(reference)).record.status, "reviewing");
    const [event] = (await eventEntries()).filter((entry) => entry.reference === reference);
    assert.ok(event?.txid, "the committed event carries its transaction id");
    assert.equal((await auditFor(event.txid)).length, 0, "the audit line is missing before recovery");

    const first = await store.recoverStatusJournal();
    assert.ok(first.repaired >= 1);
    assert.equal((await auditFor(event.txid)).length, 1);

    for (let attempt = 0; attempt < 3; attempt += 1) await store.recoverStatusJournal();
    assert.equal((await auditFor(event.txid)).length, 1, "repeated recovery must not duplicate the audit line");

    const phases = (await journalFor((entry) => entry.txid === event.txid)).map((entry) => entry.phase);
    assert.deepEqual(phases, ["intent", "done"]);
    assert.ok(
      !(await journalEntries()).some((entry) => entry.txid === event.txid && entry.phase === "aborted"),
      "a committed transaction must never be marked aborted",
    );
  });
});

describe("concurrent status changes", () => {
  test("two simultaneous changes of one reference: exactly one wins", async () => {
    const reference = await fresh();
    const results = await deadline(
      Promise.allSettled([
        store.changeStatus({ reference, status: "approved", actor: ACTOR, expectedStatus: "new" }),
        store.changeStatus({ reference, status: "rejected", actor: ACTOR, note: "رد شد", expectedStatus: "new" }),
      ]),
      "competing changes",
    );

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1, "only one decision may be applied");
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, "STALE", "the loser sees a stale-decision error");

    const detail = await store.getRequest(reference);
    assert.equal(detail.history.length, 1, "history holds exactly one decision");
    assert.equal(detail.record.status, fulfilled[0].value.record.status);

    const events = (await eventEntries()).filter((entry) => entry.reference === reference);
    assert.equal(events.length, 1);
    assert.equal((await auditFor(events[0].txid)).length, 1);
  });

  test("different references still run in parallel while another transaction is parked", async () => {
    const slowReference = await fresh();
    const fastReference = await fresh();
    const parked = gate();

    // Park only the first transaction that reaches the hook; the second must pass.
    let parkedOnce = false;
    store.setJournalHooks({
      afterIntent: async () => {
        if (parkedOnce) return;
        parkedOnce = true;
        parked.enter();
        await parked.opened;
      },
    });

    const slow = store.changeStatus({ reference: slowReference, status: "reviewing", actor: ACTOR, note: "بررسی" });
    let fast;
    try {
      await deadline(parked.entered, "first transaction parked");
      // A second reference must not be blocked by the parked one (shared slot).
      fast = await deadline(
        store.changeStatus({ reference: fastReference, status: "follow_up", actor: ACTOR, note: "پیگیری" }),
        "independent request",
      );
      assert.equal(fast.record.status, "follow_up");
      assert.equal((await auditFor(fast.event.txid)).length, 1);
    } finally {
      parked.open();
    }

    await deadline(slow, "parked transaction");
    assert.equal((await store.getRequest(slowReference)).record.status, "reviewing");
  });

  test("recovery requested while two changes wait on the same reference still settles", async () => {
    const reference = await fresh();
    const settled = await deadline(
      Promise.allSettled([
        store.changeStatus({ reference, status: "reviewing", actor: ACTOR, note: "بررسی", expectedStatus: "new" }),
        store.changeStatus({ reference, status: "approved", actor: ACTOR, note: "تأیید", expectedStatus: "new" }),
        store.recoverStatusJournal(),
        store.changeStatus({ reference, status: "follow_up", actor: ACTOR, note: "پیگیری", expectedStatus: "new" }),
      ]),
      "same-reference contention with recovery",
    );

    // Exactly one status decision wins; the others are rejected by the policy or
    // by the optimistic check — never by a deadlock or an aborted journal entry.
    const applied = settled.filter((result) => result.status === "fulfilled" && result.value?.event).length;
    assert.equal(applied, 1, "one decision is applied");
    for (const failure of settled.filter((result) => result.status === "rejected")) {
      assert.ok(
        ["UNCHANGED", "INVALID_TRANSITION", "STALE"].includes(failure.reason.code),
        `unexpected failure: ${failure.reason.code}`,
      );
    }

    const events = (await eventEntries()).filter((entry) => entry.reference === reference);
    assert.equal(events.length, 1);
    const journal = await journalEntries();
    assert.equal(journal.filter((entry) => entry.txid === events[0].txid && entry.phase === "aborted").length, 0);
    assert.equal((await auditFor(events[0].txid)).length, 1);
  });

  test("recovery and status changes interleave without deadlock or false aborts", async () => {
    const references = await Promise.all(Array.from({ length: 8 }, () => fresh()));

    const changes = references.map((reference, index) =>
      store.changeStatus({
        reference,
        status: index % 2 === 0 ? "reviewing" : "follow_up",
        actor: ACTOR,
        note: "اجرای هم‌زمان",
      }),
    );
    const recoveries = Array.from({ length: 4 }, () => store.recoverStatusJournal());

    const settled = await deadline(Promise.allSettled([...changes, ...recoveries]), "mixed storm");
    const failed = settled.filter((result) => result.status === "rejected");
    assert.equal(failed.length, 0, `no operation may fail: ${failed.map((f) => f.reason?.message).join(", ")}`);

    const events = await eventEntries();
    const journal = await journalEntries();
    const audit = await auditEntries();

    for (const event of events) {
      assert.equal(
        journal.filter((entry) => entry.txid === event.txid && entry.phase === "done").length,
        1,
        "every committed transaction must finish with exactly one done marker",
      );
      assert.equal(
        journal.filter((entry) => entry.txid === event.txid && entry.phase === "aborted").length,
        0,
        "no committed transaction may be aborted",
      );
      assert.equal(audit.filter((entry) => entry.txid === event.txid).length, 1, "exactly one audit line per event");
    }

    // Every request created by this file is still there (nothing is ever discarded),
    // and each of the eight references ended in the status its change requested.
    const list = await store.listRequests({ pageSize: 100 });
    assert.equal(list.counts.all, counter, "no request may be lost");
    for (const [index, reference] of references.entries()) {
      const detail = await store.getRequest(reference);
      assert.equal(detail.record.status, index % 2 === 0 ? "reviewing" : "follow_up");
      assert.equal(detail.history.length, 1, "one decision per request");
    }
    assert.equal(store.inFlightTransactions(), 0, "the coordinator must be idle again");
  });
});
