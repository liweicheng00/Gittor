//! The cards of the Worktrees tab: the commits of each worktree that no base branch has, and its changes.

use gittor_git::worktree::WorktreeDetails;
use gittor_git::Repo;
use std::path::{Path, PathBuf};
use std::process::Command;

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git").arg("-C").arg(dir).args(["-c", "user.name=Me", "-c", "user.email=me@example.com", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

/// A repository whose main worktree is on `branch`, with one commit.
fn setup(name: &str, branch: &str) -> (PathBuf, PathBuf, Repo) {
    let top = std::env::temp_dir().join(format!("gittor-wtd-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&top);
    let dir = top.join("app");
    std::fs::create_dir_all(&dir).unwrap();
    git(&dir, &["init", "-q", "-b", branch]);
    git(&dir, &["commit", "-q", "--allow-empty", "-m", "Base"]);
    let repo = Repo::open(&dir).unwrap();
    (top, dir, repo)
}

fn of(repo: &Repo, name: &str) -> WorktreeDetails {
    repo.worktree_details().unwrap().into_iter().find(|d| d.path.ends_with(name)).unwrap()
}

#[test]
fn a_worktree_shows_its_own_commits_and_its_changes() {
    let (top, dir, repo) = setup("own", "main");
    let wt = top.join("login");
    git(&dir, &["worktree", "add", "-q", "-b", "feat/login", wt.to_str().unwrap()]);
    let d = of(&repo, "login");
    assert_eq!((d.own, d.subjects.len(), d.changed), (Some(0), 0, Some(0)), "a new worktree has no commit of its own");

    git(&wt, &["commit", "-q", "--allow-empty", "-m", "Add the login form"]);
    git(&wt, &["commit", "-q", "--allow-empty", "-m", "Check the password"]);
    std::fs::create_dir(wt.join("new")).unwrap();
    std::fs::write(wt.join("new/a.txt"), "a").unwrap();
    std::fs::write(wt.join("new/b.txt"), "b").unwrap();
    let d = of(&repo, "login");
    assert_eq!(d.own, Some(2));
    assert_eq!(d.subjects, ["Check the password", "Add the login form"]);
    assert_eq!(d.changed, Some(2), "each file of a new folder counts");
    assert!(d.time > 0 && !d.gone);

    let main = of(&repo, "app");
    assert_eq!((main.own, main.subjects), (None, vec!["Base".to_string()]));

    // Merged: the commits are in the base branch now.
    git(&dir, &["merge", "-q", "--ff-only", "feat/login"]);
    assert_eq!(of(&repo, "login").own, Some(0));
    std::fs::remove_dir_all(&top).unwrap();
}

#[test]
fn the_branch_of_the_main_worktree_is_the_base_without_a_usual_name() {
    let (top, dir, repo) = setup("base", "sit");
    let wt = top.join("fix");
    git(&dir, &["worktree", "add", "-q", "--detach", wt.to_str().unwrap()]);
    git(&wt, &["commit", "-q", "--allow-empty", "-m", "Fix it"]);
    assert_eq!(of(&repo, "fix").own, Some(1));
    // A worktree without its folder has no details.
    std::fs::remove_dir_all(&wt).unwrap();
    assert_eq!(repo.worktree_details().unwrap().len(), 1);
    std::fs::remove_dir_all(&top).unwrap();
}

#[test]
fn a_tracked_branch_that_is_gone_shows() {
    let (top, dir, repo) = setup("gone", "main");
    let origin = top.join("origin.git");
    git(&top, &["init", "-q", "--bare", origin.to_str().unwrap()]);
    git(&dir, &["remote", "add", "origin", origin.to_str().unwrap()]);
    let wt = top.join("old");
    git(&dir, &["worktree", "add", "-q", "-b", "old", wt.to_str().unwrap()]);
    git(&wt, &["push", "-q", "-u", "origin", "old"]);
    assert!(!of(&repo, "old").gone);
    git(&wt, &["push", "-q", "origin", "--delete", "old"]);
    assert!(of(&repo, "old").gone);
    std::fs::remove_dir_all(&top).unwrap();
}
