---
name: gittor-review
description: Open a local review of your branch in the Gittor git client, add notes that guide the reviewer, and read and resolve the notes of the user. Use it when the user asks for a review in Gittor ("開 review", "open a review", "put it up for review"), or asks you to address, fix or answer the notes of a Gittor review.
---

# Reviews in Gittor

A Gittor review is a local pull request. It compares a branch with its base from the merge base. The
user reads it in the Gittor app (the Reviews tab), marks files as viewed, adds notes to lines, and merges
it with Finish. Nothing goes to a remote. The reviews are in `<common git dir>/gittor/reviews.json`, so
all worktrees of a repository share them. An open Gittor window shows a change at once.

## Find the command

1. `command -v gittor`.
2. Else, on macOS: `/Applications/Gittor.app/Contents/MacOS/gittor`.
3. Else, tell the user that the Gittor command is not found. On macOS, the user can link it:
   `ln -s /Applications/Gittor.app/Contents/MacOS/gittor /usr/local/bin/gittor`.

Below, `gittor` is that command. `gittor review --help` shows all commands. Each command works on the
repository of the current directory; `-C <path>` names another one. A command without a branch uses the
current branch.

## Open a review of your work

1. Commit all your work on a branch. A review shows commits only, not local changes. Do not review
   `main` itself.
2. Start the review: `gittor review start --base <base>`. Without `--base`, the base is the branch of
   `origin/HEAD`, then `main`, then `master`. Run it again with another `--base` to change the base.
3. Add notes where the reviewer needs help. A note is on lines of the branch version of a changed file:
   - `gittor review note src/app.rs:42 -m "Why this check is necessary."`
   - `gittor review note src/app.rs:40-58 -m "..."` for a range.
   - `gittor review note docs/spec.md -m "..."` for the whole file.
   - `-m -` reads the text from the standard input, for long text.

   Good notes: a decision that the diff does not show, a risk, a question for the user, the place to
   start reading. Do not repeat what the diff says. Do not add a note to each change. Five good notes are
   better than twenty.
4. `gittor review show` checks the result: commits, files, conflicts with the base, notes.
5. Tell the user that the review is ready in the Reviews tab of Gittor. Name the branch and the base.

## Address the notes of the user

1. `gittor review notes --open --json` lists the open notes. Each note has an `id`, a `path`, a `line`
   (0 is the whole file), an `endLine` (0 is one line), the `text`, and the `commit` when it is on one
   commit. `outdated: true` means the file changed after the note, so the line can be a different line
   now: read the text and find the place again.
2. For each note, change the code, or answer the user when you do not agree or need a decision.
3. Commit the changes on the branch. The review shows the new commits at once.
4. Resolve each note that your commit fixed: `gittor review resolve <id> [<id>...]`. Do not resolve a
   note that you only answered, or a note that needs a decision of the user.
5. Tell the user what you changed for each note, and which notes are still open and why.

## Rules

- Do not merge. The user merges with Finish in the app.
- Do not delete or edit the notes of the user. Change only your own notes
  (`gittor review edit-note <id> -m <text>`, `gittor review delete-note <id>`).
- Do not remove or archive a review unless the user asks (`gittor review remove`, `gittor review archive`).
- Use `--json` when you read output with a program. The text output can change.
- A failed command writes `gittor: <reason>` to the standard error and exits with 1 (2 for wrong
  arguments).
