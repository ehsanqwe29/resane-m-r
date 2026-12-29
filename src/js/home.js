/**
 * Homepage motion: header state, subtle parallax and a soft page transition.
 * Everything here is progressive: without JavaScript the page is fully readable,
 * and with reduced motion the parallax and transitions are switched off.
 */

const doc = document;
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/* ------------------------------------------------------------ header state */

function initHeaderState() {
  const header = doc.querySelector(".site-header");
  if (!header) return;
  const update = () => header.classList.toggle("is-scrolled", window.scrollY > 24);
  update();
  window.addEventListener("scroll", update, { passive: true });
}

/* ------------------------------------------------------------- parallax */

function initParallax() {
  const layers = [...doc.querySelectorAll("[data-parallax-layer]")];
  if (!layers.length || reduceMotion.matches) return;

  let frame = 0;
  const render = () => {
    frame = 0;
    const viewport = window.innerHeight;
    for (const layer of layers) {
      const box = layer.parentElement.getBoundingClientRect();
      if (box.bottom < -viewport || box.top > viewport * 2) continue;
      // progress: -1 when the section leaves at the top, +1 when it enters at the bottom
      const progress = (box.top + box.height / 2 - viewport / 2) / (viewport / 2 + box.height / 2);
      const shift = Math.max(-1, Math.min(1, progress)) * -6; // percent-based, stays inside the crop
      layer.style.setProperty("--py", `${shift.toFixed(2)}%`);
    }
  };
  const request = () => {
    if (!frame) frame = window.requestAnimationFrame(render);
  };
  render();
  window.addEventListener("scroll", request, { passive: true });
  window.addEventListener("resize", request);
}

/* ------------------------------------------------------- page transition */

function initPageTransition() {
  if (reduceMotion.matches) return;
  doc.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.("a[href]");
    if (!link || link.target || link.hasAttribute("download")) return;
    const url = new URL(link.href, window.location.href);
    if (url.origin !== window.location.origin) return;
    if (url.pathname === window.location.pathname && url.hash) return; // in-page anchor
    event.preventDefault();
    doc.body.classList.add("is-leaving");
    window.setTimeout(() => {
      window.location.href = url.href;
    }, 260);
  });
  // Returning with the back button must never leave the page faded out.
  window.addEventListener("pageshow", () => doc.body.classList.remove("is-leaving"));
}

function boot() {
  initHeaderState();
  initParallax();
  initPageTransition();
}

if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", boot, { once: true });
else boot();
