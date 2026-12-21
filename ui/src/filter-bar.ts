// Filter bar above the log: text or hash, author, path, date and branches.

import type { LogFilter } from "./api";
import { branchSections, showBranchPicker, type PickerSection } from "./branch-picker";
import { menuBelow } from "./context-menu";
import { h, icon } from "./dom";

export const DATE_OPTIONS: [string, string][] = [
  ["", "Any date"],
  ["1.day", "Last 24 hours"],
  ["1.week", "Last 7 days"],
  ["1.month", "Last 30 days"],
  ["3.months", "Last 3 months"],
  ["1.year", "Last year"],
];

export function emptyFilter(): LogFilter {
  return { branches: [], hidden: [], author: "", text: "", path: "", since: "" };
}

export class FilterBar {
  readonly el: HTMLElement;
  readonly text: HTMLInputElement;
  private author: HTMLInputElement;
  private path: HTMLInputElement;
  private since: HTMLButtonElement;
  private branchBtn: HTMLButtonElement;
  private branchLabel: HTMLElement;
  private branchClear: HTMLElement;
  private clear: HTMLButtonElement;
  private info: HTMLElement;
  private regexBtn: HTMLButtonElement;
  private caseBtn: HTMLButtonElement;
  private authors: HTMLDataListElement;
  private value: LogFilter = emptyFilter();
  private timer = 0;
  onChange: (f: LogFilter) => void | Promise<void> = () => {};
  /** Called on Enter in the text box; returns true when the text was a commit that the log jumped to. */
  onJump: (query: string) => Promise<boolean> = async () => false;

  constructor() {
    this.text = h("input", { class: "filter-text", placeholder: "Text or hash", spellcheck: false, type: "search" });
    this.authors = h("datalist", { id: "authors" });
    this.author = h("input", { class: "filter-author", placeholder: "User", spellcheck: false, type: "search" });
    this.author.setAttribute("list", "authors");
    this.path = h("input", { class: "filter-path", placeholder: "Path", spellcheck: false, type: "search" });
    this.since = h("button", { class: "filter-button" }, "Date: Any");
    this.branchLabel = h("span", { class: "filter-label" }, "Branch: All");
    this.branchClear = h("span", { class: "filter-x", title: "Show all branches", role: "button", hidden: true }, icon("close"));
    this.branchBtn = h("button", { class: "filter-button" }, this.branchLabel, this.branchClear);
    this.clear = h("button", { class: "filter-clear", title: "Clear all filters", hidden: true }, icon("close"), "Clear");
    this.info = h("span", { class: "filter-info" });
    // The options of the text: a regular expression and the same case. They stay after Clear.
    this.regexBtn = h("button", { class: "filter-opt", title: "Regex" }, ".*");
    this.caseBtn = h("button", { class: "filter-opt", title: "Match Case" }, "Aa");
    this.regexBtn.addEventListener("click", () => this.update({ regex: !this.value.regex }));
    this.caseBtn.addEventListener("click", () => this.update({ matchCase: !this.value.matchCase }));
    for (const input of [this.text, this.author, this.path]) {
      input.addEventListener("input", () => this.debounce());
    }
    this.text.addEventListener("keydown", async (e) => {
      if (e.key !== "Enter") return;
      clearTimeout(this.timer);
      const q = this.text.value.trim();
      // A hash goes to its commit in the log without the text filter. The filter of the input event can
      // already be on: take it off first.
      if (/^[0-9a-f]{4,40}$/i.test(q)) {
        if (this.value.text) await this.set({ ...this.value, text: "" }, true);
        if (await this.onJump(q)) {
          this.text.value = "";
          return;
        }
        this.text.value = q;
      }
      this.update({ text: q });
    });
    this.since.addEventListener("click", () =>
      menuBelow(this.since, DATE_OPTIONS.map(([v, label]) => ({ label, checked: this.value.since === v, action: () => this.update({ since: v }) }))),
    );
    this.branchBtn.addEventListener("click", () => this.branchMenu());
    this.branchClear.addEventListener("click", (e) => {
      e.stopPropagation();
      this.update({ branches: [], hidden: [], noMerges: false });
    });
    this.clear.addEventListener("click", () => this.set({ ...emptyFilter(), regex: this.value.regex, matchCase: this.value.matchCase }, true));
    const textBox = h("span", { class: "filter-text-box" }, this.text, this.regexBtn, this.caseBtn);
    // The narrow layout shows the text field only. This button shows the other filters too.
    const more = h("button", { class: "icon-button filter-more", title: "More Filters", "aria-label": "More Filters", "aria-expanded": "false" }, icon("filter"));
    more.addEventListener("click", () => more.setAttribute("aria-expanded", String(this.el.classList.toggle("show-all"))));
    this.el = h("div", { class: "filter-bar" }, textBox, more, this.branchBtn, this.author, this.authors, this.path, this.since, this.clear, this.info);
  }

  private debounce() {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.update({ text: this.text.value.trim(), author: this.author.value.trim(), path: this.path.value.trim() });
    }, 500);
  }

  /** The shared branch picker, with the options All Branches and No Merges above the branches. A click
   * checks or clears a branch, and the picker stays open. */
  private branchMenu() {
    const ALL = "\0all";
    const NO_MERGES = "\0no-merges";
    const sections = (): PickerSection[] => [
      [
        "",
        [
          { value: ALL, label: "All branches", current: this.value.branches.length === 0 },
          { value: NO_MERGES, label: "No Merges", current: !!this.value.noMerges },
        ],
      ],
      ...branchSections().map(([title, items]): PickerSection => [
        title,
        items.map((i) => ({ ...i, current: this.value.branches.includes(i.value), hidden: this.hidden.includes(i.value) })),
      ]),
    ];
    showBranchPicker(
      this.branchBtn,
      sections,
      (v) => {
        if (v === ALL) this.update({ branches: [] });
        else if (v === NO_MERGES) this.update({ noMerges: !this.value.noMerges });
        else this.toggleBranch(v);
      },
      { multiple: true, onHide: (v) => this.setHidden([v], !this.hidden.includes(v)) },
    );
  }

  /** Shows only this branch in the log. When the log shows only it already, it shows all branches again.
   * Without `notify`, the caller reloads the log. */
  onlyBranch(name: string, notify = true) {
    const only = this.value.branches.length === 1 && this.value.branches[0] === name;
    this.set({ ...this.value, branches: only ? [] : [name] }, notify);
  }

  toggleBranch(name: string) {
    const b = this.value.branches.includes(name) ? this.value.branches.filter((x) => x !== name) : [...this.value.branches, name];
    this.update({ branches: b });
  }

  /** The branches that the log hides. */
  get hidden(): string[] {
    return this.value.hidden ?? [];
  }

  /** Hides branches in the log, or shows them again. */
  setHidden(names: string[], hide: boolean) {
    const rest = this.hidden.filter((n) => !names.includes(n));
    this.update({ hidden: hide ? [...rest, ...names] : rest });
  }

  setAuthors(names: string[]) {
    this.authors.replaceChildren(...names.slice(0, 200).map((n) => h("option", { value: n })));
  }

  get filter(): LogFilter {
    return this.value;
  }

  private update(part: Partial<LogFilter>) {
    const next = { ...this.value, ...part };
    if (JSON.stringify(next) === JSON.stringify(this.value)) return;
    this.set(next, true);
  }

  /** Sets the filter. With `notify`, the promise ends when the log has loaded again. */
  async set(f: LogFilter, notify: boolean) {
    this.value = f;
    if (this.text.value.trim() !== f.text) this.text.value = f.text;
    if (this.author.value.trim() !== f.author) this.author.value = f.author;
    if (this.path.value.trim() !== f.path) this.path.value = f.path;
    this.since.textContent = `Date: ${DATE_OPTIONS.find(([v]) => v === f.since)?.[1] ?? f.since}`.replace("Any date", "Any");
    this.since.classList.toggle("active", !!f.since);
    const include = f.branches.filter((b) => !b.startsWith("^"));
    const exclude = f.branches.filter((b) => b.startsWith("^")).map((b) => b.slice(1));
    this.branchLabel.textContent =
      f.branches.length === 0
        ? "Branch: All"
        : exclude.length
          ? `${include.join(", ") || "All"} not in ${exclude.join(", ")}`
          : `Branch: ${f.branches.length === 1 ? f.branches[0] : `${f.branches.length} selected`}`;
    if (f.noMerges) this.branchLabel.textContent += ", no merges";
    const hidden = f.hidden ?? [];
    if (hidden.length) this.branchLabel.textContent += `, ${hidden.length} hidden`;
    this.branchBtn.classList.toggle("active", f.branches.length > 0 || hidden.length > 0 || !!f.noMerges);
    this.regexBtn.classList.toggle("on", !!f.regex);
    this.caseBtn.classList.toggle("on", !!f.matchCase);
    this.branchBtn.title = [f.branches.join(", "), hidden.length ? `Hidden: ${hidden.join(", ")}` : ""].filter(Boolean).join("\n");
    this.branchClear.hidden = f.branches.length === 0 && hidden.length === 0 && !f.noMerges;
    this.clear.hidden = !(f.branches.length || hidden.length || f.author || f.text || f.path || f.since || f.noMerges);
    if (notify) await this.onChange(f);
  }

  setInfo(text: string) {
    if (this.info.textContent !== text) this.info.textContent = text;
  }
}
