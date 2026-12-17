//! The command line of Gittor: `gittor review ...` and `gittor skill`. The app binary runs it before it
//! opens a window, so the commands need no window and no running app. A coding agent uses them to open a
//! review of its branch and to read the notes of the user. The open app sees the changes at once (the
//! watcher counts a change of the reviews file).

use gittor_git::review::{ReviewComment, ReviewDetail, ReviewSummary};
use gittor_git::Repo;
use std::io::{Read, Write};
use std::path::PathBuf;

/// The skill for coding agents. `gittor skill` prints it.
pub const SKILL: &str = include_str!("../../../.claude/skills/gittor-review/SKILL.md");

const USAGE: &str = "\
Usage: gittor [-C <path>] review <command> [<args>]
       gittor skill [--install [<dir>]]

Reviews are local pull requests: the user reads them in the Gittor app.

Commands:
  list [--all] [--json]                 List the reviews. --all adds archived reviews.
  start [<branch>] [--base <branch>]    Start a review of <branch> (default: the current branch)
                                        against <base> (default: the default branch).
                                        On a review that exists, it changes the base.
  show [<branch>] [--json]              Show the commits, the files and the notes of a review.
  notes [<branch>] [--open] [--json]    List the notes. --open skips resolved notes.
  note <path>[:<line>[-<end>]] -m <text> [-b <branch>] [--commit <oid>]
                                        Add a note on lines of the branch version of a file.
                                        Without a line, the note is on the whole file.
                                        -m - reads the text from the standard input.
  resolve <id>... [-b <branch>] [--reopen]
                                        Mark notes as resolved, or as open again.
  edit-note <id> -m <text> [-b <branch>]
                                        Change the text of a note.
  delete-note <id> [-b <branch>]        Delete a note.
  archive [<branch>] [--undo]           Move a review to the Archived group, or back.
  remove [<branch>]                     Remove a review and its notes. The branch stays.

Options:
  -C <path>      Run in <path> instead of the current directory.
  -b, --branch   The branch of the review (default: the current branch).
  --json         Write JSON for scripts.

  skill          Print the skill that tells a coding agent how to use these commands.
  skill --install [<dir>]
                 Write the skill to <dir>/gittor-review/SKILL.md (default: ~/.claude/skills).
";

/// Runs the command line and ends the process, when the first argument is a command of it. Else it
/// returns, and the app starts.
pub fn run_if_requested() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if !is_command(&args) {
        return;
    }
    let mut out = std::io::stdout().lock();
    let code = match run(&args, &mut out, &mut std::io::stdin().lock()) {
        Ok(()) => 0,
        Err(Failure::Usage(m)) => {
            eprintln!("gittor: {m}\nRun \"gittor review --help\" for the commands.");
            2
        }
        Err(Failure::Error(m)) => {
            eprintln!("gittor: {m}");
            1
        }
    };
    let _ = out.flush();
    std::process::exit(code);
}

/// True when the arguments name a command, not a repository to open.
fn is_command(args: &[String]) -> bool {
    let first = if args.first().is_some_and(|a| a == "-C") { args.get(2) } else { args.first() };
    matches!(first.map(String::as_str), Some("review" | "skill" | "help" | "--help" | "-h"))
}

#[derive(Debug, PartialEq)]
pub enum Failure {
    /// The arguments are wrong. The usage follows the message.
    Usage(String),
    /// The command failed.
    Error(String),
}

fn usage(m: impl Into<String>) -> Failure {
    Failure::Usage(m.into())
}

fn error(e: impl std::fmt::Display) -> Failure {
    Failure::Error(e.to_string())
}

/// The parsed arguments of a command.
#[derive(Default)]
struct Args {
    positional: Vec<String>,
    branch: Option<String>,
    base: Option<String>,
    message: Vec<String>,
    commit: Option<String>,
    flags: Vec<String>,
}

impl Args {
    fn parse(args: &[String]) -> Result<Args, Failure> {
        let mut a = Args::default();
        let mut it = args.iter();
        while let Some(arg) = it.next() {
            let mut value = |name: &str| it.next().cloned().ok_or_else(|| usage(format!("{name} needs a value")));
            match arg.as_str() {
                "-b" | "--branch" => a.branch = Some(value(arg)?),
                "--base" => a.base = Some(value(arg)?),
                "-m" | "--message" => a.message.push(value(arg)?),
                "--commit" => a.commit = Some(value(arg)?),
                "--json" | "--all" | "--open" | "--reopen" | "--undo" | "--install" => a.flags.push(arg.clone()),
                s if s.starts_with('-') && s != "-" => return Err(usage(format!("unknown option {s}"))),
                _ => a.positional.push(arg.clone()),
            }
        }
        Ok(a)
    }

    fn has(&self, flag: &str) -> bool {
        self.flags.iter().any(|f| f == flag)
    }

    /// At most `n` positional arguments.
    fn at_most(&self, n: usize) -> Result<(), Failure> {
        match self.positional.get(n) {
            Some(extra) => Err(usage(format!("unexpected argument {extra}"))),
            None => Ok(()),
        }
    }

    /// The text of `-m`. `-m -` reads the standard input. Two or more `-m` are paragraphs, as in git.
    fn text(&self, input: &mut dyn Read) -> Result<String, Failure> {
        if self.message.is_empty() {
            return Err(usage("the text is missing: give -m <text>"));
        }
        let mut parts = Vec::new();
        for m in &self.message {
            if m == "-" {
                let mut s = String::new();
                input.read_to_string(&mut s).map_err(error)?;
                parts.push(s.trim().to_string());
            } else {
                parts.push(m.trim().to_string());
            }
        }
        let text = parts.join("\n\n");
        if text.trim().is_empty() {
            return Err(usage("the text is empty"));
        }
        Ok(text)
    }
}

const COMMANDS: [&str; 10] = ["list", "start", "show", "notes", "note", "resolve", "edit-note", "delete-note", "archive", "remove"];

/// Runs a command. `args` are the arguments after the program name.
pub fn run(args: &[String], out: &mut dyn Write, input: &mut dyn Read) -> Result<(), Failure> {
    let (dir, args) = match args {
        [c, dir, rest @ ..] if c == "-C" => (PathBuf::from(dir), rest),
        [c] if c == "-C" => return Err(usage("-C needs a path")),
        _ => (PathBuf::from("."), args),
    };
    let w = |out: &mut dyn Write, s: &str| out.write_all(s.as_bytes()).map_err(error);
    match args.first().map(String::as_str) {
        Some("help" | "--help" | "-h") => w(out, USAGE),
        Some("skill") => skill(&args[1..], out),
        Some("review") => match args.get(1).map(String::as_str) {
            None | Some("help" | "--help" | "-h") => w(out, USAGE),
            Some(cmd) => {
                if !COMMANDS.contains(&cmd) {
                    return Err(usage(format!("unknown review command {cmd}")));
                }
                let a = Args::parse(&args[2..])?;
                use_git();
                let repo = Repo::open(&dir).map_err(error)?;
                review(&repo, cmd, &a, out, input)
            }
        },
        _ => Err(usage("unknown command")),
    }
}

/// Uses the git program of the settings of the app, as the app does.
fn use_git() {
    let settings = crate::config::load(&crate::config::config_dir());
    let _ = crate::session::use_git(&settings.git_path);
}

fn skill(args: &[String], out: &mut dyn Write) -> Result<(), Failure> {
    let a = Args::parse(args)?;
    a.at_most(1)?;
    if !a.has("--install") {
        a.at_most(0)?;
        return out.write_all(SKILL.as_bytes()).map_err(error);
    }
    let base = match a.positional.first() {
        Some(d) => PathBuf::from(d),
        None => std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".claude").join("skills")).ok_or_else(|| error("there is no home directory: give <dir>"))?,
    };
    let dir = base.join("gittor-review");
    std::fs::create_dir_all(&dir).map_err(error)?;
    let file = dir.join("SKILL.md");
    std::fs::write(&file, SKILL).map_err(error)?;
    writeln!(out, "Wrote {}", file.display()).map_err(error)
}

/// The branch of a command: the option, the positional argument, or the current branch.
fn branch_of(repo: &Repo, given: Option<&String>) -> Result<String, Failure> {
    if let Some(b) = given {
        return Ok(b.clone());
    }
    let out = repo.git(&["symbolic-ref", "--short", "-q", "HEAD"]).unwrap_or_default();
    let b = String::from_utf8_lossy(&out).trim().to_string();
    if b.is_empty() {
        return Err(error("HEAD is not on a branch: give the branch"));
    }
    Ok(b)
}

/// The default base: the branch of `origin/HEAD`, then main, then master.
fn default_base(repo: &Repo, branch: &str) -> Result<String, Failure> {
    let out = repo.git(&["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]).unwrap_or_default();
    let remote_head = String::from_utf8_lossy(&out).trim().to_string();
    let local = remote_head.strip_prefix("origin/").map(String::from);
    let exists = |name: &str| repo.resolve(&format!("refs/heads/{name}")).is_some();
    let candidates = local.into_iter().chain(["main".to_string(), "master".to_string()]);
    for c in candidates {
        if c != branch && exists(&c) {
            return Ok(c);
        }
    }
    if !remote_head.is_empty() && remote_head != branch {
        return Ok(remote_head);
    }
    Err(error("there is no default branch: give --base <branch>"))
}

fn review(repo: &Repo, cmd: &str, a: &Args, out: &mut dyn Write, input: &mut dyn Read) -> Result<(), Failure> {
    let json = a.has("--json");
    let say = |out: &mut dyn Write, s: String| writeln!(out, "{s}").map_err(error);
    let branch_pos = || -> Result<String, Failure> {
        a.at_most(1)?;
        if a.branch.is_some() && !a.positional.is_empty() {
            return Err(usage("give the branch once"));
        }
        branch_of(repo, a.branch.as_ref().or(a.positional.first()))
    };
    match cmd {
        "list" => {
            a.at_most(0)?;
            let all = repo.reviews().map_err(error)?;
            let list: Vec<&ReviewSummary> = all.iter().filter(|r| a.has("--all") || !r.archived).collect();
            if json {
                return say(out, serde_json::to_string_pretty(&list).map_err(error)?);
            }
            if list.is_empty() {
                return say(out, "No reviews".into());
            }
            for r in list {
                say(out, summary_line(r))?;
            }
            Ok(())
        }
        "start" => {
            let branch = branch_pos()?;
            let base = match &a.base {
                Some(b) => b.clone(),
                None => default_base(repo, &branch)?,
            };
            let existed = repo.reviews().map_err(error)?.iter().any(|r| r.branch == branch);
            repo.start_review(&branch, &base).map_err(error)?;
            let d = repo.review(&branch).map_err(error)?;
            let verb = if existed { "Changed the base of the review of" } else { "Started a review of" };
            say(out, format!("{verb} {branch} against {base}: {}, {}.", count(d.summary.commits, "commit"), count(d.summary.files, "file")))
        }
        "show" => {
            let branch = branch_pos()?;
            let d = repo.review(&branch).map_err(error)?;
            if json {
                return say(out, serde_json::to_string_pretty(&d).map_err(error)?);
            }
            say(out, show(&d))
        }
        "notes" => {
            let branch = branch_pos()?;
            let d = repo.review(&branch).map_err(error)?;
            let notes: Vec<&ReviewComment> = d.comment_list.iter().filter(|c| !(a.has("--open") && c.resolved)).collect();
            if json {
                return say(out, serde_json::to_string_pretty(&notes).map_err(error)?);
            }
            if notes.is_empty() {
                return say(out, "No notes".into());
            }
            say(out, notes.iter().map(|c| note_text(c)).collect::<Vec<_>>().join("\n"))
        }
        "note" => {
            a.at_most(1)?;
            let spec = a.positional.first().ok_or_else(|| usage("the file is missing: note <path>[:<line>[-<end>]] -m <text>"))?;
            let (path, line, end) = parse_place(spec)?;
            let text = a.text(input)?;
            let branch = branch_of(repo, a.branch.as_ref())?;
            let d = repo.review(&branch).map_err(error)?;
            if a.commit.is_none() && !d.file_list.iter().any(|f| f.path == path) {
                return Err(error(format!("{path} is not a changed file of the review of {branch}")));
            }
            let before: Vec<String> = d.comment_list.iter().map(|c| c.id.clone()).collect();
            repo.add_review_comment(&branch, &path, line, end, &text, a.commit.as_deref()).map_err(error)?;
            let after = repo.review(&branch).map_err(error)?;
            let id = after.comment_list.iter().find(|c| !before.contains(&c.id)).map(|c| c.id.clone()).unwrap_or_default();
            say(out, format!("Added note #{id} on {}", place(&path, line, end)))
        }
        "resolve" => {
            if a.positional.is_empty() {
                return Err(usage("the note id is missing"));
            }
            let branch = branch_of(repo, a.branch.as_ref())?;
            let reopen = a.has("--reopen");
            for id in &a.positional {
                let id = id.trim_start_matches('#');
                repo.resolve_review_comment(&branch, id, !reopen).map_err(error)?;
                say(out, format!("{} note #{id}", if reopen { "Opened" } else { "Resolved" }))?;
            }
            Ok(())
        }
        "edit-note" => {
            a.at_most(1)?;
            let id = a.positional.first().ok_or_else(|| usage("the note id is missing"))?.trim_start_matches('#').to_string();
            let text = a.text(input)?;
            let branch = branch_of(repo, a.branch.as_ref())?;
            repo.edit_review_comment(&branch, &id, &text).map_err(error)?;
            say(out, format!("Changed note #{id}"))
        }
        "delete-note" => {
            a.at_most(1)?;
            let id = a.positional.first().ok_or_else(|| usage("the note id is missing"))?.trim_start_matches('#').to_string();
            let branch = branch_of(repo, a.branch.as_ref())?;
            let d = repo.review(&branch).map_err(error)?;
            if !d.comment_list.iter().any(|c| c.id == id) {
                return Err(error(format!("there is no note #{id}")));
            }
            repo.delete_review_comment(&branch, &id).map_err(error)?;
            say(out, format!("Deleted note #{id}"))
        }
        "archive" => {
            let branch = branch_pos()?;
            let undo = a.has("--undo");
            repo.archive_review(&branch, !undo).map_err(error)?;
            say(out, format!("{} the review of {branch}", if undo { "Unarchived" } else { "Archived" }))
        }
        "remove" => {
            let branch = branch_pos()?;
            repo.review(&branch).map_err(error)?;
            repo.remove_review(&branch).map_err(error)?;
            say(out, format!("Removed the review of {branch}"))
        }
        other => Err(usage(format!("unknown review command {other}"))),
    }
}

/// `path`, `path:12` or `path:12-20`. Line 0 (no line) is a note on the whole file.
fn parse_place(spec: &str) -> Result<(String, u32, u32), Failure> {
    let bad = || usage(format!("bad place {spec}: give <path>[:<line>[-<end>]]"));
    let Some((path, lines)) = spec.rsplit_once(':') else { return Ok((spec.to_string(), 0, 0)) };
    if lines.is_empty() || !lines.chars().all(|c| c.is_ascii_digit() || c == '-') {
        return Ok((spec.to_string(), 0, 0));
    }
    let (line, end) = match lines.split_once('-') {
        Some((l, e)) => (l.parse::<u32>().map_err(|_| bad())?, e.parse::<u32>().map_err(|_| bad())?),
        None => (lines.parse::<u32>().map_err(|_| bad())?, 0),
    };
    if path.is_empty() || line == 0 || (end != 0 && end < line) {
        return Err(bad());
    }
    Ok((path.to_string(), line, if end == line { 0 } else { end }))
}

fn place(path: &str, line: u32, end: u32) -> String {
    match (line, end) {
        (0, _) => path.to_string(),
        (l, 0) => format!("{path}:{l}"),
        (l, e) => format!("{path}:{l}-{e}"),
    }
}

/// "1 note", "2 notes".
fn count(n: usize, word: &str) -> String {
    format!("{n} {word}{}", if n == 1 { "" } else { "s" })
}

fn summary_line(r: &ReviewSummary) -> String {
    let mut s = format!("{} -> {}", r.branch, r.base);
    if r.archived {
        s.push_str("  archived");
    } else if !r.exists {
        s.push_str(if r.merged { "  merged, branch gone" } else { "  branch or base gone" });
    } else {
        s.push_str(&format!("  {}, {}/{} viewed, {}", count(r.commits, "commit"), r.viewed, count(r.files, "file"), count(r.comments, "note")));
        if r.merged {
            s.push_str(", merged");
        }
        if !r.conflicts.is_empty() {
            s.push_str(&format!(", {}", count(r.conflicts.len(), "conflict")));
        }
    }
    s
}

fn note_text(c: &ReviewComment) -> String {
    let mut head = format!("#{} {}", c.id, place(&c.path, c.line, c.end_line));
    if let Some(commit) = &c.commit {
        head.push_str(&format!(" (commit {})", &commit[..commit.len().min(8)]));
    }
    if c.resolved {
        head.push_str(" [resolved]");
    }
    if c.outdated {
        head.push_str(" [outdated]");
    }
    let body: Vec<String> = c.text.lines().map(|l| format!("    {l}")).collect();
    format!("{head}\n{}", body.join("\n"))
}

fn show(d: &ReviewDetail) -> String {
    let mut s = vec![summary_line(&d.summary)];
    if !d.summary.conflicts.is_empty() {
        s.push(format!("Conflicts: {}", d.summary.conflicts.join(", ")));
    }
    s.push(String::new());
    s.push(format!("Commits ({}):", d.commit_list.len()));
    for c in &d.commit_list {
        s.push(format!("  {} {}", &c.oid[..c.oid.len().min(8)], c.subject));
    }
    s.push(String::new());
    s.push(format!("Files ({}):", d.file_list.len()));
    for f in &d.file_list {
        let mut line = format!("  {} {}", f.status, f.path);
        if let Some(old) = &f.old_path {
            line.push_str(&format!(" (from {old})"));
        }
        if f.viewed {
            line.push_str("  [viewed]");
        }
        if f.comments > 0 {
            line.push_str(&format!("  [{}]", count(f.comments, "note")));
        }
        s.push(line);
    }
    if !d.comment_list.is_empty() {
        s.push(String::new());
        s.push(format!("Notes ({}):", d.comment_list.len()));
        s.extend(d.comment_list.iter().map(note_text));
    }
    s.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places() {
        assert_eq!(parse_place("src/a.rs").unwrap(), ("src/a.rs".into(), 0, 0));
        assert_eq!(parse_place("src/a.rs:12").unwrap(), ("src/a.rs".into(), 12, 0));
        assert_eq!(parse_place("src/a.rs:12-20").unwrap(), ("src/a.rs".into(), 12, 20));
        assert_eq!(parse_place("src/a.rs:12-12").unwrap(), ("src/a.rs".into(), 12, 0));
        assert_eq!(parse_place("C:dir").unwrap(), ("C:dir".into(), 0, 0));
        assert!(parse_place("a.rs:0").is_err());
        assert!(parse_place("a.rs:20-12").is_err());
        assert!(parse_place(":12").is_err());
    }

    #[test]
    fn commands_and_paths() {
        let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(is_command(&v(&["review", "list"])));
        assert!(is_command(&v(&["-C", "/x", "review"])));
        assert!(is_command(&v(&["skill"])));
        assert!(!is_command(&v(&["/path/to/repo"])));
        assert!(!is_command(&v(&[])));
    }
}
