/**
 * Markup builders executed at build time. Pages stay declarative and every
 * data-driven list (navigation, festivals, workshops, gallery) is rendered to
 * real HTML, so the site is fully usable without JavaScript.
 */
import { festivalStatus, formatJalaliDate, remainingLabel, STATUS_LABELS } from "../src/js/lib/dates.js";

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c]);

export function icon(name, className = "") {
  return `<svg class="${className}" aria-hidden="true" focusable="false"><use href="#icon-${esc(name)}"></use></svg>`;
}

/* --------------------------------------------------------------- navigation */

export function navDesktop(nav, current) {
  const items = nav
    .map((item) => {
      const current_attr = item.key === current ? ' aria-current="page"' : "";
      const feature = item.feature ? " primary-nav__link--feature" : "";
      return `<li><a class="primary-nav__link${feature}" href="${esc(item.href)}"${current_attr}>${esc(item.label)}</a></li>`;
    })
    .join("");
  return `<nav class="primary-nav" aria-label="ناوبری اصلی"><ul class="primary-nav__list">${items}</ul></nav>`;
}

export function navDrawer(nav, current) {
  return nav
    .map((item) => {
      const current_attr = item.key === current ? ' aria-current="page"' : "";
      return `<a class="drawer__link" href="${esc(item.href)}"${current_attr}><span>${esc(item.label)}</span><span aria-hidden="true">‹</span></a>`;
    })
    .join("");
}

export function navBottom(items, current) {
  return items
    .map((item) => {
      const current_attr = item.key === current ? ' aria-current="page"' : "";
      return `<a class="bottom-nav__link" href="${esc(item.href)}"${current_attr}>${icon(item.icon)}<span>${esc(item.label)}</span></a>`;
    })
    .join("");
}

export function footerLinks(links) {
  return links.map((link) => `<a href="${esc(link.href)}">${esc(link.label)}</a>`).join("");
}

/* ---------------------------------------------------------------- festivals */

const statusClass = (status) => (status === "open" ? "pill" : status === "closed" ? "pill pill--muted" : "pill pill--gold");

/**
 * @param {Array} entries festivals.json entries
 * @param {{compact?: boolean}} options
 */
export function festivalCards(entries, { compact = false } = {}) {
  return entries
    .map((entry) => {
      const status = festivalStatus({ ...entry });
      const accent = entry.accent === "mint" ? " festival-card--mint" : "";
      const categories = (entry.categories ?? []).map((c) => `<span class="tag">${esc(c)}</span>`).join("");
      const deadline = entry.submissionEnd
        ? `مهلت ارسال اثر: ${formatJalaliDate(entry.submissionEnd)}`
        : "تاریخ فراخوان متعاقباً از طریق همین صفحه و سامانه جشنواره اعلام می‌شود.";
      const remaining = entry.submissionEnd ? remainingLabel(entry.submissionEnd) : "";
      const startLabel = entry.submissionStart
        ? `آغاز دریافت اثر: ${formatJalaliDate(entry.submissionStart)}`
        : "آغاز دریافت اثر: پس از انتشار فراخوان";
      const path = entry.platformPath ?? "/festivals";
      const href = `{{festivalUrl:${path}}}`;

      return `
        <article class="festival-card${accent}" data-festival-card data-status="${esc(entry.status)}"
          data-start="${esc(entry.submissionStart ?? "")}" data-end="${esc(entry.submissionEnd ?? "")}"
          data-registration="${entry.registrationOpen ? "true" : "false"}">
          <div class="festival-card__head">
            <span class="${statusClass(status)}" data-status-pill>${esc(entry.statusLabel || STATUS_LABELS[status])}</span>
            <span class="tag">${esc(entry.audience)}</span>
          </div>
          <h3 class="festival-card__title">${esc(entry.title)}</h3>
          <p class="festival-card__text">${esc(compact ? entry.summary : entry.description)}</p>
          <div class="chip-list">${categories}</div>
          <div class="festival-card__meta">
            <div>${icon("calendar")}<span data-start-label>${esc(startLabel)}</span></div>
            <div>${icon("clock")}<span data-deadline>${esc(deadline)}</span></div>
            <div>${icon("shield")}<span>داوری تخصصی و در جشنواره‌های حساس، داوری کور</span></div>
          </div>
          ${remaining ? `<span class="tag" data-countdown>${esc(remaining)}</span>` : ""}
          <div class="festival-card__action">
            <a class="btn btn--gold btn--block" href="${href}" data-festival-path="${esc(path)}" data-festival-action>
              ${icon("external")}<span>${esc(entry.actionLabel || "ورود به سامانه جشنواره")}</span>
            </a>
          </div>
        </article>`;
    })
    .join("");
}

export function festivalSteps(steps) {
  return steps
    .map(
      (step) => `
      <li class="step">
        <span class="step__title">${esc(step.title)}</span>
        <span class="step__text">${esc(step.text)}</span>
      </li>`,
    )
    .join("");
}

export function festivalCategories(categories) {
  return categories
    .map(
      (category) => `
      <li class="card card--accent">
        <span class="card__icon">${icon(category.icon)}</span>
        <h3 class="card__title">${esc(category.title)}</h3>
        <p class="card__text">${esc(category.text)}</p>
      </li>`,
    )
    .join("");
}

/* ---------------------------------------------------------------- workshops */

export function workshopChips(categories) {
  return categories
    .map(
      (category, index) => `
      <button type="button" class="chip" data-filter="${esc(category.key)}" aria-pressed="${index === 0 ? "true" : "false"}">
        ${esc(category.label)}
      </button>`,
    )
    .join("");
}

export function workshopCards(items) {
  return items
    .map((item) => {
      const open = item.status === "open";
      const syllabus = (item.syllabus ?? []).map((line) => `<li>${esc(line)}</li>`).join("");
      const action = open
        ? `<button type="button" class="btn btn--primary btn--sm" data-signup="${esc(item.title)}">${icon("check")}<span>ثبت‌نام در دوره</span></button>`
        : `<a class="btn btn--outline btn--sm" href="mim-request.html">${icon("send")}<span>درخواست تجدید دوره</span></a>`;
      return `
      <article class="card card--interactive workshop-card" data-workshop data-category="${esc(item.category)}"
        data-search="${esc(`${item.title} ${item.summary} ${item.categoryLabel} ${item.instructor}`)}">
        <div class="cluster">
          <span class="tag">${esc(item.categoryLabel)}</span>
          <span class="pill ${open ? "" : "pill--muted"}">${esc(item.statusLabel)}</span>
        </div>
        <h3 class="card__title">${esc(item.title)}</h3>
        <p class="card__text">${esc(item.summary)}</p>
        <div class="workshop-meta">
          <div class="workshop-meta__row">${icon("clock")}<span>${esc(item.duration)}</span></div>
          <div class="workshop-meta__row">${icon("user")}<span>${esc(item.instructor)}</span></div>
          <div class="workshop-meta__row">${icon("pin")}<span>${esc(item.format)} — ${esc(item.note)}</span></div>
        </div>
        <details class="accordion">
          <summary class="accordion__summary"><span>سرفصل‌های آموزشی</span>${icon("chevron")}</summary>
          <div class="accordion__body"><ul>${syllabus}</ul></div>
        </details>
        <div class="card__footer">${action}<a class="link-arrow" href="mim-request.html">درخواست برگزاری در مجموعه شما ${icon("arrow")}</a></div>
      </article>`;
    })
    .join("");
}

/* ------------------------------------------------------------------ gallery */

export function galleryChips(categories) {
  return categories
    .map(
      (category, index) => `
      <button type="button" class="chip" data-filter="${esc(category.key)}" aria-pressed="${index === 0 ? "true" : "false"}">
        ${esc(category.label)}
      </button>`,
    )
    .join("");
}

export function galleryItems(items) {
  return items
    .map((item) => {
      const hasImage = Boolean(item.image);
      const media = hasImage
        ? `<button type="button" class="gallery-item__media" data-lightbox-open aria-label="نمایش بزرگ تصویر ${esc(item.title)}">
             <img src="${esc(item.image)}" alt="${esc(item.alt || item.title)}" loading="lazy" decoding="async" width="800" height="500">
           </button>`
        : `<div class="gallery-item__media">
             <div class="gallery-item__placeholder">${icon("camera")}<span>تصویر این رویداد منتشر نشده است</span></div>
           </div>`;
      return `
      <article class="gallery-item" data-gallery-item data-category="${esc(item.category)}" data-title="${esc(item.title)}">
        ${hasImage ? `<span hidden data-lightbox-src="${esc(item.image)}"></span>` : ""}
        ${media}
        <div class="gallery-item__body">
          <span class="tag">${esc(item.categoryLabel)}</span>
          <h3 class="gallery-item__title">${esc(item.title)}</h3>
          <p class="gallery-item__text">${esc(item.text)}</p>
        </div>
      </article>`;
    })
    .join("");
}

/* -------------------------------------------------------------------- misc */

export function stats(items) {
  return items
    .map(
      (item) => `
      <li class="stat">
        <span class="stat__value">${esc(item.value)}</span>
        <span class="stat__label">${esc(item.label)}</span>
      </li>`,
    )
    .join("");
}

export function tags(items) {
  return items.map((item) => `<li class="tag">${esc(item)}</li>`).join("");
}
