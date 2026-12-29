/* میم ر — auth: login + register */

const $ = (s, r = document) => r.querySelector(s);

function showNotice(el, msg, isError = false) {
  if (!el) return;
  el.textContent = msg;
  el.className = isError ? "notice notice--error" : "notice";
  if (!msg) el.className = "notice";
}

function fieldError(form, name, msg) {
  const el = form.querySelector(`[data-error-for="${name}"]`);
  if (el) el.textContent = msg || "";
  const input = form.querySelector(`[name="${name}"]`);
  if (input) input.setAttribute("aria-invalid", msg ? "true" : "false");
}

async function handleLogin(e) {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector("[data-submit]");
  const notice = $("#login-notice");
  const identifier = form.identifier?.value?.trim();
  const password = form.password?.value || "";

  let hasErr = false;
  if (!identifier) { fieldError(form, "identifier", "الزامی است."); hasErr = true; } else fieldError(form, "identifier", "");
  if (!password) { fieldError(form, "password", "رمز عبور الزامی است."); hasErr = true; } else fieldError(form, "password", "");
  if (hasErr) return;

  if (btn) { btn.disabled = true; btn.textContent = "در حال ورود…"; }
  showNotice(notice, "");
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ identifier, password }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      showNotice(notice, data.error || "ورود ناموفق بود.", true);
      if (data.fields) for (const [k, v] of Object.entries(data.fields)) fieldError(form, k, v);
      return;
    }
    showNotice(notice, "ورود موفق — در حال انتقال…");
    // check if admin
    if (data.user?.role === "admin") location.href = "admin.html";
    else location.href = "account.html";
  } catch {
    showNotice(notice, "خطا در ارتباط با سرور.", true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "ورود"; }
  }
}

async function handleRegister(e) {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector("[data-submit]");
  const notice = $("#register-notice");

  const fullName = form.fullName?.value?.trim() || "";
  const email = form.email?.value?.trim() || "";
  const mobile = form.mobile?.value?.trim() || "";
  const password = form.password?.value || "";
  const confirm = form.confirmPassword?.value || "";

  // clear errors
  for (const f of ["fullName","email","mobile","password","confirmPassword"]) fieldError(form, f, "");
  let hasErr = false;
  if (fullName.length < 2) { fieldError(form, "fullName", "نام کوتاه است."); hasErr = true; }
  if (!email && !mobile) { fieldError(form, "email", "ایمیل یا موبایل الزامی است."); hasErr = true; }
  if (password.length < 8) { fieldError(form, "password", "حداقل ۸ نویسه."); hasErr = true; }
  if (password !== confirm) { fieldError(form, "confirmPassword", "تطابق ندارد."); hasErr = true; }
  if (hasErr) return;

  if (btn) { btn.disabled = true; btn.textContent = "در حال ثبت‌نام…"; }
  showNotice(notice, "");
  try {
    const res = await fetch("/api/auth/register", {
      method: "POST", headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ fullName, email: email || null, mobile: mobile || null, password, confirmPassword: confirm }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      showNotice(notice, data.error || "ثبت‌نام ناموفق بود.", true);
      if (data.fields) for (const [k, v] of Object.entries(data.fields)) fieldError(form, k, v);
      return;
    }
    showNotice(notice, "ثبت‌نام موفق — در حال انتقال…");
    location.href = "account.html";
  } catch {
    showNotice(notice, "خطا در ارتباط با سرور.", true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "ثبت‌نام"; }
  }
}

function boot() {
  const loginForm = $("#login-form");
  if (loginForm) loginForm.addEventListener("submit", handleLogin);
  const regForm = $("#register-form");
  if (regForm) regForm.addEventListener("submit", handleRegister);
  // If already logged in, redirect
  (async () => {
    try {
      const res = await fetch("/api/auth/me", { credentials: "include" });
      const data = await res.json();
      if (data?.user) {
        // already logged in — if on login/register, optionally show message
        // don't auto-redirect to avoid loop during testing
      }
    } catch {}
  })();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();
