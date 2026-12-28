/** Pure helpers — no DOM access, so they are unit-testable in Node. */

const FA_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];

/** Converts ASCII/Arabic-Indic digits to Persian digits for display. */
export function toPersianDigits(value) {
  return String(value ?? "").replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]).replace(/[٠-٩]/g, (d) => FA_DIGITS["٠١٢٣٤٥٦٧٨٩".indexOf(d)]);
}

/** Converts Persian/Arabic-Indic digits and separators to plain ASCII digits. */
export function toAsciiDigits(value) {
  return String(value ?? "")
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[,٬\s]/g, "");
}

/** Iranian mobile number in national format, or null. */
export function normalizeMobile(value) {
  const digits = toAsciiDigits(value).replace(/[^\d+]/g, "").replace(/^\+98/, "0").replace(/^0098/, "0");
  return /^09\d{9}$/.test(digits) ? digits : null;
}

export function formatMoney(amount) {
  const rounded = Math.max(0, Math.round(Number(amount) || 0));
  return `${toPersianDigits(rounded.toLocaleString("en-US"))} تومان`;
}

/**
 * The site speaks in Iranian time: dates are always rendered in the Tehran
 * timezone so two managers on different devices see the same wall clock.
 */
export const SITE_TIME_ZONE = "Asia/Tehran";

const jalali = (options) => new Intl.DateTimeFormat("fa-IR-u-ca-persian", { timeZone: SITE_TIME_ZONE, ...options });

/** Jalali (Persian calendar) date from an ISO string, e.g. «۱۲ مهر ۱۴۰۴». */
export function formatJalaliDate(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return jalali({ day: "numeric", month: "long", year: "numeric" }).format(date);
}

/** Jalali date plus the clock time, e.g. «۱۲ مهر ۱۴۰۴، ساعت ۱۴:۰۵». */
export function formatJalaliDateTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const day = jalali({ day: "numeric", month: "long", year: "numeric" }).format(date);
  const clock = jalali({ hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
  return `${day}، ساعت ${clock}`;
}

/**
 * Derives the public status of a festival entry.
 * Dates are optional: an entry without dates is explicitly "upcoming", never invented.
 */
export function festivalStatus(entry, now = new Date()) {
  if (entry.status === "closed" || entry.status === "archived") return "closed";
  const start = entry.submissionStart ? new Date(entry.submissionStart) : null;
  const end = entry.submissionEnd ? new Date(entry.submissionEnd) : null;
  if (start && end) {
    if (now < start) return "upcoming";
    if (now > end) return "closed";
    return "open";
  }
  if (end && now > end) return "closed";
  return entry.registrationOpen ? "open" : "upcoming";
}

export const STATUS_LABELS = {
  open: "ثبت‌نام باز است",
  upcoming: "فراخوان در دست انتشار",
  judging: "در حال داوری",
  closed: "بسته شده",
};

/** Human readable remaining time until a deadline, or "" when there is none. */
export function remainingLabel(endIso, now = new Date()) {
  if (!endIso) return "";
  const end = new Date(endIso);
  if (Number.isNaN(end.getTime())) return "";
  const diff = end.getTime() - now.getTime();
  if (diff <= 0) return "مهلت پایان یافته است";
  const days = Math.floor(diff / 86_400_000);
  const hours = Math.floor((diff % 86_400_000) / 3_600_000);
  if (days >= 1) return `${toPersianDigits(days)} روز مانده`;
  if (hours >= 1) return `${toPersianDigits(hours)} ساعت مانده`;
  return "کمتر از یک ساعت مانده";
}
