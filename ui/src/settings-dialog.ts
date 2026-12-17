// The Settings dialog: appearance, Git, the global ignore file, the diff, Local History and the keymap.
// The dialog edits a copy of the settings; OK returns the copy and the caller applies it. The global
// ignore file is not a setting: OK saves it when it has changes.

import type { CommandPreview, GlobalIgnore, IgnoreMatch } from "./api";
import { h, icon, infoTip } from "./dom";
import { addIgnoreLine, COMMON_IGNORES } from "./ignore-patterns";
import { eventKey, formatKey, type Keymap } from "./keymap";
import { settings, type Settings, type Theme } from "./settings";

export interface SettingsContext {
  keymap: Keymap;
  /** The commands that the Editor and Terminal settings make, for a sample file. */
  preview?: (editor: string, terminal: string) => Promise<CommandPreview>;
  /** Checks a git program and returns its version. It throws when the program is not git. */
  testGit: (path: string) => Promise<string>;
  pickFile: () => Promise<string | null>;
  /** The global ignore file: read, save, and a check of a path in the active repository. */
  ignore: {
    load: () => Promise<GlobalIgnore>;
    save: (text: string, expected: string) => Promise<GlobalIgnore>;
    /** Null when no repository is open. */
    check: ((path: string) => Promise<IgnoreMatch | null>) | null;
    repoName: string;
    /** Patterns that the page adds to the text after it reads the file. The user then saves them. */
    add?: string[];
    /** Runs after each save, because git then counts other files. */
    saved?: () => void;
  };
  /** The page that shows first. */
  page?: Page;
  /** Updates of the app: the version, and a check for a new version. */
  updates: {
    status: () => Promise<{ version: string; enabled: boolean }>;
    /** Checks now and returns the result as a short text. */
    check: () => Promise<string>;
    /** The page with the releases and their notes. */
    releasesUrl: string;
    openUrl: (url: string) => void;
  };
}

export type Page = "general" | "git" | "ignore" | "editor" | "terminal" | "commit" | "diff" | "history" | "keymap";

/** Editors and their commands for Open in Editor. A JetBrains IDE needs its command-line launcher:
 * Tools › Create Command-line Launcher, or the shell scripts of the Toolbox app. */
export const EDITORS: [string, string][] = [
  ["", "System Default"],
  ["code --goto {file}:{line}:{column}", "Visual Studio Code"],
  ["cursor --goto {file}:{line}:{column}", "Cursor"],
  ["windsurf --goto {file}:{line}:{column}", "Windsurf"],
  ["zed {file}:{line}:{column}", "Zed"],
  ["subl {file}:{line}:{column}", "Sublime Text"],
  ["idea --line {line} --column {column} {file}", "IntelliJ IDEA"],
  ["pycharm --line {line} --column {column} {file}", "PyCharm"],
  ["webstorm --line {line} --column {column} {file}", "WebStorm"],
  ["goland --line {line} --column {column} {file}", "GoLand"],
  ["rustrover --line {line} --column {column} {file}", "RustRover"],
  ["studio --line {line} --column {column} {file}", "Android Studio"],
  ["xed --line {line} {file}", "Xcode"],
];

/** Terminal apps and their commands for Open in Terminal. */
export const TERMINALS: [string, string][] = [
  ["", "System Default"],
  ["open -a Terminal {dir}", "Terminal (macOS)"],
  ["open -a iTerm {dir}", "iTerm2"],
  ["open -a Ghostty {dir}", "Ghostty"],
  ["open -a Warp {dir}", "Warp"],
  ["wezterm start --cwd {dir}", "WezTerm"],
  ["kitty --directory {dir}", "kitty"],
  ["alacritty --working-directory {dir}", "Alacritty"],
  ["gnome-terminal --working-directory={dir}", "GNOME Terminal"],
  ["konsole --workdir {dir}", "Konsole"],
  ["wt -d {dir}", "Windows Terminal"],
];

export function openSettingsDialog(ctx: SettingsContext): Promise<Settings | null> {
  const draft: Settings = structuredClone(settings);
  return new Promise((resolve) => {
    const close = (v: Settings | null) => {
      overlay.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve(v);
    };
    /** The action whose key the dialog waits for. */
    let recording: { id: string; index: number } | null = null;
    const onKey = (e: KeyboardEvent) => {
      if (recording) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") {
          recording = null;
          render();
          return;
        }
        const key = eventKey(e);
        if (!key) return;
        // The keys of the dialog, not the saved keys: after a reset they are the defaults.
        const defaults = ctx.keymap.actions.find((a) => a.id === recording?.id)?.defaults ?? [];
        const cur = draft.keymap[recording.id] ?? defaults;
        const next = [...cur];
        next[recording.index] = key;
        draft.keymap[recording.id] = next;
        recording = null;
        render();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        close(null);
      }
    };

    const nav = h("nav", { class: "settings-nav" });
    const content = h("div", { class: "settings-content" });
    const pages: [Page, string][] = [
      ["general", "General"],
      ["git", "Git"],
      ["ignore", "Global Ignore"],
      ["editor", "Editor"],
      ["terminal", "Terminal"],
      ["commit", "Commit"],
      ["diff", "Diff"],
      ["history", "Local History"],
      ["keymap", "Keymap"],
    ];
    let page: Page = ctx.page ?? "general";

    // The hint of a row is an explanation: it shows as an info icon next to the label.
    const row = (label: string, control: Node, hint = "") =>
      h("label", { class: "settings-row" }, h("span", { class: "settings-label" }, label, hint ? infoTip(hint) : ""), h("div", { class: "settings-control" }, control));
    const check = (label: string, get: () => boolean, set: (v: boolean) => void) => {
      const box = h("input", { type: "checkbox", checked: get() });
      box.addEventListener("change", () => set(box.checked));
      return h("label", { class: "dialog-check" }, box, label);
    };
    const select = <T extends string>(options: [T, string][], get: () => T, set: (v: T) => void) => {
      const el = h("select", { class: "dialog-input" }, ...options.map(([v, l]) => h("option", { value: v, selected: get() === v }, l)));
      el.addEventListener("change", () => set(el.value as T));
      return el;
    };
    const number = (get: () => number, set: (v: number) => void, min: number, max: number) => {
      const el = h("input", { class: "dialog-input settings-number", type: "number", min: String(min), max: String(max), value: String(get()) });
      el.addEventListener("change", () => {
        const v = Math.round(Number(el.value));
        if (Number.isFinite(v)) set(Math.max(min, Math.min(max, v)));
        el.value = String(get());
      });
      return el;
    };
    const text = (get: () => string, set: (v: string) => void, placeholder: string) => {
      const el = h("input", { class: "dialog-input", type: "text", value: get(), placeholder, spellcheck: false });
      el.addEventListener("input", () => set(el.value));
      return el;
    };

    const general = () => [
      row("Theme", select<Theme>([["system", "Auto"], ["light", "Light"], ["dark", "Dark"], ["plasma", "Plasma"], ["ember", "Ember"]], () => draft.theme, (v) => (draft.theme = v))),
      row("Update", select<"merge" | "rebase">([["merge", "Merge"], ["rebase", "Rebase"]], () => draft.updateMode, (v) => (draft.updateMode = v)), "The default choice when the branch has commits of its own and cannot fast-forward."),
      row("Refresh", check("Auto refresh", () => draft.autoRefresh, (v) => (draft.autoRefresh = v)), "Refresh when files or refs change outside the app."),
      row("Auto fetch", h("span", { class: "settings-inline" }, "Every ", number(() => draft.autoFetchMinutes, (v) => (draft.autoFetchMinutes = v), 0, 1440), " minutes"), "0 turns it off. Fetch asks for a password when a remote needs one."),
      row("Stale branches", h("span", { class: "settings-inline" }, "After ", number(() => draft.staleDays, (v) => (draft.staleDays = v), 0, 3650), " days"), "After this number of days without a commit, a local branch shows in the Stale group of the Branches tab. The days count back from the newest commit of the repository. 0 turns it off."),
      row("Windows", check("Window per project", () => draft.windowPerProject, (v) => (draft.windowPerProject = v)), "Open each project in its own window. The worktrees of a project open as tabs in the window of the project. Another project opens in its own window."),
      row("Shortcut hints", check("Show on click", () => draft.keyHints, (v) => (draft.keyHints = v)), "After a click on a button that has a shortcut, show the shortcut next to the mouse."),
      row("Updates", updatesControl()),
    ];

    const updatesControl = () => {
      const version = h("span", { class: "settings-update-version" }, "Version …");
      const status = h("span", { class: "settings-hint" }, "");
      const checkBtn = h("button", { class: "settings-update-check", disabled: true }, "Check Now");
      const notes = h("a", { href: "#", class: "settings-update-notes" }, "Release Notes");
      notes.addEventListener("click", (e) => {
        e.preventDefault();
        ctx.updates.openUrl(ctx.updates.releasesUrl);
      });
      checkBtn.addEventListener("click", async (e) => {
        e.preventDefault();
        checkBtn.disabled = true;
        status.textContent = "Checking…";
        status.textContent = await ctx.updates.check();
        checkBtn.disabled = false;
      });
      const auto = check("Auto check", () => draft.autoCheckUpdates, (v) => (draft.autoCheckUpdates = v));
      void ctx.updates.status().then((s) => {
        version.replaceChildren(`Version ${s.version}`);
        // A test build has a pre-release label, for example 0.2.1-dev.5+a1b2c3d4.
        if (s.version.includes("-")) version.append(h("span", { class: "settings-test-build", title: "A test build: not a release" }, "Test build"));
        checkBtn.disabled = !s.enabled;
        if (!s.enabled) status.replaceChildren("Disabled", infoTip("This build does not check for updates: only a release build from GitHub does."));
      });
      return h("div", { class: "settings-update" }, h("div", { class: "dialog-field-row" }, version, checkBtn, notes), auto, status);
    };

    const git = () => {
      const status = h("span", { class: "settings-hint" }, "");
      const input = text(() => draft.gitPath, (v) => (draft.gitPath = v), "Automatic");
      const test = h("button", {}, "Test");
      test.addEventListener("click", async (e) => {
        e.preventDefault();
        status.textContent = "Testing…";
        status.className = "settings-hint";
        try {
          status.textContent = `git ${await ctx.testGit(draft.gitPath)}`;
          status.className = "settings-hint ok";
        } catch (err) {
          status.textContent = String(err).replace(/^Error: /, "");
          status.className = "settings-hint error";
        }
      });
      const browse = h("button", {}, "Browse…");
      browse.addEventListener("click", async (e) => {
        e.preventDefault();
        const p = await ctx.pickFile();
        if (p) {
          draft.gitPath = p;
          input.value = p;
        }
      });
      return [
        row(
          "Git executable",
          h("div", { class: "dialog-field-row" }, input, browse, test),
          "Gittor runs this program for all git commands. An empty field takes the first git that works: git from PATH, then Homebrew, the Command Line Tools and Xcode. On macOS this skips the git of /usr/bin while the Xcode license is not accepted. Test shows the program that it takes.",
        ),
        status,
        row(
          "Protected branches",
          text(() => draft.protectedBranches, (v) => (draft.protectedBranches = v), "main release/*"),
          "Names of remote branches, separated by spaces; * matches any characters. Gittor does not force push to these branches, and it does not rewrite commits that are on them (squash, drop, reword, interactive rebase, drop or extract changes).",
        ),
      ];
    };

    // The global ignore page. Its elements live for the whole dialog, so a page switch keeps the text.
    let ignoreFile: GlobalIgnore | null = null;
    let ignoreLoading: Promise<void> | null = null;
    const ignoreText = h("textarea", { class: "dialog-input ignore-text", spellcheck: false, placeholder: "One per line" });
    const ignorePath = h("div", { class: "ignore-path" });
    const ignoreStatus = h("span", { class: "settings-hint" });
    const ignoreChips = h("div", { class: "ignore-chips" });
    const ignoreDirty = () => ignoreFile !== null && ignoreText.value !== ignoreFile.text;
    const showIgnoreStatus = (msg = "", kind = "") => {
      if (!msg && !ignoreDirty() && !ignoreFile?.exists) ignoreStatus.replaceChildren("New file", infoTip("The file does not exist yet. Save makes it."));
      else ignoreStatus.textContent = msg || (ignoreDirty() ? "Not saved" : "Saved");
      ignoreStatus.className = "settings-hint" + (kind ? " " + kind : ignoreDirty() ? " warn" : "");
    };
    const renderChips = () => {
      const lines = new Set(ignoreText.value.split(/\r?\n/).map((l) => l.trim()));
      ignoreChips.replaceChildren(
        ...COMMON_IGNORES.map(([pattern, what]) => {
          const has = lines.has(pattern);
          const b = h("button", { class: "ignore-chip" + (has ? " on" : ""), title: has ? `${what}: in the file` : `${what}: add this line`, disabled: has || !ignoreFile }, has ? "✓ " : "+ ", pattern);
          b.addEventListener("click", (e) => {
            e.preventDefault();
            ignoreText.value = addIgnoreLine(ignoreText.value, pattern);
            renderChips();
            showIgnoreStatus();
          });
          return b;
        }),
      );
    };
    const showIgnoreFile = (f: GlobalIgnore) => {
      ignoreFile = f;
      ignoreText.value = f.text;
      ignoreText.disabled = false;
      ignorePath.replaceChildren(h("code", {}, f.path), h("div", { class: "settings-hint" }, f.configured ? "Configured" : "Git default", infoTip(f.configured ? "core.excludesFile names this file." : "The default file of git. core.excludesFile is not set.")));
      renderChips();
      showIgnoreStatus();
    };
    let pendingAdd = ctx.ignore.add ?? [];
    const loadIgnore = () =>
      (ignoreLoading = ctx.ignore
        .load()
        .then(showIgnoreFile)
        .then(() => {
          for (const p of pendingAdd) ignoreText.value = addIgnoreLine(ignoreText.value, p);
          pendingAdd = [];
          renderChips();
          showIgnoreStatus();
        })
        .catch((err) => showIgnoreStatus(String(err).replace(/^Error: /, ""), "error")));
    /** Saves the file when it has changes. False when the save fails. */
    const saveIgnore = async (): Promise<boolean> => {
      if (!ignoreFile || !ignoreDirty()) return true;
      try {
        showIgnoreFile(await ctx.ignore.save(ignoreText.value, ignoreFile.text));
        ctx.ignore.saved?.();
        return true;
      } catch (err) {
        showIgnoreStatus(String(err).replace(/^Error: /, ""), "error");
        return false;
      }
    };
    ignoreText.addEventListener("input", () => {
      renderChips();
      showIgnoreStatus();
    });

    const ignore = () => {
      if (!ignoreLoading) {
        ignoreText.disabled = true;
        showIgnoreStatus("Reading…");
        void loadIgnore();
      }
      const save = h("button", {}, "Save");
      save.addEventListener("click", (e) => {
        e.preventDefault();
        void saveIgnore();
      });
      const reload = h("button", { title: "Reload" }, "Reload");
      reload.addEventListener("click", (e) => {
        e.preventDefault();
        void loadIgnore();
      });
      const checkPath = h("input", { class: "dialog-input ignore-check-path", type: "text", placeholder: ctx.ignore.check ? "Path" : "No repository", spellcheck: false, disabled: !ctx.ignore.check });
      const checkResult = h("div", { class: "settings-hint ignore-check-result" });
      const checkBtn = h("button", { disabled: !ctx.ignore.check }, "Check");
      const runCheck = async () => {
        const path = checkPath.value.trim();
        if (!ctx.ignore.check || !path) return;
        if (ignoreDirty()) {
          checkResult.replaceChildren("Save first", infoTip("Save the file first. Git checks the saved file."));
          checkResult.className = "settings-hint ignore-check-result warn";
          return;
        }
        try {
          const m = await ctx.ignore.check(path);
          checkResult.className = "settings-hint ignore-check-result " + (m?.ignored ? "ok" : "");
          checkResult.replaceChildren(
            !m ? "Not ignored" : m.ignored ? `Ignored: ${m.pattern}` : `Kept: ${m.pattern}`,
            infoTip(
              !m
                ? `Git does not ignore ${path}. No pattern matches.`
                : m.ignored
                  ? `Git ignores ${path}: ${m.pattern} (${m.source}, line ${m.line})`
                  : `Git does not ignore ${path}: ${m.pattern} (${m.source}, line ${m.line}) keeps it.`,
            ),
          );
        } catch (err) {
          checkResult.textContent = String(err).replace(/^Error: /, "");
          checkResult.className = "settings-hint ignore-check-result error";
        }
      };
      checkBtn.addEventListener("click", (e) => {
        e.preventDefault();
        void runCheck();
      });
      checkPath.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void runCheck();
        }
      });
      return [
        row(
          "File",
          ignorePath,
          "Git ignores these patterns in all your repositories, in addition to each .gitignore. Put files of your own tools here, for example of an editor. " +
            "Files that git tracks stay tracked.",
        ),
        row("Add", ignoreChips),
        ignoreText,
        h("div", { class: "dialog-field-row ignore-actions" }, save, reload, ignoreStatus),
        row(ctx.ignore.check ? `Check in ${ctx.ignore.repoName}` : "Check", h("div", { class: "ignore-check" }, h("div", { class: "dialog-field-row" }, checkPath, checkBtn), checkResult)),
      ];
    };

    /** The parameters of a command: a click inserts one at the cursor. Then the commands that it makes. */
    const commandHelp = (input: HTMLInputElement, params: [string, string][], lines: (p: CommandPreview) => [string, string][]) => {
      // Each chip has the meaning of its parameter in its tooltip.
      const rows = params.map(([name, meaning]) => {
        const chip = h("button", { class: "param-chip", type: "button", title: `${meaning}\nInsert ${name} at the cursor` }, name);
        chip.addEventListener("click", (e) => {
          e.preventDefault();
          const at = input.selectionStart ?? input.value.length;
          const end = input.selectionEnd ?? at;
          input.value = input.value.slice(0, at) + name + input.value.slice(end);
          input.dispatchEvent(new Event("input"));
          input.focus();
          input.setSelectionRange(at + name.length, at + name.length);
        });
        return chip;
      });
      const box = h("div", { class: "command-preview" });
      let request = 0;
      const update = () => {
        const n = ++request;
        void ctx.preview?.(draft.editor, draft.terminal).then((p) => {
          if (n !== request) return;
          box.replaceChildren(...lines(p).map(([label, cmd]) => h("div", { class: "preview-row" }, h("span", { class: "preview-label" }, label), h("code", {}, cmd))));
        });
      };
      input.addEventListener("input", update);
      update();
      // Plain rows, not labels: a click on a text of a label would press the first button in it.
      const plain = (label: string, control: Node) => h("div", { class: "settings-row" }, h("span", { class: "settings-label" }, label), h("div", { class: "settings-control" }, control));
      return [plain("Parameters", h("div", { class: "param-row" }, ...rows)), plain("Runs", box), update] as const;
    };

    const editor = () => {
      const custom: [string, string] = ["custom", "Other command"];
      const pick = h("select", { class: "dialog-input editor-preset" }, ...[...EDITORS, custom].map(([v, l]) => h("option", { value: v }, l)));
      const input = text(() => draft.editor, (v) => (draft.editor = v), "System default");
      input.classList.add("editor-command");
      const sync = () => (pick.value = EDITORS.some(([v]) => v === draft.editor) ? draft.editor : "custom");
      sync();
      const [params, runs, update] = commandHelp(
        input,
        [
          ["{file}", "The full path of the file. A command without it gets the file at its end."],
          ["{line}", "The line of the cursor in the diff."],
          ["{column}", "The column of the cursor in the diff."],
        ],
        (p) => [
          ["Open in Editor (F4)", p.openInEditor],
          ["IDE (Shift+F4)", p.openInIde],
        ],
      );
      pick.addEventListener("change", () => {
        if (pick.value === "custom") return input.focus();
        draft.editor = pick.value;
        input.value = pick.value;
        update();
      });
      input.addEventListener("input", sync);
      return [
        row("Editor", pick),
        row(
          "Command",
          input,
          "The IDE button opens the folder of the repository as a project, then the file at the line. The preview uses src/main.rs at line 12, column 5. " +
            "No shell runs the command. Gittor also looks for the program in the PATH of your login shell. " +
            "A JetBrains IDE needs its command-line launcher: Tools › Create Command-line Launcher, or the shell scripts of the Toolbox app.",
        ),
        params,
        runs,
      ];
    };

    const terminal = () => {
      const custom: [string, string] = ["custom", "Other command"];
      const pick = h("select", { class: "dialog-input terminal-preset" }, ...[...TERMINALS, custom].map(([v, l]) => h("option", { value: v }, l)));
      const input = text(() => draft.terminal, (v) => (draft.terminal = v), "System default");
      input.classList.add("terminal-command");
      const sync = () => (pick.value = TERMINALS.some(([v]) => v === draft.terminal) ? draft.terminal : "custom");
      sync();
      const [params, runs, update] = commandHelp(input, [["{dir}", "The full path of the folder of the repository."]], (p) => [["Terminal button (Alt+F12)", p.openTerminal]]);
      pick.addEventListener("change", () => {
        if (pick.value === "custom") return input.focus();
        draft.terminal = pick.value;
        input.value = pick.value;
        update();
      });
      input.addEventListener("input", sync);
      return [
        row("Terminal", pick),
        row("Command", input, "The command runs in the folder of the repository. No shell runs it. Gittor also looks for the program in the PATH of your login shell."),
        params,
        runs,
      ];
    };

    const commit = () => [
      row(
        "Subject length",
        h("span", { class: "settings-inline" }, number(() => draft.subjectLimit, (v) => (draft.subjectLimit = v), 0, 500), " chars max"),
        "0 turns a length check off. The checks show below the message and ask before a commit. Comment lines (#) do not count. An empty message gets the file of commit.template.",
      ),
      row("Body lines", h("span", { class: "settings-inline" }, number(() => draft.bodyLimit, (v) => (draft.bodyLimit = v), 0, 500), " chars max")),
      row("", check("Blank second line", () => draft.blankAfterSubject, (v) => (draft.blankAfterSubject = v))),
      row("Sign-off", check("Add Signed-off-by", () => draft.signOff, (v) => (draft.signOff = v))),
    ];

    const diff = () => [
      row("Font size", number(() => draft.diffFontSize, (v) => (draft.diffFontSize = v), 8, 32)),
      row("Font family", text(() => draft.diffFontFamily, (v) => (draft.diffFontFamily = v), "Default monospace font")),
      row("Layout", check("Side by side", () => draft.sideBySide, (v) => (draft.sideBySide = v))),
      row("", check("Ignore whitespace", () => draft.ignoreWhitespace, (v) => (draft.ignoreWhitespace = v))),
      row("", check("Collapse unchanged regions", () => draft.collapseUnchanged, (v) => (draft.collapseUnchanged = v))),
    ];

    const history = () => [
      row(
        "Keep versions",
        h("span", { class: "settings-inline" }, number(() => draft.historyDays, (v) => (draft.historyDays = v), 1, 365), " days"),
        "Local History keeps versions of changed files in the git directory. Older versions are removed first.",
      ),
      row("Size limit", h("span", { class: "settings-inline" }, number(() => draft.historyMaxMb, (v) => (draft.historyMaxMb = v), 10, 10000), " MB per repo")),
    ];

    const keymapPage = () => {
      const keysOf = (id: string) => draft.keymap[id] ?? ctx.keymap.actions.find((a) => a.id === id)!.defaults;
      const allKeys: Record<string, string[]> = {};
      for (const a of ctx.keymap.actions) allKeys[a.id] = keysOf(a.id);
      const conflicts = ctx.keymap.conflicts(allKeys);
      const rows = ctx.keymap.actions.map((a) => {
        const keys = keysOf(a.id);
        const chips = keys.map((k, i) => {
          const rec = recording?.id === a.id && recording.index === i;
          const chip = h("button", { class: "key-chip" + (conflicts.has(k) ? " conflict" : "") + (rec ? " recording" : ""), title: conflicts.has(k) ? "Another action has this key" : "Click, then press the new key" }, rec ? "Press a key…" : formatKey(k));
          chip.addEventListener("click", (e) => {
            e.preventDefault();
            recording = { id: a.id, index: i };
            render();
          });
          const remove = h("button", { class: "icon-button key-remove", title: "Remove this key" }, icon("close"));
          remove.addEventListener("click", (e) => {
            e.preventDefault();
            draft.keymap[a.id] = keys.filter((_, j) => j !== i);
            render();
          });
          return h("span", { class: "key-item" }, chip, remove);
        });
        const add = h("button", { class: "icon-button", title: "Add a key" }, "+");
        add.addEventListener("click", (e) => {
          e.preventDefault();
          draft.keymap[a.id] = [...keys, ""];
          recording = { id: a.id, index: keys.length };
          render();
        });
        const changed = draft.keymap[a.id] !== undefined;
        const reset = h("button", { class: "icon-button", title: "Use the default keys", disabled: !changed }, icon("reset"));
        reset.addEventListener("click", (e) => {
          e.preventDefault();
          delete draft.keymap[a.id];
          // A key that waited for a press goes too, so the default keys show.
          if (recording?.id === a.id) recording = null;
          render();
        });
        return h("div", { class: "keymap-row" + (changed ? " changed" : "") }, h("span", { class: "keymap-label" }, a.label, a.hint ? infoTip(a.hint) : ""), h("span", { class: "keymap-keys" }, ...chips, add), reset);
      });
      const resetAll = h("button", {}, "Reset All Keys");
      resetAll.addEventListener("click", (e) => {
        e.preventDefault();
        draft.keymap = {};
        recording = null;
        render();
      });
      return [h("div", { class: "keymap-list" }, ...rows), h("div", { class: "dialog-field-row" }, resetAll, conflicts.size
            ? h("span", { class: "settings-hint error" }, icon("warning"), ` ${conflicts.size} conflicts`, infoTip(`${conflicts.size} key(s) are used by more than one action. The first action in the list wins.`))
            : "")];
    };

    const render = () => {
      nav.replaceChildren(
        ...pages.map(([id, label]) => {
          const b = h("button", { class: "settings-page" + (id === page ? " on" : "") }, label);
          b.addEventListener("click", () => {
            page = id;
            recording = null;
            render();
          });
          return b;
        }),
      );
      const body = { general, git, ignore, editor, terminal, commit, diff, history, keymap: keymapPage }[page]();
      content.replaceChildren(h("h3", { class: "settings-title" }, pages.find((p) => p[0] === page)![1]), ...body);
    };

    const ok = h("button", { class: "primary" }, "OK");
    ok.addEventListener("click", async () => {
      // A failed save of the global ignore file keeps the dialog open on its page.
      if (!(await saveIgnore())) {
        page = "ignore";
        return render();
      }
      // An unfinished new key is dropped.
      for (const [id, keys] of Object.entries(draft.keymap)) draft.keymap[id] = keys.filter(Boolean);
      close(draft);
    });
    const cancel = h("button", {}, "Cancel");
    cancel.addEventListener("click", () => close(null));
    const dialog = h(
      "div",
      { class: "dialog wide settings-dialog", role: "dialog", "aria-modal": "true", "aria-label": "Settings" },
      h("div", { class: "dialog-title" }, "Settings"),
      h("div", { class: "settings-body" }, nav, content),
      h("div", { class: "dialog-buttons" }, cancel, ok),
    );
    const overlay = h("div", { class: "overlay" }, dialog);
    overlay.addEventListener("mousedown", (e) => e.target === overlay && close(null));
    document.body.append(overlay);
    document.addEventListener("keydown", onKey, true);
    render();
  });
}
