/** Festival cards: status, deadline and countdown — all derived from real dates. */
import { festivalStatus, formatJalaliDate, remainingLabel, STATUS_LABELS } from "./lib/dates.js";

function decorate(card) {
  const entry = {
    status: card.getAttribute("data-status") || "upcoming",
    submissionStart: card.getAttribute("data-start") || null,
    submissionEnd: card.getAttribute("data-end") || null,
    registrationOpen: card.getAttribute("data-registration") === "true",
  };
  const status = festivalStatus(entry);
  card.setAttribute("data-computed-status", status);

  const pill = card.querySelector("[data-status-pill]");
  if (pill) {
    pill.textContent = STATUS_LABELS[status] ?? STATUS_LABELS.upcoming;
    pill.className = `pill ${status === "open" ? "" : status === "closed" ? "pill--muted" : "pill--gold"}`.trim();
  }

  const deadline = card.querySelector("[data-deadline]");
  if (deadline) {
    if (entry.submissionEnd) {
      deadline.textContent = `مهلت ارسال اثر: ${formatJalaliDate(entry.submissionEnd)}`;
      const remaining = remainingLabel(entry.submissionEnd);
      const badge = card.querySelector("[data-countdown]");
      if (badge) {
        badge.textContent = remaining;
        badge.hidden = !remaining;
      }
    } else {
      deadline.textContent = "تاریخ فراخوان متعاقباً از طریق همین صفحه و سامانه جشنواره اعلام می‌شود.";
    }
  }

  const start = card.querySelector("[data-start-label]");
  if (start) {
    start.textContent = entry.submissionStart
      ? `آغاز دریافت اثر: ${formatJalaliDate(entry.submissionStart)}`
      : "آغاز دریافت اثر: پس از انتشار فراخوان";
  }

  const cta = card.querySelector("[data-festival-action]");
  if (cta && status === "closed") {
    const label = cta.querySelector("span");
    if (label) label.textContent = "مشاهده آرشیو در سامانه جشنواره";
  }
}

const cards = document.querySelectorAll("[data-festival-card]");
cards.forEach(decorate);
