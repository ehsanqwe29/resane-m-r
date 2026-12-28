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
    item.remove();
  }, variant === "error" ? 8000 : 5000);
}

/* ------------------------------------------------------------ scroll reveal */

function initReveal() {
  const items = doc.querySelectorAll(".js-reveal");
  if (!items.length) return;
  if (!("IntersectionObserver" in window) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    items.forEach((el) => el.classList.add("is-visible"));
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      }
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
  );
  items.forEach((el) => observer.observe(el));
  // Failsafe: never leave content hidden if the observer never fires.
  window.setTimeout(() => items.forEach((el) => el.classList.add("is-visible")), 2500);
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

doc.documentElement.classList.add("js");
applyRuntimeConfig();

function boot() {
  initDrawer();
  initReveal();
  initBackToTop();
  const year = doc.querySelector("[data-current-year]");
  if (year) year.textContent = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { year: "numeric" }).format(new Date());
}

if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", boot, { once: true });
else boot();
