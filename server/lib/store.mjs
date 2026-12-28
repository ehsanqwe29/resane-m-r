/**
 * Append-only request store.
 *
 * Design decisions
 * - Three NDJSON files: submissions, status events, audit trail. Every write is
 *   serialised through an in-process queue, appended with `O_APPEND` and
 *   `datasync`-ed before the API answers 201 — the response never claims success
 *   before the record is durably on disk.
 * - Status changes are events, never in-place edits, so history is recoverable
 *   and a corrupted line cannot destroy earlier data.
 * - Reading tolerates damaged lines (they are counted and skipped) instead of
 *   failing the whole listing.
 * - A status change touches two files (the event log and the audit trail). Two
 *   separate appends can never be truly atomic on a filesystem, so the change is
 *   wrapped in a small write-ahead journal (`status-journal.ndjson`):
 *
 *       intent → event (commit point) → audit → done
 *
 *   The event append is the commit point: once it is on disk the new status is
 *   the truth and the API reports exactly that status. If the audit append then
 *   fails, the API answers 200 with `auditPending: true` (never a made-up state)
 *   and `recoverStatusJournal()` finishes the audit entry later — from the
 *   journal only, keyed by `txid`, so a replay can never duplicate it. If the
 *   event append fails, the intent is marked `aborted` on recovery and no audit
 *   line is ever written for a change that did not happen.
 * - Transactions and the recovery pass are coordinated by one FIFO reader/writer
 *   lock: a transaction holds a shared slot for its whole write path, recovery
 *   needs the exclusive slot. Recovery therefore never sees a live transaction as
 *   an abandoned one (see "transaction coordinator" below).
 * - One writer process per DATA_DIR is assumed; the queue makes concurrent
 *   requests inside that process safe. See docs/QA-REPORT.md.
 */
import { mkdir, open, readFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { DATA_DIR } from "./config.mjs";
import { digits } from "./http.mjs";

export const STATUSES = {
  new: "جدید",
  reviewing: "در حال بررسی",
  follow_up: "نیازمند پیگیری",
  approved: "تأیید شده",
  rejected: "رد شده",
  completed: "تکمیل شده",
};

export const STATUS_KEYS = Object.keys(STATUSES);

/**
 * Transition policy (server-side authority; the console only renders it).
 *
 *   new        → reviewing | follow_up | approved | rejected
 *   reviewing  → follow_up | approved | rejected
 *   follow_up  → reviewing | approved | rejected
 *   approved   → completed | rejected
 *   rejected   → (terminal)
 *   completed  → (terminal)
 *
 * Backward moves (e.g. approved → reviewing) are deliberately not allowed: once a
 * decision is recorded it stays in the history. A terminal request can only be
 * reopened through the explicit, audited `reopen` action (see REOPEN_TARGET).
 */
export const TRANSITIONS = {
  new: ["reviewing", "follow_up", "approved", "rejected"],
  reviewing: ["follow_up", "approved", "rejected"],
  follow_up: ["reviewing", "approved", "rejected"],
  approved: ["completed", "rejected"],
  rejected: [],
  completed: [],
};

export const TERMINAL_STATUSES = new Set(["rejected", "completed"]);
/** Reopening is only allowed back into «در حال بررسی» and always needs a note. */
export const REOPEN_TARGET = "reviewing";

/** A note is mandatory for these transitions so the trail explains itself. */
export const NOTE_REQUIRED = new Set(["rejected", "follow_up"]);

/**
 * Minimum length (after trimming) of a note that is stored. Enforced in the store
 * itself, so no HTTP client can bypass the console's validation.
 */
export const MIN_NOTE_LENGTH = 3;

export const allowedTransitions = (from) => TRANSITIONS[from] ?? [];
export const isTerminal = (status) => TERMINAL_STATUSES.has(status);

/** Error with an HTTP status and a stable code the API layer translates. */
const storeError = (status, code, cause) => Object.assign(new Error(code), { status, code, cause });

/** Every on-disk failure is reported as one stable code the API can translate. */
const writeError = (cause) => storeError(503, "STORE_WRITE_FAILED", cause);

/* ------------------------------------------------- per-request serialisation */

const locks = new Map();

/**
 * Serialises work per key inside this process. Status validation and the event
 * append both run inside the same critical section, so two concurrent changes to
 * one request cannot both read the same "previous" status.
 */
export function withLock(key, task) {
  const previous = locks.get(key) ?? Promise.resolve();
  const result = previous.then(task, task);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  locks.set(key, tail);
  tail.finally(() => {
    if (locks.get(key) === tail) locks.delete(key);
  });
  return result;
}

/* -------------------------------------------------- transaction coordinator */

/**
 * Two actors touch the journal: status transactions and the recovery pass.
 * They are coordinated by a single FIFO reader/writer lock:
 *
 * - a status transaction holds a **shared** slot for the whole
 *   `intent → event → audit → done` sequence, so several requests can still be
 *   updated in parallel;
 * - recovery holds the **exclusive** slot, so it cannot read or settle the
 *   journal while any transaction is in flight — an intent without an event is
 *   therefore always a real dead transaction, never a running one.
 *
 * Lock order everywhere: coordinator slot → per-reference lock. Recovery takes no
 * per-reference lock (and never calls changeStatus), so no cycle can form and no
 * deadlock is possible. Nothing here is timeout based: an exclusive slot waits
 * for transactions to actually finish, never for a guess about them.
 *
 * Correctness is chosen over throughput on purpose: this is a single-process,
 * low-volume secretariat console, and journal appends take milliseconds.
 */
const coordinator = { shared: 0, exclusive: false, queue: [] };

/** Grants queued slots in FIFO order; an exclusive waiter blocks new shared ones. */
function pumpSlots() {
  while (coordinator.queue.length) {
    const next = coordinator.queue[0];
    if (next.mode === "exclusive") {
      if (coordinator.exclusive || coordinator.shared > 0) return;
      coordinator.queue.shift();
      coordinator.exclusive = true;
      next.resolve();
      return;
    }
    if (coordinator.exclusive) return;
    coordinator.queue.shift();
    coordinator.shared += 1;
    next.resolve();
  }
}

const acquireSlot = (mode) =>
  new Promise((resolve) => {
    coordinator.queue.push({ mode, resolve });
    pumpSlots();
  });

function releaseSlot(mode) {
  if (mode === "exclusive") coordinator.exclusive = false;
  else coordinator.shared -= 1;
  pumpSlots();
}

async function inSlot(mode, task) {
  await acquireSlot(mode);
  try {
    return await task();
  } finally {
    releaseSlot(mode);
  }
}

/** A status transaction: shared slot, then the per-reference lock inside it. */
const inStatusTransaction = (task) => inSlot("shared", task);

/** Recovery: waits until every in-flight status transaction has finished. */
const inRecovery = (task) => inSlot("exclusive", task);

/** Number of transactions currently in flight (used by the startup log and tests). */
export const inFlightTransactions = () => coordinator.shared;

/* ------------------------------------------------------------ test-only seam */

/**
 * Hooks that let the test-suite suspend or fail a transaction at a known point,
 * without sleeps. They are `null` in production and are never set outside tests;
 * they cannot fabricate a result, they only pause or throw.
 */
const journalHooks = { afterIntent: null, afterEvent: null, beforeAudit: null, afterAudit: null };

export function setJournalHooks(hooks = {}) {
  for (const name of Object.keys(journalHooks)) {
    journalHooks[name] = typeof hooks[name] === "function" ? hooks[name] : null;
  }
}

async function runJournalHook(name) {
  const hook = journalHooks[name];
  if (hook) await hook();
}

export const FILES = {
  requests: path.join(DATA_DIR, "requests.ndjson"),
  events: path.join(DATA_DIR, "status-events.ndjson"),
  audit: path.join(DATA_DIR, "audit.ndjson"),
  journal: path.join(DATA_DIR, "status-journal.ndjson"),
};

/* ------------------------------------------------------------- write queue */

const queues = new Map();

function enqueue(file, task) {
  const previous = queues.get(file) ?? Promise.resolve();
  const next = previous.then(task, task);
  // Keep the chain alive even when a write fails; the caller still sees the error.
  queues.set(
    file,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

export async function appendRecord(file, record) {
  return enqueue(file, async () => {
    await mkdir(DATA_DIR, { recursive: true, mode: 0o750 });
    const handle = await open(file, "a", 0o600);
    try {
      await handle.appendFile(`${JSON.stringify(record)}\n`, "utf8");
      await handle.datasync();
    } finally {
      await handle.close();
    }
  });
}

/* ------------------------------------------------------------------ reading */

export async function readAll(file) {
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { items: [], corrupt: 0 };
    throw error;
  }
  const items = [];
  let corrupt = 0;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) items.push(parsed);
      else corrupt += 1;
    } catch {
      corrupt += 1;
    }
  }
  return { items, corrupt };
}

/* --------------------------------------------------------------- references */

let known = null;

async function knownReferences() {
  if (!known) {
    const { items } = await readAll(FILES.requests);
    known = new Set(items.map((item) => item.reference).filter(Boolean));
  }
  return known;
}

export function resetReferenceCache() {
  known = null;
}

export async function createReference() {
  const taken = await knownReferences();
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const time = Date.now().toString(36).toUpperCase().slice(-5);
    const random = randomBytes(3).toString("hex").toUpperCase();
    const candidate = `RS-${time}-${random}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error("could not generate a unique reference");
}

export async function saveRequest(record) {
  await appendRecord(FILES.requests, record);
  (await knownReferences()).add(record.reference);
}

/* ----------------------------------------------------------------- statuses */

const sortByTime = (a, b) => String(a.at ?? "").localeCompare(String(b.at ?? ""));

/** Latest status event per reference. */
export function statusIndex(events) {
  const index = new Map();
  for (const event of [...events].sort(sortByTime)) {
    if (event?.reference && STATUS_KEYS.includes(event.status)) index.set(event.reference, event);
  }
  return index;
}

const withStatus = (record, index) => {
  const event = index.get(record.reference);
  return {
    ...record,
    status: event?.status ?? "new",
    statusLabel: STATUSES[event?.status ?? "new"],
    statusChangedAt: event?.at ?? null,
  };
};

const haystack = (record) =>
  [record.reference, record.data?.orgName, record.data?.city, record.data?.fullName, record.data?.role,
    record.data?.workshop, record.data?.item, record.data?.mobile, record.data?.orgType]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

export async function listRequests({ status, kind, q, from, to, page = 1, pageSize = 20 } = {}) {
  const [{ items: requests, corrupt: corruptRequests }, { items: events, corrupt: corruptEvents }] = await Promise.all([
    readAll(FILES.requests),
    readAll(FILES.events),
  ]);
  const index = statusIndex(events);
  const search = String(q ?? "").trim().toLowerCase();
  const searchDigits = digits(search);

  const enriched = requests.map((record) => withStatus(record, index));
  const counts = { all: enriched.length, ...Object.fromEntries(STATUS_KEYS.map((key) => [key, 0])) };
  for (const item of enriched) counts[item.status] += 1;

  const filtered = enriched.filter((item) => {
    if (status && item.status !== status) return false;
    if (kind && item.kind !== kind) return false;
    if (from && String(item.receivedAt).slice(0, 10) < from) return false;
    if (to && String(item.receivedAt).slice(0, 10) > to) return false;
    if (!search) return true;
    if (haystack(item).includes(search)) return true;
    if (searchDigits.length >= 3 && digits(haystack(item)).includes(searchDigits)) return true;
    return false;
  });

  filtered.sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)) || String(b.reference).localeCompare(String(a.reference)));

  const size = Math.min(100, Math.max(1, Number(pageSize) || 20));
  const current = Math.max(1, Number(page) || 1);
  const start = (current - 1) * size;

  return {
    items: filtered.slice(start, start + size),
    total: filtered.length,
    page: current,
    pageSize: size,
    pages: Math.max(1, Math.ceil(filtered.length / size)),
    counts,
    corrupt: { requests: corruptRequests, events: corruptEvents },
  };
}

export async function getRequest(reference) {
  const [{ items: requests }, { items: events }] = await Promise.all([readAll(FILES.requests), readAll(FILES.events)]);
  const record = requests.find((item) => item.reference === reference);
  if (!record) return null;
  const history = events.filter((event) => event.reference === reference).sort(sortByTime);
  const index = statusIndex(events);
  return { record: withStatus(record, index), history };
}

/* ------------------------------------------------------------------- audit */

export async function recordAudit({ action, actor = "system", reference = null, ip = null, detail = null, txid = null }) {
  const entry = {
    at: new Date().toISOString(),
    action,
    actor,
    reference,
    ip,
    detail,
  };
  // Status changes carry their journal id so a replay can detect an existing line.
  if (txid) entry.txid = txid;
  await appendRecord(FILES.audit, entry);
}

const AUDIT_ACTION = { transition: "status_changed", reopened: "status_reopened" };

const statusAuditEntry = (tx) => ({
  action: AUDIT_ACTION[tx.action] ?? "status_changed",
  actor: tx.actor,
  reference: tx.reference,
  ip: tx.ip ?? null,
  detail: { from: tx.from, to: tx.to, note: tx.note || null },
  txid: tx.txid,
});

async function auditEntryExists(txid) {
  const { items } = await readAll(FILES.audit);
  return items.some((item) => item?.txid === txid);
}

/**
 * Writes the audit line of a committed status change exactly once.
 * Returns false when the line was already present (safe replay after a crash).
 */
async function writeStatusAudit(tx) {
  if (await auditEntryExists(tx.txid)) return false;
  await recordAudit({ ...statusAuditEntry(tx), txid: tx.txid });
  return true;
}

/**
 * Finishes or discards status changes that were interrupted between the intent
 * and the commit marker (crash, disk full, read-only audit file).
 *
 * - event present   → the change happened: write the missing audit line, then `done`
 * - event missing   → the change never happened: mark the intent `aborted`, no audit
 *
 * Idempotent: every step is keyed by `txid`, so running it repeatedly (at boot and
 * after a failed write) never duplicates an audit entry.
 */
export async function recoverStatusJournal() {
  // Exclusive slot: waits for in-flight transactions to finish, so a live
  // transaction is never mistaken for an abandoned one.
  return inRecovery(async () => {
    const [{ items: journal }, { items: events }] = await Promise.all([
      readAll(FILES.journal),
      readAll(FILES.events),
    ]);
    const settled = new Set();
    const intents = new Map();
    for (const entry of journal) {
      if (!entry?.txid) continue;
      if (entry.phase === "intent") intents.set(entry.txid, entry);
      else if (entry.phase === "done" || entry.phase === "aborted") settled.add(entry.txid);
    }
    const committed = new Set(events.map((event) => event?.txid).filter(Boolean));
    const result = { pending: 0, repaired: 0, aborted: 0, failed: 0 };
    for (const [txid, tx] of intents) {
      if (settled.has(txid)) continue;
      result.pending += 1;
      try {
        if (!committed.has(txid)) {
          await appendRecord(FILES.journal, { txid, phase: "aborted", reference: tx.reference, at: new Date().toISOString() });
          result.aborted += 1;
          continue;
        }
        if (!(await auditEntryExists(txid))) {
          await recordAudit({ ...statusAuditEntry(tx), txid });
          result.repaired += 1;
        }
        await appendRecord(FILES.journal, { txid, phase: "done", reference: tx.reference, at: new Date().toISOString() });
      } catch {
        // Still failing (e.g. the audit file is read-only): leave it pending and
        // try again on the next call. Nothing is claimed as repaired.
        result.failed += 1;
      }
    }
    return result;
  });
}

export async function listAudit({ page = 1, pageSize = 50 } = {}) {
  const { items, corrupt } = await readAll(FILES.audit);
  const sorted = [...items].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const size = Math.min(200, Math.max(1, Number(pageSize) || 50));
  const current = Math.max(1, Number(page) || 1);
  const start = (current - 1) * size;
  return { items: sorted.slice(start, start + size), total: sorted.length, page: current, pageSize: size, corrupt };
}

/**
 * Applies a status change.
 *
 * @param {{reference: string, status: string, note?: string, actor: string,
 *          ip?: string|null, reopen?: boolean, expectedStatus?: string|null}} input
 *
 * `expectedStatus` is optimistic concurrency control: when the caller states the
 * status it based its decision on and the request has moved on since, the change
 * is refused (409 STALE) instead of overwriting someone else's decision.
 *
 * Write path (see the file header): intent → event → audit → done.
 * The event append is the commit point, so the returned status is always the
 * status that is actually on disk. A failure before the commit changes nothing
 * (503 STORE_WRITE_FAILED); a failure after it is repaired by
 * `recoverStatusJournal()` and reported as `auditPending: true` — never as an
 * unknown or invented status.
 *
 * @returns {Promise<{event: object, record: object, history: object[], auditPending: boolean}>}
 */
export async function changeStatus({ reference, status, note = "", actor, ip = null, reopen = false, expectedStatus = null }) {
  if (!STATUS_KEYS.includes(status)) throw storeError(422, "INVALID_STATUS");
  if (!String(actor ?? "").trim()) throw storeError(500, "MISSING_ACTOR");

  const cleanNote = String(note ?? "").trim().slice(0, 500);
  // Server-side note rules: the console is a convenience, this is the authority.
  if ((NOTE_REQUIRED.has(status) || reopen) && !cleanNote) throw storeError(422, "NOTE_REQUIRED");
  if (cleanNote && cleanNote.length < MIN_NOTE_LENGTH) throw storeError(422, "NOTE_TOO_SHORT");

  // Shared slot for the entire write path + per-reference lock inside it.
  return inStatusTransaction(() => withLock(`request:${reference}`, async () => {
    const current = await getRequest(reference); // read inside the lock
    if (!current) throw storeError(404, "NOT_FOUND");

    const from = current.record.status;
    if (expectedStatus && expectedStatus !== from) throw storeError(409, "STALE");
    if (from === status) throw storeError(409, "UNCHANGED");

    let action = "transition";
    if (isTerminal(from)) {
      if (!reopen) throw storeError(409, "TERMINAL");
      if (status !== REOPEN_TARGET) throw storeError(422, "INVALID_REOPEN_TARGET");
      action = "reopened";
    } else if (!allowedTransitions(from).includes(status)) {
      throw storeError(422, "INVALID_TRANSITION");
    }

    const txid = randomBytes(8).toString("hex");
    const at = new Date().toISOString();
    const intent = { txid, phase: "intent", at, reference, action, from, to: status, note: cleanNote, actor, ip };

    // 1. Intent: without it a half-written change could not be repaired later.
    try {
      await appendRecord(FILES.journal, intent);
    } catch (error) {
      throw writeError(error);
    }
    await runJournalHook("afterIntent");

    // 2. Commit point: after this line the new status is the truth.
    const event = { reference, action, status, from, note: cleanNote, actor, ip, at, txid };
    try {
      await appendRecord(FILES.events, event);
    } catch (error) {
      // The intent stays without an event; recovery marks it "aborted" and no
      // audit line is ever written for a change that did not happen.
      throw writeError(error);
    }
    await runJournalHook("afterEvent");

    // 3. Audit + completion marker. Failures here never undo or hide the commit:
    //    they are reported as pending and repaired by the journal replay.
    let auditPending = false;
    try {
      await runJournalHook("beforeAudit");
      await writeStatusAudit(intent);
      await runJournalHook("afterAudit");
      await appendRecord(FILES.journal, { txid, phase: "done", reference, at: new Date().toISOString() });
    } catch {
      auditPending = true;
    }

    // 4. Answer with the real on-disk state. If the follow-up read fails we still
    //    describe exactly what was committed instead of returning a 500 for a
    //    change that did happen.
    let detail = null;
    try {
      detail = await getRequest(reference);
    } catch {
      detail = null;
    }
    const record = detail?.record ?? {
      ...current.record,
      status,
      statusLabel: STATUSES[status],
      statusChangedAt: event.at,
    };
    const history = detail?.history ?? [...current.history, event];
    return { event, record, history, auditPending };
  }));
}

export async function stats() {
  const [{ items: requests }, { items: events }, { items: audit }] = await Promise.all([
    readAll(FILES.requests),
    readAll(FILES.events),
    readAll(FILES.audit),
  ]);
  const index = statusIndex(events);
  const byStatus = Object.fromEntries(STATUS_KEYS.map((key) => [key, 0]));
  for (const record of requests) byStatus[withStatus(record, index).status] += 1;
  return { requests: requests.length, events: events.length, auditEntries: audit.length, byStatus };
}
