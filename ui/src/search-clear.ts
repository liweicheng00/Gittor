// A search field with a clear button (✕) at its right end. The button shows while the field has text.

import { h, icon } from "./dom";

/** Puts `input` in a box with a clear button. A click on the button empties the field, sends an
 * `input` event, and keeps the focus in the field. */
export function withClear(input: HTMLInputElement): HTMLElement {
  const btn = h("button", { class: "search-clear", type: "button", title: "Clear", "aria-label": "Clear" }, icon("close"));
  const sync = () => (btn.hidden = !input.value);
  input.addEventListener("input", sync);
  // A change of the value from code sends no event: check again when the field gets or loses the focus.
  input.addEventListener("focus", sync);
  input.addEventListener("blur", sync);
  btn.addEventListener("mousedown", (e) => e.preventDefault());
  btn.addEventListener("click", () => {
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  });
  sync();
  return h("span", { class: "search-box" }, input, btn);
}
