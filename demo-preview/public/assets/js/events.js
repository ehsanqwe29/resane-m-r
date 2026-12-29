/* میم ر — events listing + registration */

const $ = (s, r = document) => r.querySelector(s);
function esc(s) { return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }

let allEvents = [];
let currentFilter = "all";

function renderEvents(list) {
  const container = $("#events-list");
  const empty = $("#events-empty");
  if (!container) return;
  const q = ($("[data-event-search]")?.value || "").trim().toLowerCase();
  let filtered = list;
  if (currentFilter !== "all") filtered = filtered.filter(e => e.category === currentFilter);
  if (q) filtered = filtered.filter(e => (e.title + " " + e.summary).toLowerCase().includes(q));
  if (!filtered.length) { container.innerHTML = ""; if (empty) empty.hidden = false; return; }
  if (empty) empty.hidden = true;
  container.innerHTML = filtered.map(e => `
    <article class="event-card" data-id="${e.id}" data-slug="${esc(e.slug)}">
      <div class="event-card__top">
        <span class="pill ${e.status === "published" ? "pill--gold" : "pill--muted"}">${esc(e.category || "عمومی")}</span>
        <span class="tag">${e.capacity ? esc(e.capacity) + " نفر ظرفیت" : ""} ${e.registeredCount != null ? `· ${e.registeredCount} ثبت‌نام` : ""}</span>
      </div>
      <h3 class="event-card__title">${esc(e.title)}</h3>
      <p class="event-card__text">${esc(e.summary || "")}</p>
      <div class="event-card__meta">
        ${e.eventDate ? `<span class="event-card__meta-row"><svg class="icon"><use href="#icon-calendar"></use></svg> ${esc(e.eventDate)} ${esc(e.eventTime || "")}</span>` : ""}
        ${e.location ? `<span class="event-card__meta-row"><svg class="icon"><use href="#icon-pin"></use></svg> ${esc(e.location)}</span>` : ""}
      </div>
      <div class="event-card__footer">
        <button class="btn btn--primary btn--sm" type="button" data-open-event="${e.id}">جزئیات و ثبت‌نام</button>
        ${e.price ? `<span class="tag">${Number(e.price).toLocaleString("fa-IR")} تومان</span>` : `<span class="tag">رایگان</span>`}
      </div>
    </article>
  `).join("");
  // bind detail buttons
  for (const btn of container.querySelectorAll("[data-open-event]")) {
    btn.addEventListener("click", () => openEvent(Number(btn.getAttribute("data-open-event"))));
  }
}

async function openEvent(id) {
  const ev = allEvents.find(e => e.id === id);
  if (!ev) return;
  // fetch full detail to get myRegistration status
  let detail = ev;
  try {
    const res = await fetch(`/api/events/${ev.slug || ev.id}`);
    const data = await res.json();
    if (data.ok && data.event) detail = data.event;
  } catch {}
  const dialog = $("#event-dialog");
  const title = $("#event-dialog-title");
  const body = $("#event-dialog-body");
  if (!dialog || !title || !body) return;
  title.textContent = detail.title;
  const isRegistered = detail.myRegistration?.status === "registered";
  body.innerHTML = `
    ${detail.image ? `<img src="${esc(detail.image)}" alt="" style="inline-size:100%;border-radius:12px;max-block-size:280px;object-fit:cover;">` : ""}
    <p style="margin-block-start:1rem;">${esc(detail.description || detail.summary || "")}</p>
    <div class="event-card__meta" style="margin-block:0.75rem;">
      ${detail.eventDate ? `<span class="event-card__meta-row"><svg class="icon"><use href="#icon-calendar"></use></svg> ${esc(detail.eventDate)} ${esc(detail.eventTime || "")}</span>` : ""}
      ${detail.location ? `<span class="event-card__meta-row"><svg class="icon"><use href="#icon-pin"></use></svg> ${esc(detail.location)}</span>` : ""}
      ${detail.capacity ? `<span class="event-card__meta-row">ظرفیت: ${esc(detail.capacity)} نفر · ثبت‌نام‌شده: ${esc(detail.registeredCount ?? 0)}</span>` : ""}
    </div>
    <div class="btn-row" style="margin-block-start:1rem;">
      ${isRegistered
        ? `<span class="pill pill--gold">شما ثبت‌نام کرده‌اید</span><button class="btn btn--outline btn--sm" type="button" id="btn-unregister">لغو ثبت‌نام</button>`
        : `<button class="btn btn--primary" type="button" id="btn-register">ثبت‌نام در رویداد</button>`}
      <button class="btn btn--ghost btn--sm" type="button" data-close-dialog>بستن</button>
    </div>
    <p class="notice" id="event-action-notice" role="status"></p>
  `;
  dialog.showModal();
  const notice = $("#event-action-notice");
  const btnReg = $("#btn-register");
  if (btnReg) btnReg.addEventListener("click", async () => {
    btnReg.disabled = true; btnReg.textContent = "در حال ثبت‌نام…";
    try {
      const res = await fetch(`/api/events/${detail.slug || detail.id}/register`, { method: "POST", credentials: "include" });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (res.status === 401) { location.href = "login.html"; return; }
        if (notice) { notice.textContent = data.error || "خطا در ثبت‌نام."; notice.className = "notice notice--error"; }
        btnReg.disabled = false; btnReg.textContent = "ثبت‌نام در رویداد";
        return;
      }
      if (notice) { notice.textContent = "ثبت‌نام با موفقیت انجام شد."; notice.className = "notice notice--success"; }
      btnReg.textContent = "ثبت‌نام شد ✓"; btnReg.disabled = true;
      setTimeout(() => { dialog.close(); loadEvents(); }, 1200);
    } catch { if (notice) { notice.textContent = "خطا در ارتباط."; notice.className = "notice notice--error"; } btnReg.disabled = false; btnReg.textContent = "ثبت‌نام در رویداد"; }
  });
  const btnUnreg = $("#btn-unregister");
  if (btnUnreg) btnUnreg.addEventListener("click", async () => {
    btnUnreg.disabled = true;
    try {
      const res = await fetch(`/api/events/${detail.slug || detail.id}/unregister`, { method: "POST", credentials: "include" });
      if (res.ok) { if (notice) { notice.textContent = "ثبت‌نام لغو شد."; notice.className = "notice"; } setTimeout(()=>{dialog.close(); loadEvents();}, 800); }
      else btnUnreg.disabled = false;
    } catch { btnUnreg.disabled = false; }
  });

  dialog.querySelectorAll("[data-close-dialog]").forEach(b => b.addEventListener("click", () => dialog.close()));
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); }, { once: true });
}

async function loadEvents() {
  const container = $("#events-list");
  try {
    const res = await fetch("/api/events?limit=50");
    const data = await res.json();
    if (data.ok) { allEvents = data.items || []; renderEvents(allEvents); }
    else if (container) container.innerHTML = `<p class="muted">خطا در بارگذاری.</p>`;
  } catch {
    if (container) container.innerHTML = `<p class="muted">خطا در ارتباط.</p>`;
  }
}

function boot() {
  loadEvents();
  for (const btn of document.querySelectorAll("[data-event-filters] [data-filter]")) {
    btn.addEventListener("click", () => {
      for (const b of document.querySelectorAll("[data-event-filters] [data-filter]")) b.classList.toggle("is-active", b === btn);
      currentFilter = btn.getAttribute("data-filter") || "all";
      renderEvents(allEvents);
    });
  }
  const search = $("[data-event-search]");
  if (search) search.addEventListener("input", () => renderEvents(allEvents));
  // close dialog
  const dialog = $("#event-dialog");
  if (dialog) {
    dialog.querySelectorAll("[data-close-dialog]").forEach(b => b.addEventListener("click", () => dialog.close()));
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();
