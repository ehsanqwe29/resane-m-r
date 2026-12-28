/** Gallery: category filter + native <dialog> lightbox with keyboard support. */
import { toPersianDigits } from "./lib/dates.js";

const grid = document.querySelector("[data-gallery-grid]");
if (grid) {
  const items = [...grid.querySelectorAll("[data-gallery-item]")];
  const chips = [...document.querySelectorAll("[data-filter]")];
  const counter = document.querySelector("[data-gallery-count]");
  const empty = document.querySelector("[data-gallery-empty]");
  let active = "all";

  const apply = () => {
    let visible = 0;
    for (const item of items) {
      const show = active === "all" || item.getAttribute("data-category") === active;
      item.hidden = !show;
      if (show) visible += 1;
    }
    if (counter) counter.textContent = toPersianDigits(visible);
    if (empty) empty.hidden = visible !== 0;
  };

  chips.forEach((chip) => {
    chip.addEventListener("click", () => {
      active = chip.getAttribute("data-filter") ?? "all";
      chips.forEach((other) => other.setAttribute("aria-pressed", String(other === chip)));
      apply();
    });
  });
  apply();

  const dialog = document.querySelector("[data-lightbox]");
  const image = dialog?.querySelector("[data-lightbox-image]");
  const caption = dialog?.querySelector("[data-lightbox-caption]");
  const closeButton = dialog?.querySelector("[data-lightbox-close]");

  const openable = items.filter((item) => item.querySelector("[data-lightbox-src]"));
  let index = -1;

  const show = (position) => {
    if (!openable.length) return;
    index = (position + openable.length) % openable.length;
    const item = openable[index];
    const source = item.querySelector("[data-lightbox-src]");
    if (image && source) {
      image.src = source.getAttribute("data-lightbox-src");
      image.alt = item.getAttribute("data-title") ?? "";
    }
    if (caption) caption.textContent = item.getAttribute("data-title") ?? "";
  };

  if (dialog && image) {
    document.querySelectorAll("[data-lightbox-open]").forEach((button) => {
      button.addEventListener("click", () => {
        const item = button.closest("[data-gallery-item]");
        if (!item?.querySelector("[data-lightbox-src]")) return;
        show(openable.indexOf(item));
        dialog.showModal();
      });
    });

    closeButton?.addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        show(index + 1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        show(index - 1);
      }
    });
  }
}
