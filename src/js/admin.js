/**
 * Request console for the secretariat.
 *
 * - The session cookie is HttpOnly and the CSRF token lives only in this module's
 *   memory (never in storage, never in a URL).
 * - Every value coming from the API is rendered with textContent: request payloads
 *   are user-supplied and must never be injected as HTML.
 * - Only transitions allowed by the server policy are offered, terminal requests
 *   can only be reopened explicitly, and destructive changes ask for confirmation.
 */
import { formatJalaliDate, formatJalaliDateTime, toPersianDigits } from "./lib/dates.js";

const KIND_LABELS = {
  "mim-request": "رویداد میم‌رسانه",
  "workshop-signup": "ثبت‌نام کارگاه",
  "faeraneh-join": "عضویت فائرانه",
  newsletter: "خبرنامه",
  "library-order": "سفارش کتاب",
};

const FIELD_LABELS = {
  orgType: "نوع مجموعه",
  orgName: "نام مجموعه",
  city: "شهر",
  participants: "تعداد شرکت‌کنندگان",
  fullName: "نام و نام خانوادگی",
  role: "نقش",
  mobile: "شماره همراه",
  email: "رایانامه",
  eventDate: "تاریخ رویداد",
  startTime: "ساعت شروع",
  format: "شیوه برگزاری",
  venue: "نشانی",
  message: "توضیح",
  workshop: "کارگاه",
  item: "کتاب / منبع",
  page: "صفحه ثبت",
};

const VALUE_LABELS = {
  school: "مدرسه / مرکز آموزشی",
  mosque: "مسجد / تشکل مردمی",
  office: "اداره / نهاد دولتی",
  company: "سازمان / شرکت",
  other: "سایر",
  in_person: "حضوری",
  online: "برخط",
};

/** Changes that end or reopen a request always ask for explicit confirmation. */
const NEEDS_CONFIRMATION = new Set(["rejected", "completed"]);

const state = {
  csrf: null,
  actor: "",
  readOnly: false,
  statuses: {},
  policy: {},
  filters: { q: "", status: "", kind: "", from: "", to: "" },
  page: 1,
  pages: 1,
  selected: null,
  detail: null,
  busy: false,
  pending: null,
};

const el = (selector) => document.querySelector(selector);
const notice = () => el("[data-console-notice]");
const stateLine = () => el("[data-console-state]");
const NOTHING = "—";

/** Phone numbers are only shown in full inside the detail view. */
function maskMobile(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length < 7) return digits ? "***" : NOTHING;
  return `${digits.slice(0, 4)}***${digits.slice(-2)}`;
}

function setState(text, tone = "info") {
  const node = stateLine();
  if (!node) return;
  if (!text) {
    node.hidden = true;
    return;
  }
  node.hidden = false;
  node.textContent = text;
  node.className = `notice notice--${tone}`;
}

/** «آخرین به‌روزرسانی» so two managers can see how fresh their view is. */
function setUpdated() {
  const node = el("[data-console-updated]");
  if (!node) return;
  node.textContent = `آخرین به‌روزرسانی: ${formatJalaliDateTime(new Date().toISOString())}`;
}

function setNotice(text, tone = "warn") {
  const node = notice();
  if (!node) return;
  if (!text) {
    node.hidden = true;
    node.textContent = "";
    return;
  }
  node.hidden = false;
  node.textContent = text;
  node.className = `notice notice--${tone}`;
}

const cell = (text, className) => {
  const td = document.createElement("td");
  if (className) td.className = className;
  td.textContent = text;
  return td;
};

const ltrCell = (text) => cell(text || NOTHING, "numeric");

function fieldError(name, message) {
  const slot = document.querySelector(`[data-error-for="${name}"]`);
  if (slot) slot.textContent = message || "";
}

/* --------------------------------------------------------------- networking */

/** A request that hangs must not freeze the console: 10s is plenty on any link. */
const NETWORK_TIMEOUT_MS = 10_000;

const NETWORK_MESSAGE = "ارتباط با سرور برقرار نشد. اتصال شبکه را بررسی کنید و دوباره تلاش کنید.";

/**
 * `status: 0` means the request never reached the server (offline, DNS, timeout).
 * Callers translate it into a Persian message instead of guessing a state.
 */
async function api(pathname, { method = "GET", body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (state.csrf) headers["x-csrf-token"] = state.csrf;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(pathname, {
      method,
      headers,
      credentials: "same-origin",
      signal: controller.signal,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { status: 0, payload: null };
  } finally {
    clearTimeout(timer);
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  return { status: response.status, payload };
}

/* ------------------------------------------------------------------- views */

function showLogin(message = "") {
  state.csrf = null;
  state.detail = null;
  state.selected = null;
  el("[data-console-login]").hidden = false;
  el("[data-console-app]").hidden = true;
  el("[data-console-fallback]").hidden = true;
  setState(message, "warn");
  const password = el("#admin-password");
  if (password) password.focus();
}

function showFallback() {
  el("[data-console-login]").hidden = true;
  el("[data-console-app]").hidden = true;
  el("[data-console-fallback]").hidden = false;
  setState("");
}

async function showConsole(session) {
  state.csrf = session.csrf;
  state.actor = session.actor ?? "";
  state.readOnly = session.readOnly === true;
  state.statuses = session.statuses ?? state.statuses;
  state.policy = session.policy ?? state.policy;
  el("[data-console-login]").hidden = true;
  el("[data-console-fallback]").hidden = true;
  el("[data-console-app]").hidden = false;
  setState(state.readOnly ? "این نشست فقط خواندنی است؛ امکان تغییر وضعیت وجود ندارد." : "", state.readOnly ? "warn" : "info");
  fillFilterStatuses();
  await Promise.all([loadRequests(1), loadStats()]);
}

function fillFilterStatuses() {
  for (const select of document.querySelectorAll("[data-status-options]")) {
    const current = select.value;
    select.replaceChildren();
    select.append(new Option("همه وضعیت‌ها", ""));
    for (const [value, label] of Object.entries(state.statuses)) select.append(new Option(label, value));
    if (current) select.value = current;
  }
}

function statusBadge(status, label) {
  const badge = document.createElement("span");
  badge.className = `badge badge--${status}`;
  badge.textContent = label ?? state.statuses[status] ?? status;
  return badge;
}

function renderRows(items) {
  const body = el("[data-requests-body]");
  body.replaceChildren();
  if (!items.length) {
    const row = document.createElement("tr");
    const td = cell("درخواستی با این فیلترها یافت نشد.");
    td.colSpan = 7;
    row.append(td);
    body.append(row);
    return;
  }
  for (const item of items) {
    const data = item.data ?? {};
    const row = document.createElement("tr");

    const reference = document.createElement("th");
    reference.scope = "row";
    const code = document.createElement("bdi");
    code.textContent = item.reference;
    reference.append(code);
    row.append(reference);

    row.append(cell(KIND_LABELS[item.kind] ?? item.kind));
    row.append(cell(data.orgName || data.fullName || data.item || NOTHING));
    row.append(ltrCell(maskMobile(data.mobile)));
    row.append(cell(item.receivedAt ? formatJalaliDate(item.receivedAt) : NOTHING));
    const statusCell = document.createElement("td");
    statusCell.append(statusBadge(item.status, item.statusLabel));
    row.append(statusCell);

    const action = document.createElement("td");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn--ghost btn--sm";
    button.dataset.openRequest = item.reference;
    button.textContent = "مشاهده";
    action.append(button);
    row.append(action);

    body.append(row);
  }
}

function renderPager({ page, pages, total }) {
  const pager = el("[data-pager]");
  pager.replaceChildren();
  if (!total) return;

  const previous = document.createElement("button");
  previous.type = "button";
  previous.className = "btn btn--ghost btn--sm";
  previous.textContent = "قبلی";
  previous.disabled = page <= 1;
  previous.dataset.page = String(page - 1);

  const label = document.createElement("span");
  label.className = "pager__label";
  label.textContent = `صفحه ${toPersianDigits(page)} از ${toPersianDigits(pages)} — ${toPersianDigits(total)} درخواست`;

  const next = document.createElement("button");
  next.type = "button";
  next.className = "btn btn--ghost btn--sm";
  next.textContent = "بعدی";
  next.disabled = page >= pages;
  next.dataset.page = String(page + 1);

  pager.append(previous, label, next);
}

function renderStats(stats) {
  const list = el("[data-console-stats]");
  list.replaceChildren();
  if (!stats) return;
  for (const [status, count] of Object.entries(stats.byStatus ?? {})) {
    const item = document.createElement("li");
    item.className = "status-chips__item";
    item.append(statusBadge(status, state.statuses[status]));
    const value = document.createElement("span");
    value.className = "status-chips__count";
    value.textContent = toPersianDigits(count);
    item.append(value);
    list.append(item);
  }
}

function detailRow(label, value) {
  const row = document.createElement("div");
  row.className = "detail-row";
  const term = document.createElement("dt");
  term.textContent = label;
  const description = document.createElement("dd");
  description.textContent = value || NOTHING;
  row.append(term, description);
  return row;
}

/** Offers only the destinations the server allows for the current status. */
function renderStatusOptions(record) {
  const select = el("#status-select");
  const reopenField = el("[data-reopen-field]");
  const reopen = el("#status-reopen");
  const hint = el("[data-status-hint]");
  if (!select) return;

  select.replaceChildren();
  select.disabled = state.readOnly;
  if (reopen) {
    reopen.checked = false;
    reopen.disabled = state.readOnly;
  }
  el("[data-confirm]").hidden = true;
  state.pending = null;

  if (record.terminal) {
    reopenField.hidden = false;
    select.append(new Option(state.statuses.reviewing ?? "در حال بررسی", "reviewing"));
    hint.textContent = "این درخواست بسته شده است و قابل ویرایش نیست. تنها راه تغییر، بازگشایی رسمی به «در حال بررسی» است.";
    return;
  }

  reopenField.hidden = true;
  const allowed = record.allowedTransitions ?? state.policy[record.status] ?? [];
  if (!allowed.length || state.readOnly) {
    select.append(new Option("تغییری مجاز نیست", ""));
    select.disabled = true;
    hint.textContent = state.readOnly
      ? "این نشست فقط خواندنی است."
      : "از وضعیت فعلی، مقصد مجازی وجود ندارد.";
    return;
  }
  select.append(new Option("انتخاب کنید…", ""));
  for (const key of allowed) select.append(new Option(state.statuses[key] ?? key, key));
  hint.textContent = `از وضعیت «${state.statuses[record.status] ?? record.status}» فقط این مقصدها مجاز است.`;
}

function renderDetail(detail) {
  const record = detail.record;
  const data = record.data ?? {};
  state.detail = detail;

  const body = el("[data-detail-body]");
  body.replaceChildren();

  const list = document.createElement("dl");
  list.className = "detail-list";
  list.append(detailRow("کد پیگیری", record.reference));
  list.append(detailRow("نوع درخواست", KIND_LABELS[record.kind] ?? record.kind));
  list.append(detailRow("وضعیت کنونی", state.statuses[record.status] ?? record.status));
  list.append(detailRow("زمان ثبت", formatJalaliDateTime(record.receivedAt)));
  for (const [key, label] of Object.entries(FIELD_LABELS)) {
    if (data[key] === undefined || data[key] === "" || data[key] === true) continue;
    list.append(detailRow(label, VALUE_LABELS[data[key]] ?? String(data[key])));
  }
  if (record.estimate?.total) {
    list.append(detailRow("برآورد هزینه (سرور)", `${toPersianDigits(record.estimate.total.toLocaleString("fa-IR"))} تومان`));
  }
  body.append(list);

  const history = el("[data-detail-history]");
  history.replaceChildren();
  if (!detail.history.length) {
    const item = document.createElement("li");
    item.textContent = "هنوز تغییری ثبت نشده است.";
    history.append(item);
  }
  for (const event of detail.history) {
    const item = document.createElement("li");
    const head = document.createElement("strong");
    head.textContent = `${state.statuses[event.from] ?? event.from} ← ${state.statuses[event.status] ?? event.status}${
      event.action === "reopened" ? " (بازگشایی)" : ""
    }`;
    const meta = document.createElement("span");
    meta.className = "timeline__meta";
    meta.textContent = `${formatJalaliDateTime(event.at)} — ${event.actor ?? NOTHING}`;
    item.append(head, meta);
    if (event.note) {
      const note = document.createElement("p");
      note.className = "timeline__note";
      note.textContent = event.note;
      item.append(note);
    }
    history.append(item);
  }

  renderStatusOptions(record);
  fieldError("status", "");
  fieldError("note", "");
  el("#status-note").value = "";
  el("[data-detail]").hidden = false;
  el("[data-detail]").scrollIntoView({ block: "nearest", behavior: "smooth" });
}

/* -------------------------------------------------------------------- load */

async function loadRequests(page = state.page) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(state.filters)) if (value) params.set(key, value);
  params.set("page", String(page));
  params.set("pageSize", "20");

  const { status, payload } = await api(`/api/admin/requests?${params.toString()}`);
  if (status === 0) return setNotice(NETWORK_MESSAGE);
  if (status === 401) return showLogin("نشست شما بسته شده است. دوباره وارد شوید.");
  if (status === 404) return showFallback();
  if (status === 429) return setNotice("درخواست‌ها بیش از حد مجاز است. چند لحظه بعد دوباره تلاش کنید.");
  if (status !== 200 || !payload?.ok) return setNotice("دریافت فهرست درخواست‌ها انجام نشد. دوباره تلاش کنید.");

  state.page = payload.page;
  state.pages = payload.pages;
  state.statuses = payload.statuses ?? state.statuses;
  renderRows(payload.items);
  renderPager(payload);
  setUpdated();
  const corrupt = payload.corrupt?.requests ?? 0;
  setNotice(corrupt ? `${toPersianDigits(corrupt)} خط خراب در فایل ذخیره‌سازی نادیده گرفته شد.` : "", "info");
}

async function loadStats() {
  const { status, payload } = await api("/api/admin/session");
  if (status === 200 && payload?.stats) renderStats(payload.stats);
}

async function openDetail(reference) {
  const { status, payload } = await api(`/api/admin/requests/${encodeURIComponent(reference)}`);
  if (status === 0) return setNotice(NETWORK_MESSAGE);
  if (status === 401) return showLogin("نشست شما بسته شده است. دوباره وارد شوید.");
  if (status === 404) {
    setNotice("این درخواست یافت نشد. ممکن است حذف شده باشد؛ فهرست را به‌روزرسانی کنید.", "warn");
    return loadRequests(state.page);
  }
  if (status !== 200) return setNotice("نمایش جزئیات انجام نشد. دوباره تلاش کنید.");
  state.selected = reference;
  state.statuses = payload.statuses ?? state.statuses;
  renderDetail(payload);
}

async function loadAudit() {
  const list = el("[data-audit-list]");
  if (list.dataset.loaded === "true") return;
  const { status, payload } = await api("/api/admin/audit?pageSize=50");
  if (status !== 200) {
    list.replaceChildren();
    const item = document.createElement("li");
    item.textContent = status === 401 ? "نشست شما بسته شده است." : "دسترسی به گزارش رویدادها ممکن نشد.";
    list.append(item);
    return;
  }
  list.replaceChildren();
  for (const entry of payload.items) {
    const item = document.createElement("li");
    const head = document.createElement("strong");
    head.textContent = entry.action === "status_changed"
      ? `تغییر وضعیت ${entry.reference ?? ""}`
      : entry.action === "status_reopened"
        ? `بازگشایی درخواست ${entry.reference ?? ""}`
        : entry.action === "login"
          ? "ورود به صندوق درخواست‌ها"
          : entry.action === "logout"
            ? "خروج از صندوق درخواست‌ها"
            : entry.action === "login_failed"
              ? "تلاش ناموفق برای ورود"
              : entry.action;
    const meta = document.createElement("span");
    meta.className = "timeline__meta";
    meta.textContent = `${formatJalaliDateTime(entry.at)} — ${entry.actor ?? NOTHING}`;
    item.append(head, meta);
    list.append(item);
  }
  list.dataset.loaded = "true";
}

/* ------------------------------------------------------------ status change */

function confirmText(status, reopen) {
  if (reopen) return "این درخواست بسته شده است. با بازگشایی، به «در حال بررسی» برمی‌گردد و در گزارش رویدادها ثبت می‌شود. ادامه می‌دهید؟";
  return `وضعیت به «${state.statuses[status] ?? status}» تغییر می‌کند و برای همیشه در تاریخچه می‌ماند. ادامه می‌دهید؟`;
}

function askConfirmation(text) {
  const box = el("[data-confirm]");
  el("[data-confirm-text]").textContent = text;
  box.hidden = false;
  el("[data-confirm-accept]").focus();
}

async function submitStatus() {
  if (state.busy || !state.selected || !state.detail) return;
  const form = el("[data-status-form]");
  const status = form.elements.status.value;
  const note = form.elements.note.value.trim();
  const reopen = Boolean(form.elements.reopen?.checked);

  fieldError("status", "");
  fieldError("note", "");

  if (state.readOnly) return setNotice("این نشست فقط خواندنی است.", "warn");
  if (!status) {
    fieldError("status", "وضعیت جدید را انتخاب کنید.");
    form.elements.status.focus();
    return;
  }
  if ((["rejected", "follow_up"].includes(status) || reopen) && note.length < 3) {
    fieldError("note", "برای این تغییر، توضیح کوتاه (حداقل ۳ نویسه) الزامی است.");
    form.elements.note.focus();
    return;
  }

  const needsConfirm = reopen || NEEDS_CONFIRMATION.has(status);
  if (needsConfirm && !state.pending) {
    state.pending = { status, note, reopen };
    askConfirmation(confirmText(status, reopen));
    return;
  }
  state.pending = null;
  el("[data-confirm]").hidden = true;

  state.busy = true;
  const submit = el("[data-status-submit]");
  const accept = el("[data-confirm-accept]");
  const original = submit.textContent;
  submit.disabled = true;
  accept.disabled = true;
  submit.textContent = "در حال ثبت…";

  const { status: code, payload } = await api(`/api/admin/requests/${encodeURIComponent(state.selected)}`, {
    method: "PATCH",
    // Tells the server which state this decision was based on: a concurrent change
    // makes the request stale instead of silently overwriting the other decision.
    body: { status, note, reopen, expectedStatus: state.detail?.record?.status ?? null },
  });

  state.busy = false;
  submit.disabled = false;
  accept.disabled = false;
  submit.textContent = original;

  if (code === 200 && payload?.ok) {
    state.statuses = payload.statuses ?? state.statuses;
    state.policy = payload.policy ?? state.policy;
    renderDetail(payload);
    await Promise.all([loadRequests(state.page), loadStats()]);
    if (payload.auditPending) {
      // The status is committed; only its audit line is still being written.
      setNotice("وضعیت ثبت شد. ثبت رویداد در گزارش رویدادها با تأخیر تکمیل می‌شود.", "info");
      return;
    }
    setNotice(reopen ? "درخواست بازگشایی و در تاریخچه ثبت شد." : "وضعیت ثبت شد و در تاریخچه ماند.", "info");
    return;
  }
  if (code === 0) return setNotice(NETWORK_MESSAGE);
  if (code === 401) return showLogin("نشست شما بسته شده است. دوباره وارد شوید.");
  if (code === 403) return setNotice("توکن امنیتی نشست معتبر نیست. صفحه را دوباره بارگذاری کنید.", "warn");
  if (code === 409 || code === 422) {
    const message = payload?.error ?? "این تغییر وضعیت مجاز نیست.";
    setNotice(message, "warn");
    fieldError("status", message);
    // Someone else may have changed the request: reload both the detail and the list
    // so the manager decides again on fresh data (the server rejects stale writes).
    await Promise.all([openDetail(state.selected), loadRequests(state.page)]);
    fieldError("status", message);
    return;
  }
  if (code === 503) return setNotice(payload?.error ?? "ذخیره‌سازی در دسترس نیست؛ تغییری ثبت نشد. دوباره تلاش کنید.", "warn");
  if (code === 429) return setNotice("درخواست‌ها بیش از حد مجاز است. چند لحظه بعد دوباره تلاش کنید.", "warn");
  setNotice("ثبت وضعیت انجام نشد. دوباره تلاش کنید.");
}

/* ------------------------------------------------------------------ events */

el("[data-admin-login]")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const password = form.elements.password.value;
  fieldError("password", "");
  if (password.length < 12) {
    fieldError("password", "گذرواژه باید حداقل ۱۲ نویسه باشد.");
    form.elements.password.focus();
    return;
  }
  const submit = el("[data-login-submit]");
  if (state.busy) return;
  state.busy = true;
  submit.disabled = true;
  submit.textContent = "در حال بررسی…";
  const { status, payload } = await api("/api/admin/session", { method: "POST", body: { password } });
  state.busy = false;
  submit.disabled = false;
  submit.textContent = "ورود";

  if (status === 200 && payload?.ok) {
    form.elements.password.value = "";
    await showConsole(payload);
    return;
  }
  if (status === 401) {
    fieldError("password", "گذرواژه نادرست است.");
    form.elements.password.select();
    return;
  }
  if (status === 429) {
    setState("تلاش‌های ورود بیش از حد مجاز است. چند دقیقه بعد دوباره تلاش کنید.", "warn");
    return;
  }
  if (status === 404) return showFallback();
  setState(NETWORK_MESSAGE, "warn");
});

el("[data-admin-logout]")?.addEventListener("click", async () => {
  await api("/api/admin/session", { method: "DELETE" });
  state.selected = null;
  state.detail = null;
  el("[data-detail]").hidden = true;
  showLogin("از حساب خارج شدید.");
});

el("[data-admin-refresh]")?.addEventListener("click", async () => {
  await Promise.all([loadRequests(state.page), loadStats()]);
  setNotice("فهرست به‌روزرسانی شد.", "info");
});

el("[data-admin-filters]")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  state.filters = {
    q: form.elements.q.value.trim(),
    status: form.elements.status.value,
    kind: form.elements.kind.value,
    from: form.elements.from.value,
    to: form.elements.to.value,
  };
  await loadRequests(1);
});

el("[data-admin-filters]")?.addEventListener("reset", () => {
  state.filters = { q: "", status: "", kind: "", from: "", to: "" };
  setTimeout(() => loadRequests(1), 0);
});

el("[data-requests-body]")?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-open-request]");
  if (button) openDetail(button.dataset.openRequest);
});

el("[data-pager]")?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-page]");
  if (!button || button.disabled) return;
  const page = Number(button.dataset.page);
  if (page >= 1 && page <= state.pages) loadRequests(page);
});

el("[data-detail-close]")?.addEventListener("click", () => {
  el("[data-detail]").hidden = true;
  el("[data-confirm]").hidden = true;
  state.pending = null;
  state.selected = null;
  state.detail = null;
});

el("[data-status-form]")?.addEventListener("submit", (event) => {
  event.preventDefault();
  submitStatus();
});

el("[data-confirm-accept]")?.addEventListener("click", () => {
  if (!state.pending) return;
  submitStatus();
});

el("[data-confirm-cancel]")?.addEventListener("click", () => {
  state.pending = null;
  el("[data-confirm]").hidden = true;
  setNotice("تغییر وضعیت لغو شد.", "info");
});

el("#status-reopen")?.addEventListener("change", (event) => {
  const status = el("#status-select");
  if (event.currentTarget.checked) status.value = "reviewing";
  status.disabled = !event.currentTarget.checked && state.detail?.record?.terminal === true;
});

el(".console-audit")?.addEventListener("toggle", (event) => {
  if (event.currentTarget.open) loadAudit();
});

window.addEventListener("offline", () => {
  setNotice("اتصال اینترنت قطع شد. پس از برقراری اتصال، فهرست را به‌روزرسانی کنید.", "warn");
});

window.addEventListener("online", () => {
  if (!el("[data-console-app]") || el("[data-console-app]").hidden) return;
  setNotice("اتصال برقرار شد؛ فهرست به‌روزرسانی شد.", "info");
  loadRequests(state.page);
});

(async function init() {
  const { status, payload } = await api("/api/admin/session");
  if (status === 200 && payload?.ok) return showConsole(payload);
  if (status === 401) return showLogin("");
  if (status === 404) return showFallback();
  setState(NETWORK_MESSAGE, "warn");
})();
