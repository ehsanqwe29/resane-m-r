/**
 * Progressive form submission for every public request form.
 * Real behaviour only: values are posted to the Resane123 API, validated on the
 * client for fast feedback and again on the server (the server is the authority).
 */
import { formatMoney, normalizeMobile, toAsciiDigits, toPersianDigits } from "./lib/dates.js";
import { estimateEvent, FORMAT_LABELS, ORG_LABELS } from "./lib/tariffs.js";

const NOTICE_TEXT = {
  network: "ارتباط با سرور برقرار نشد. لطفاً اتصال اینترنت را بررسی کنید یا درخواست خود را از طریق واتساپ/تلفن ثبت کنید.",
  unavailable: "ثبت برخط در این نسخه از سایت فعال نیست. درخواست خود را از طریق واتساپ یا تلفن دفتر مرکزی ثبت کنید.",
  rate: "درخواست‌های ارسالی شما بیش از حد مجاز است. لطفاً چند دقیقه بعد دوباره تلاش کنید.",
  generic: "ارسال درخواست انجام نشد. لطفاً دوباره تلاش کنید.",
};

const VALUE_RULES = {
  mobile: (value) => (normalizeMobile(value) ? "" : "شماره همراه باید ۱۱ رقم و با ۰۹ آغاز شود."),
  name: (value) => (value.trim().length >= 3 ? "" : "نام را کامل وارد کنید."),
  text: (value) => (value.trim().length >= 5 ? "" : "توضیح کوتاه‌تری بنویسید (حداقل ۵ نویسه)."),
  participants: (value) => {
    const count = Number(toAsciiDigits(value));
    return Number.isInteger(count) && count >= 1 && count <= 500 ? "" : "تعداد شرکت‌کنندگان باید بین ۱ و ۵۰۰ نفر باشد.";
  },
  futureDate: (value) => {
    const date = new Date(`${value}T00:00:00`);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return date.getTime() >= today.getTime() ? "" : "تاریخ برگزاری باید امروز یا بعد از آن باشد.";
  },
  email: (value) => (!value || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) ? "" : "قالب رایانامه درست نیست."),
};

function fieldError(element) {
  const name = element.getAttribute("name");
  const slot = document.querySelector(`[data-error-for="${name}"]`);
  return slot;
}

function setError(element, message) {
  const slot = fieldError(element);
  if (slot) slot.textContent = message;
  element.setAttribute("aria-invalid", message ? "true" : "false");
}

function validateField(element) {
  if (!element.name || element.disabled) return "";
  const value = element.type === "checkbox" ? (element.checked ? "on" : "") : element.value;
  if (element.required && !value.trim()) {
    if (element.type === "checkbox") return "برای ادامه، این مورد را تأیید کنید.";
    return "این فیلد الزامی است.";
  }
  if (!value.trim()) return "";
  const rule = element.getAttribute("data-rule");
  if (rule && VALUE_RULES[rule]) return VALUE_RULES[rule](value);
  const minLength = Number(element.getAttribute("minlength") || 0);
  if (minLength && value.trim().length < minLength) return `حداقل ${toPersianDigits(minLength)} نویسه لازم است.`;
  return "";
}

function collect(form) {
  const data = {};
  for (const element of form.elements) {
    if (!element.name || element.disabled) continue;
    if (element.type === "checkbox") {
      data[element.name] = element.checked ? "on" : "";
    } else if (element.type === "radio") {
      if (element.checked) data[element.name] = element.value;
    } else if (element.type === "file") {
      continue;
    } else {
      data[element.name] = element.value.trim();
    }
  }
  return data;
}

/** A human-readable summary used for the WhatsApp fallback. */
function whatsappSummary(kind, data) {
  const labels = {
    "mim-request": "درخواست رویداد میم‌رسانه",
    "workshop-signup": "ثبت‌نام در کارگاه",
    "faeraneh-join": "عضویت در هسته دختران فائرانه",
    newsletter: "عضویت در باشگاه انسان‌رسانه",
    "library-order": "درخواست تهیه کتاب/فیلم آموزشی",
  };
  const lines = [`${labels[kind] ?? "درخواست"} — رسانه تراز`];
  if (data.workshop) lines.push(`کارگاه: ${data.workshop}`);
  if (data.item) lines.push(`محصول: ${data.item}`);
  if (data.orgName) lines.push(`مجموعه: ${data.orgName}`);
  if (data.orgType && ORG_LABELS[data.orgType]) lines.push(`نوع مجموعه: ${ORG_LABELS[data.orgType]}`);
  if (data.format && FORMAT_LABELS[data.format]) lines.push(`شیوه برگزاری: ${FORMAT_LABELS[data.format]}`);
  if (data.participants) lines.push(`تعداد نفرات: ${toPersianDigits(data.participants)}`);
  if (data.eventDate) lines.push(`تاریخ پیشنهادی: ${toPersianDigits(data.eventDate)}`);
  if (data.fullName) lines.push(`نام: ${data.fullName}`);
  if (data.mobile) lines.push(`همراه: ${toPersianDigits(normalizeMobile(data.mobile) ?? data.mobile)}`);
  if (data.city) lines.push(`شهر: ${data.city}`);
  if (data.message) lines.push(`توضیح: ${data.message}`);
  return lines.join("\n");
}

function whatsappLink(data, kind) {
  const number = document.body.getAttribute("data-whatsapp") || "";
  return `https://wa.me/${number}?text=${encodeURIComponent(whatsappSummary(kind, data))}`;
}

function showNotice(form, message, variant = "error") {
  const notice = form.querySelector("[data-form-notice]");
  if (!notice) return;
  notice.className = `notice notice--${variant === "error" ? "error" : "info"}`;
  notice.textContent = message;
}

function setBusy(form, busy) {
  const button = form.querySelector("[data-submit]");
  if (!button) return;
  form.setAttribute("aria-busy", String(busy));
  button.classList.toggle("is-busy", busy);
  if (!button.dataset.label) button.dataset.label = button.textContent.trim();
  button.textContent = busy ? "در حال ارسال…" : button.dataset.label;
}

function applyEstimate(form, data) {
  const panel = document.querySelector("[data-estimate]");
  if (!panel) return;
  const estimate = estimateEvent({
    orgType: data.orgType,
    format: data.format || "in_person",
    participants: data.participants,
  });
  const set = (selector, value) => {
    const el = panel.querySelector(selector);
    if (el) el.textContent = value;
  };
  set("[data-estimate-base]", formatMoney(estimate.base));
  set("[data-estimate-count]", toPersianDigits(estimate.participants));
  set("[data-estimate-per-person]", formatMoney(estimate.perPerson * estimate.participants));
  set("[data-estimate-discount-label]", estimate.discountLabel);
  set("[data-estimate-discount]", `− ${formatMoney(estimate.discount)}`);
  set("[data-estimate-total]", formatMoney(estimate.total));
  panel.setAttribute("data-estimate-ready", "true");
}

function resetErrors(form) {
  for (const element of form.querySelectorAll("[aria-invalid='true']")) element.setAttribute("aria-invalid", "false");
  for (const slot of form.querySelectorAll("[data-error-for]")) slot.textContent = "";
  const notice = form.querySelector("[data-form-notice]");
  if (notice) {
    notice.textContent = "";
    notice.className = "notice";
  }
}

async function submit(form, kind, payload) {
  const apiBase = (window.RESANE_CONFIG?.apiBase ?? "/api").replace(/\/+$/, "");
  const response = await fetch(`${apiBase}/requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ ...payload, kind }),
  }).catch(() => null);

  if (!response) return { ok: false, message: NOTICE_TEXT.network };
  if (response.status === 404 || response.status === 405) return { ok: false, message: NOTICE_TEXT.unavailable };
  if (response.status === 429) return { ok: false, message: NOTICE_TEXT.rate };

  const body = await response.json().catch(() => ({}));
  if (!response.ok) return { ok: false, message: body.error || NOTICE_TEXT.generic };
  return { ok: true, reference: body.reference, data: body };
}

function renderSuccess(form, payload, kind, reference) {
  // Scoped to the enclosing dialog when the form lives in one (e.g. workshop signup).
  const success = form.closest("dialog")?.querySelector("[data-form-success]") ?? document.querySelector("[data-form-success]");
  if (!success) {
    showNotice(form, "درخواست شما ثبت شد. همکاران ما به‌زودی تماس می‌گیرند.", "info");
    return;
  }
  success.hidden = false;
  const referenceSlot = success.querySelector("[data-result-reference]");
  if (referenceSlot) referenceSlot.textContent = toPersianDigits(reference ?? "—");
  const fallback = success.querySelector("[data-result-whatsapp]");
  if (fallback) fallback.setAttribute("href", whatsappLink(payload, kind));
  form.hidden = true;
  success.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
  const heading = success.querySelector("h2, h3");
  if (heading) {
    heading.setAttribute("tabindex", "-1");
    heading.focus({ preventScroll: true });
  }
}

export function initForms() {
  const forms = document.querySelectorAll("[data-api-form]");
  if (!forms.length) return;

  for (const form of forms) {
    const kind = form.getAttribute("data-kind") || "contact";

    // Live estimate + live validation feedback for the request form.
    form.addEventListener("input", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.hasAttribute("data-rule") && target.getAttribute("aria-invalid") === "true") {
        setError(target, validateField(target));
      }
      if (form.hasAttribute("data-live-estimate")) applyEstimate(form, collect(form));
    });

    form.addEventListener("change", () => {
      if (form.hasAttribute("data-live-estimate")) applyEstimate(form, collect(form));
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (form.getAttribute("aria-busy") === "true") return;
      resetErrors(form);

      const payload = collect(form);
      if (payload._hp) {
        // Honeypot: pretend success for bots, never hit the API.
        renderSuccess(form, payload, kind, "—");
        return;
      }

      const invalid = [];
      for (const element of form.querySelectorAll("[name][data-rule], [name][required]")) {
        const message = validateField(element);
        setError(element, message);
        if (message) invalid.push(element);
      }
      if (invalid.length) {
        showNotice(form, "برای ارسال، موارد مشخص‌شده را اصلاح کنید.");
        invalid[0].focus({ preventScroll: false });
        invalid[0].scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }

      setBusy(form, true);
      try {
        const result = await submit(form, kind, payload);
        if (!result.ok) {
          showNotice(form, result.message);
          const fallback = form.querySelector("[data-fallback-whatsapp]");
          if (fallback) {
            fallback.hidden = false;
            fallback.setAttribute("href", whatsappLink(payload, kind));
          }
          return;
        }
        renderSuccess(form, payload, kind, result.reference);
      } finally {
        setBusy(form, false);
      }
    });
  }
}

initForms();
