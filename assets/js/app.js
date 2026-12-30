/** Shell behaviour: navigation drawer, scroll reveal, toasts, runtime config. */

const doc = document;
const config = () => window.RESANE_CONFIG ?? {};

/* --------------------------------------------------------- runtime config */

/**
 * The static build already writes absolute festival URLs when FESTIVAL_BASE_URL is known.
 * This keeps `data-festival-path` links correct when the container injects the value at
 * start-up instead (same artefact, different environment).
 */
export function applyRuntimeConfig() {
  const base = (config().festivalBaseUrl ?? "").replace(/\/+$/, "");
  for (const link of doc.querySelectorAll("[data-festival-path]")) {
    const basePath = link.getAttribute("data-festival-path") || "/";
    if (base) {
      link.setAttribute("href", `${base}${basePath}`);
      link.setAttribute("rel", "noopener");
      link.setAttribute("target", "_blank");
      link.removeAttribute("data-festival-pending");
    } else {
      // No platform URL configured: keep an internal, informative destination.
      link.setAttribute("data-festival-pending", "true");
    }
  }
}

export function festivalUrl(path = "/") {
  const base = (config().festivalBaseUrl ?? "").replace(/\/+$/, "");
  return base ? `${base}${path}` : null;
}

/* ----------------------------------------------------------------- drawer */

function initDrawer() {
  const drawer = doc.querySelector("[data-drawer]");
  const toggle = doc.querySelector("[data-drawer-toggle]");
  if (!drawer || !toggle) return;

  const panel = drawer.querySelector(".drawer__panel");
  const closeButtons = drawer.querySelectorAll("[data-drawer-close]");
  const lastFocus = { value: null };

  const setOpen = (open) => {
    drawer.setAttribute("data-open", String(open));
    drawer.setAttribute("aria-hidden", String(!open));
    toggle.setAttribute("aria-expanded", String(open));
    doc.documentElement.classList.toggle("is-locked", open);
    if (open) {
      lastFocus.value = doc.activeElement;
      const focusables = panel.querySelectorAll(
        'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      (focusables[0] ?? panel).focus();
    } else if (lastFocus.value instanceof HTMLElement) {
      lastFocus.value.focus();
    }
  };

  toggle.addEventListener("click", () => setOpen(drawer.getAttribute("data-open") !== "true"));
  closeButtons.forEach((button) => button.addEventListener("click", () => setOpen(false)));

  doc.addEventListener("keydown", (event) => {
    if (drawer.getAttribute("data-open") !== "true") return;
    if (event.key === "Escape") {
      setOpen(false);
      return;
    }
    if (event.key !== "Tab") return;
    // Keep keyboard focus inside the drawer while it is open.
    const focusables = [...panel.querySelectorAll('a[href], button:not([disabled]), input, select, textarea')].filter(
      (el) => el.offsetParent !== null,
    );
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && doc.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && doc.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  // A same-page hash link should close the menu it was chosen from.
  panel.addEventListener("click", (event) => {
    if (event.target.closest("a")) setOpen(false);
  });

  setOpen(drawer.getAttribute("data-open") === "true");

  // Close an open drawer if the viewport grows into the desktop navigation.
  const desktop = window.matchMedia("(min-width: 80rem)");
  desktop.addEventListener("change", (event) => {
    if (event.matches && drawer.getAttribute("data-open") === "true") setOpen(false);
  });
}

/* ------------------------------------------------------------------ toasts */

let toastRegion;

export function toast(message, variant = "info") {
  if (!toastRegion) {
    toastRegion = doc.createElement("div");
    toastRegion.className = "toast-region";
    toastRegion.setAttribute("role", "status");
    toastRegion.setAttribute("aria-live", "polite");
    doc.body.append(toastRegion);
  }
  const item = doc.createElement("div");
  item.className = variant === "error" ? "toast toast--error" : "toast";
  item.textContent = message;
  toastRegion.append(item);
  window.setTimeout(() => {
    item.classList.add("is-leaving");
    window.setTimeout(() => item.remove(), 280);
  }, variant === "error" ? 8000 : 5000);
}

/* ------------------------------------------------------------ scroll reveal */

/* Unified scroll reveal: explicit .js-reveal elements plus the shared
 * card/section blocks of every page are armed with a sibling stagger
 * (--reveal-delay, 70ms steps capped at 350ms). Dynamically rendered
 * lists (events, books, workshops…) are picked up by a MutationObserver
 * scoped to <main>, so filtered re-renders animate the same way.
 * Classes are removed once the entrance finishes so hover transitions
 * on the same element are never delayed by the reveal. */
const REVEAL_SELECTOR =
  ".js-reveal, .section-head, .card, .event-card, .festival-card, .book-card, .product-card, .gallery-item, .gateway-card, .stat, .step";

function initReveal() {
  const main = doc.querySelector("main") ?? doc.body;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const scrub = (el) => {
    el.classList.remove("js-reveal", "is-visible");
    el.style.removeProperty("--reveal-delay");
  };

  if (!("IntersectionObserver" in window) || reduceMotion) {
    // No animation wanted/possible: everything is simply visible,
    // including blocks rendered later by page scripts.
    const showAll = (root) => {
      if (root instanceof Element && root.matches?.(REVEAL_SELECTOR)) {
        root.classList.add("js-reveal", "is-visible");
      }
      root.querySelectorAll?.(REVEAL_SELECTOR).forEach((el) => el.classList.add("js-reveal", "is-visible"));
    };
    showAll(main);
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) if (node instanceof Element) showAll(node);
      }
    }).observe(main, { childList: true, subtree: true });
    return;
  }

  const counts = new Map();
  const armed = new WeakSet();

  const reveal = (el) => {
    el.classList.add("is-visible");
    const delay = Number.parseInt(el.style.getPropertyValue("--reveal-delay"), 10) || 0;
    window.setTimeout(() => scrub(el), delay + 550);
  };

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          reveal(entry.target);
          observer.unobserve(entry.target);
        }
      }
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
  );

  const arm = (el) => {
    if (armed.has(el) || el.closest(".site-header, .site-footer, .drawer")) return;
    armed.add(el);
    const parent = el.parentElement ?? main;
    const index = counts.get(parent) ?? 0;
    counts.set(parent, index + 1);
    el.classList.add("js-reveal");
    el.style.setProperty("--reveal-delay", `${Math.min(index * 70, 350)}ms`);
    observer.observe(el);
  };

  const collect = (root) => {
    if (root instanceof Element && root.matches?.(REVEAL_SELECTOR)) arm(root);
    root.querySelectorAll?.(REVEAL_SELECTOR).forEach(arm);
  };

  collect(main);

  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) if (node instanceof Element) collect(node);
    }
  }).observe(main, { childList: true, subtree: true });

  // Failsafe: never leave content hidden if the observer never fires.
  window.setTimeout(() => {
    doc.querySelectorAll(".js-reveal:not(.is-visible)").forEach((el) => {
      el.classList.add("is-visible");
      window.setTimeout(() => scrub(el), 600);
    });
  }, 2500);
}

/* --------------------------------------------------------- header shadow */

function initHeaderScroll() {
  const header = doc.querySelector(".site-header");
  if (!header) return;
  let ticking = false;
  const update = () => {
    header.classList.toggle("is-scrolled", window.scrollY > 8);
    ticking = false;
  };
  window.addEventListener(
    "scroll",
    () => {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(update);
      }
    },
    { passive: true },
  );
  update();
}

/* -------------------------------------------------------------- back to top */

function initBackToTop() {
  const button = doc.querySelector("[data-back-to-top]");
  if (!button) return;
  button.addEventListener("click", () => {
    window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    const skip = doc.querySelector("main h1");
    if (skip) skip.setAttribute("tabindex", "-1");
    skip?.focus?.({ preventScroll: true });
  });
}

/* --------------------------------------------------------------------- boot */

function escapeHtml2(s) { return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
async function syncAuthUI() {
  try {
    const res = await fetch("/api/auth/me", { credentials: "include" });
    const data = await res.json();
    const user = data?.user;
    if (!user) return;
    for (const el of doc.querySelectorAll("[data-auth-link]")) {
      el.href = "account.html";
      el.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#icon-user"></use></svg><span>` + escapeHtml2((user.fullName||"حساب من").split(" ")[0]) + `</span>`;
    }
    for (const slot of doc.querySelectorAll("[data-drawer-auth]")) {
      slot.innerHTML = `<a class="btn btn--primary btn--block" href="account.html"><svg class="icon" aria-hidden="true"><use href="#icon-user"></use></svg><span>حساب کاربری</span></a><a class="btn btn--outline btn--block" href="events.html">رویدادها</a>`;
    }
    const cta = doc.querySelector("[data-auth-cta]");
    if (cta) { cta.href = "account.html"; cta.textContent = "حساب کاربری"; }
  } catch {}
}
async function loadAnnouncement() {
  try {
    const res = await fetch("/api/announcements");
    const data = await res.json();
    const ann = data?.announcement;
    const bar = doc.querySelector("[data-announce-bar]");
    if (!bar || !ann?.text) return;
    // per-session dismissal only
    const textEl = bar.querySelector("[data-announce-text]");
    if (textEl) {
      if (ann.link) textEl.innerHTML = `<a href="` + escapeHtml2(ann.link) + `">` + escapeHtml2(ann.text) + `</a>`;
      else textEl.textContent = ann.text;
    }
    bar.hidden = false;
    const dismissBtn = bar.querySelector("[data-announce-dismiss]");
    if (dismissBtn) dismissBtn.addEventListener("click", () => { bar.hidden = true; });
  } catch {}
}
function initDemoBadge() {
  const isDemo = doc.documentElement.hasAttribute("data-demo") || location.hostname.includes("demo") || location.pathname.includes("demo-preview");
  if (!isDemo) return;
  const slot = doc.querySelector("[data-demo-slot]");
  if (slot) slot.innerHTML = `<span class="demo-badge"><svg class="icon" aria-hidden="true"><use href="#icon-info"></use></svg> نسخه نمایشی</span>`;
}
function trackPageView() {
  try { fetch("/api/pageview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: location.pathname }), credentials: "include" }).catch(()=>{}); } catch {}
}

doc.documentElement.classList.add("js");
applyRuntimeConfig();

function boot() {
  initDrawer();
  initReveal();
  initHeaderScroll();
  initBackToTop();
  initDemoBadge();
  syncAuthUI();
  loadAnnouncement();
  trackPageView();
  const year = doc.querySelector("[data-current-year]");
  if (year) year.textContent = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { year: "numeric" }).format(new Date());
}

if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", boot, { once: true });
else boot();
