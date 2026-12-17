//! The command line `gittor review ...` against a temporary repository.

use gittor_service::cli::{run, Failure};
use std::path::{Path, PathBuf};
use std::process::Command;

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

/// A repository with `main` and the branch `feature`, which is checked out.
fn repo() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("gittor-cli-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    git(&dir, &["init", "-q", "-b", "main"]);
    git(&dir, &["config", "user.name", "Test"]);
    git(&dir, &["config", "user.email", "test@example.com"]);
    git(&dir, &["config", "commit.gpgsign", "false"]);
    std::fs::write(dir.join("a.txt"), "a\nb\nc\n").unwrap();
    git(&dir, &["add", "."]);
    git(&dir, &["commit", "-q", "-m", "Initial"]);
    git(&dir, &["checkout", "-q", "-b", "feature"]);
    std::fs::write(dir.join("a.txt"), "a\nB\nc\nd\n").unwrap();
    std::fs::write(dir.join("b.txt"), "new\n").unwrap();
    git(&dir, &["add", "."]);
    git(&dir, &["commit", "-q", "-m", "Change"]);
    dir
}

/// Runs a command in `dir` and returns its output.
fn cli(dir: &Path, args: &[&str], input: &str) -> Result<String, Failure> {
    let mut all = vec!["-C".to_string(), dir.display().to_string()];
    all.extend(args.iter().map(|s| s.to_string()));
    let mut out = Vec::new();
    run(&all, &mut out, &mut input.as_bytes())?;
    Ok(String::from_utf8(out).unwrap())
}

fn ok(dir: &Path, args: &[&str]) -> String {
    cli(dir, args, "").unwrap_or_else(|e| panic!("{args:?}: {e:?}"))
}

#[test]
fn a_review_from_the_command_line() {
    let dir = repo();
    // The current branch against the default branch.
    assert_eq!(ok(&dir, &["review", "start"]).trim(), "Started a review of feature against main: 1 commit, 2 files.");
    assert!(ok(&dir, &["review", "list"]).starts_with("feature -> main  1 commit, 0/2 files viewed, 0 notes"));

    assert_eq!(ok(&dir, &["review", "note", "a.txt:2", "-m", "Why B?"]).trim(), "Added note #1 on a.txt:2");
    assert_eq!(ok(&dir, &["review", "note", "a.txt:2-4", "-m", "Range"]).trim(), "Added note #2 on a.txt:2-4");
    assert_eq!(cli(&dir, &["review", "note", "b.txt", "-m", "-"], "From\nstdin\n").unwrap().trim(), "Added note #3 on b.txt");
    // A file that the review does not change takes no note.
    assert!(matches!(cli(&dir, &["review", "note", "x.txt", "-m", "No"], ""), Err(Failure::Error(_))));
    assert!(matches!(cli(&dir, &["review", "note", "a.txt:2"], ""), Err(Failure::Usage(_))));

    let notes: serde_json::Value = serde_json::from_str(&ok(&dir, &["review", "notes", "--json"])).unwrap();
    let notes = notes.as_array().unwrap();
    assert_eq!(notes.len(), 3);
    assert_eq!((notes[1]["line"].as_u64(), notes[1]["endLine"].as_u64()), (Some(2), Some(4)));
    assert_eq!(notes[2]["line"].as_u64(), Some(0));
    assert_eq!(notes[2]["text"].as_str(), Some("From\nstdin"));

    ok(&dir, &["review", "resolve", "1", "#2"]);
    let open: serde_json::Value = serde_json::from_str(&ok(&dir, &["review", "notes", "--open", "--json"])).unwrap();
    assert_eq!(open.as_array().unwrap().len(), 1);
    ok(&dir, &["review", "resolve", "2", "--reopen"]);
    ok(&dir, &["review", "edit-note", "3", "-m", "New text"]);
    ok(&dir, &["review", "delete-note", "1"]);
    assert!(matches!(cli(&dir, &["review", "delete-note", "1"], ""), Err(Failure::Error(_))));
    let show = ok(&dir, &["review", "show"]);
    assert!(show.contains("#2 a.txt:2-4\n    Range"), "{show}");
    assert!(show.contains("#3 b.txt\n    New text"), "{show}");
    assert!(!show.contains("Why B?"), "{show}");

    // Archive, and the list without --all.
    ok(&dir, &["review", "archive"]);
    assert_eq!(ok(&dir, &["review", "list"]).trim(), "No reviews");
    assert!(ok(&dir, &["review", "list", "--all"]).contains("archived"));
    ok(&dir, &["review", "remove", "feature"]);
    assert_eq!(ok(&dir, &["review", "list", "--all"]).trim(), "No reviews");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn wrong_arguments() {
    let dir = std::env::temp_dir();
    assert!(matches!(cli(&dir, &["review", "start", "--nope"], ""), Err(Failure::Usage(_))));
    assert!(matches!(cli(&dir, &["review", "frobnicate"], ""), Err(Failure::Usage(_))));
    assert!(matches!(cli(&dir, &["nothing"], ""), Err(Failure::Usage(_))));
    assert!(ok(&dir, &["review", "--help"]).contains("Usage: gittor"));
    assert!(ok(&dir, &["skill"]).starts_with("---\nname: gittor-review"));
}
