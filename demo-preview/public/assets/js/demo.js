/* Demo-preview ONLY — never copied to the production site.
 *
 * Safety net for the demo banner: the synced pages already contain the
 * banner markup (and the demo server injects it if a page ever misses it).
 * This script recreates it in-flow at the top of <body> if absent, so the
 * strip is always present yet never floats over page content.
 */
(function () {
  var TEXT = "نسخه نمایشی — اطلاعات این محیط آزمایشی است";
  function ensureBanner() {
    if (document.querySelector(".demo-preview-banner")) return;
    var bar = document.createElement("div");
    bar.className = "demo-preview-banner";
    bar.setAttribute("role", "note");
    var strong = document.createElement("strong");
    strong.textContent = TEXT;
    bar.appendChild(strong);
    if (document.body) document.body.insertBefore(bar, document.body.firstChild);
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureBanner, { once: true });
  } else {
    ensureBanner();
  }
})();
