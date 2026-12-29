/* میم ر — account page */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

function esc(s) { return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }

async function loadAccount() {
  const loading = $("#account-loading");
  const content = $("#account-content");
  const guest = $("#account-guest");
  const welcome = $("#account-welcome");

  let me;
  try {
    const res = await fetch("/api/auth/me", { credentials: "include" });
    const data = await res.json();
    me = data?.user;
  } catch { me = null; }

  if (!me) {
    if (loading) loading.hidden = true;
    if (guest) guest.hidden = false;
    return;
  }

  if (loading) loading.hidden = true;
  if (content) content.hidden = false;
  if (welcome) welcome.textContent = `سلام ${me.fullName} عزیز — خوش آمدید.`;

  // profile
  const details = $("#profile-details");
  if (details) {
    details.innerHTML = `
      <div class="detail-row"><dt>نام</dt><dd>${esc(me.fullName)}</dd></div>
      <div class="detail-row"><dt>ایمیل</dt><dd dir="ltr">${esc(me.email || "—")}</dd></div>
      <div class="detail-row"><dt>موبایل</dt><dd dir="ltr">${esc(me.mobile || "—")}</dd></div>
      <div class="detail-row"><dt>نقش</dt><dd>${me.role === "admin" ? "مدیر" : "کاربر"}</dd></div>
      ${me.role === "admin" ? `<div class="detail-row"><dt>پنل مدیریت</dt><dd><a href="admin.html">رفتن به پنل →</a></dd></div>` : ""}
    `;
  }

  // dashboard data
  try {
    const res = await fetch("/api/my/dashboard", { credentials: "include" });
    const data = await res.json();
    if (data.ok) {
      renderRegistrations(data.registrations || []);
      renderRequests(data.requests || []);
    }
  } catch {
    // fallback to separate calls
    try {
      const r2 = await fetch("/api/my/registrations", { credentials: "include" });
      const d2 = await r2.json();
      renderRegistrations(d2.items || []);
    } catch {}
    try {
      const r3 = await fetch("/api/event-requests", { credentials: "include" });
      const d3 = await r3.json();
      renderRequests(d3.items || []);
    } catch {}
  }

  // edit profile
  const btnEdit = $("#btn-edit-profile");
  const form = $("#profile-form");
  const btnCancel = $("#btn-cancel-edit");
  if (btnEdit && form) {
    btnEdit.addEventListener("click", () => {
      form.fullName.value = me.fullName || "";
      form.email.value = me.email || "";
      form.hidden = false;
      details.hidden = true;
    });
  }
  if (btnCancel && form) {
    btnCancel.addEventListener("click", () => { form.hidden = true; if (details) details.hidden = false; });
  }
  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const notice = $("#profile-notice");
      try {
        const res = await fetch("/api/auth/profile", {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ fullName: form.fullName.value.trim(), email: form.email.value.trim() || null }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) { if (notice) { notice.textContent = data.error || "خطا"; notice.className = "notice notice--error"; } return; }
        location.reload();
      } catch { if (notice) { notice.textContent = "خطا در ارتباط."; notice.className = "notice notice--error"; } }
    });
  }

  // logout
  const btnLogout = $("#btn-logout");
  if (btnLogout) {
    btnLogout.addEventListener("click", async () => {
      await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
      location.href = "index.html";
    });
  }
}

function renderRegistrations(items) {
  const container = $("#account-registrations");
  const empty = $("#account-regs-empty");
  if (!container) return;
  const active = items.filter(r => r.status === "registered");
  if (!active.length) { container.innerHTML = ""; if (empty) empty.hidden = false; return; }
  if (empty) empty.hidden = true;
  container.innerHTML = active.map(r => `
    <div class="card">
      <h3>${esc(r.eventTitle || r.title || "رویداد")}</h3>
      <p class="card__text">${esc(r.eventDate || r.createdAt || "")} · <a href="events.html">مشاهده</a></p>
      <span class="pill pill--gold">ثبت‌نام شده</span>
    </div>
  `).join("");
}

function renderRequests(items) {
  const container = $("#account-requests");
  const empty = $("#account-reqs-empty");
  if (!container) return;
  const label = { pending: "در انتظار بررسی", approved: "تأیید شده", rejected: "رد شده", needs_revision: "نیازمند اصلاح", published: "منتشر شده" };
  if (!items.length) { container.innerHTML = ""; if (empty) empty.hidden = false; return; }
  if (empty) empty.hidden = true;
  container.innerHTML = items.map(r => `
    <div class="card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">
        <h3>${esc(r.title)}</h3>
        <span class="pill">${esc(label[r.status] || r.status)}</span>
      </div>
      <p class="card__text">${esc((r.description || "").slice(0, 120))}</p>
      ${r.adminNote ? `<p class="field__hint" style="background:var(--accent-muted);padding:0.4rem 0.6rem;border-radius:8px;">پاسخ مدیر: ${esc(r.adminNote)}</p>` : ""}
    </div>
  `).join("");
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", loadAccount);
else loadAccount();
