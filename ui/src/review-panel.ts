// Reviews tab: the local reviews of the repository, to switch between them fast.

import type { ReviewSummary } from "./api";
import { formatDate, h, icon, infoTip } from "./dom";

export class ReviewPanel {
  readonly el: HTMLElement;
  private list: HTMLElement;
  private reviews: ReviewSummary[] = [];
  onOpen: (r: ReviewSummary) => void = () => {};
  onMenu: (r: ReviewSummary, e: MouseEvent) => void = () => {};
  onNew: () => void = () => {};
  onFinish: (r: ReviewSummary) => void = () => {};
  onArchive: (r: ReviewSummary, archived: boolean) => void = () => {};
  /** The Archived group shows its reviews. */
  private archivedOpen = false;

  constructor() {
    const add = h("button", { class: "tb-button", title: "Review a branch" }, "New Review…");
    add.addEventListener("click", () => this.onNew());
    this.list = h("div", { class: "review-list", tabIndex: 0 });
    this.el = h("section", { class: "review-panel" }, h("div", { class: "commit-toolbar" }, h("span", { class: "spacer" }), add), this.list);
    this.render();
  }

  /** The reviews that are not merged yet and not archived. */
  get open() {
    return this.reviews.filter((r) => r.exists && !r.merged && !r.archived).length;
  }

  get all() {
    return this.reviews;
  }

  /** The list that the panel shows, to skip a draw of the same list. */
  private shownKey = "";

  set(reviews: ReviewSummary[]) {
    // No new elements when nothing changed.
    const key = JSON.stringify(reviews);
    if (key === this.shownKey) return;
    this.shownKey = key;
    this.reviews = reviews;
    this.render();
  }

  private render() {
    if (!this.reviews.length) {
      this.list.replaceChildren(
        h("div", { class: "muted commit-empty" }, "No reviews", infoTip("There are no reviews. Right-click a branch and choose Review Branch, or click New Review.")),
      );
      return;
    }
    const active = this.reviews.filter((r) => !r.archived);
    const archived = this.reviews.filter((r) => r.archived);
    const rows = active.map((r) => this.row(r));
    if (archived.length) {
      const header = h(
        "div",
        { class: "review-group", title: this.archivedOpen ? "Hide the archived reviews" : "Show the archived reviews" },
        icon(this.archivedOpen ? "chevron-down" : "chevron-right"),
        h("span", {}, `Archived (${archived.length})`),
      );
      header.addEventListener("click", () => {
        this.archivedOpen = !this.archivedOpen;
        this.render();
      });
      rows.push(header);
      if (this.archivedOpen) rows.push(...archived.map((r) => this.row(r)));
    }
    this.list.replaceChildren(...rows);
  }

  private row(r: ReviewSummary): HTMLElement {
    const state = r.merged
      ? h("span", { class: "review-badge merged" }, "merged")
      : !r.exists
        ? h("span", { class: "review-badge gone" }, "branch gone")
        : r.archived
          ? ""
          : r.conflicts.length
            ? h("span", { class: "review-badge conflict", title: r.conflicts.join("\n") }, icon("warning"), ` ${r.conflicts.length} conflict${r.conflicts.length === 1 ? "" : "s"}`)
            : h("span", { class: "review-badge ready" }, "no conflicts");
    const done = r.files ? Math.round((r.viewed / r.files) * 100) : 0;
    // A merged review has nothing to merge: the button puts it away. An archived review comes back.
    const action = r.archived
      ? h("button", { class: "review-finish review-archive", title: `Move the review of ${r.branch} back to the list` }, "Unarchive")
      : r.merged
        ? h("button", { class: "review-finish review-archive", title: `Archive the review of ${r.branch}. Its notes stay` }, "Archive")
        : h("button", { class: "review-finish", title: `Merge ${r.branch} into ${r.base}`, disabled: !r.exists || r.baseIsRemote }, "Merge…");
    if (!r.archived && !r.merged && r.baseIsRemote) action.title = `${r.base} is a remote branch. Merge needs a local base`;
    action.addEventListener("click", (e) => {
      e.stopPropagation();
      if (r.archived || r.merged) this.onArchive(r, !r.archived);
      else this.onFinish(r);
    });
    const row = h(
      "div",
      { class: `review-row${r.archived ? " archived" : ""}`, title: `${r.branch} → ${r.base}\n${r.subject}` },
      h("div", { class: "review-title" }, h("b", {}, r.branch), h("span", { class: "muted-inline" }, ` → ${r.base}`), h("span", { class: "spacer" }), action),
      h(
        "div",
        { class: "review-meta" },
        r.exists && !r.archived ? h("span", {}, `${r.commits} commit${r.commits === 1 ? "" : "s"}`) : "",
        r.behind ? h("span", { title: `${r.base} has ${r.behind} commit(s) that ${r.branch} does not have` }, `${r.behind} behind`) : "",
        r.exists && !r.archived ? h("span", {}, `${r.viewed}/${r.files} viewed`) : "",
        r.comments ? h("span", {}, icon("note"), ` ${r.comments}`) : "",
        state,
      ),
      r.exists && !r.archived && h("div", { class: "review-progress" }, h("div", { class: "review-progress-bar", style: { width: `${done}%` } })),
      r.time ? h("div", { class: "review-meta" }, h("span", { class: "review-subject" }, r.subject), h("span", {}, formatDate(r.time))) : "",
    );
    row.addEventListener("click", () => this.onOpen(r));
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.onMenu(r, e);
    });
    return row;
  }
}
