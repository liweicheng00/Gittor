//! Hidden branches in the log: the commits that only a hidden branch reaches go away, and the history
//! that it shares with other branches stays. A filter with only excluded refs shows the other commits.

use gittor_git::LogFilter;
use gittor_service::{OpenArgs, Service, ViewArgs};
use std::path::Path;
use std::process::Command;

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git").arg("-C").arg(dir).args(["-c", "user.name=Me", "-c", "user.email=me@example.com", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

#[test]
fn hidden_branches() {
    let dir = std::env::temp_dir().join(format!("gittor-hidden-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    git(&dir, &["init", "-q", "-b", "main"]);
    git(&dir, &["commit", "-q", "--allow-empty", "-m", "M1"]);
    git(&dir, &["commit", "-q", "--allow-empty", "-m", "M2"]);
    git(&dir, &["checkout", "-q", "-b", "side"]);
    git(&dir, &["commit", "-q", "--allow-empty", "-m", "S1"]);
    git(&dir, &["commit", "-q", "--allow-empty", "-m", "S2"]);
    git(&dir, &["checkout", "-q", "-b", "other", "main"]);
    git(&dir, &["commit", "-q", "--allow-empty", "-m", "O1"]);
    git(&dir, &["checkout", "-q", "main"]);

    let s = Service::default();
    assert_eq!(s.open(OpenArgs { path: dir.to_string_lossy().into(), view: ViewArgs::default() }).unwrap().total_commits, 5);
    let rows = |filter: LogFilter| {
        let r = s.set_view(ViewArgs { filter, ..ViewArgs::default() }).unwrap();
        (r.row_count, r.filtered)
    };
    let hide = |names: &[&str]| LogFilter { hidden: names.iter().map(|n| n.to_string()).collect(), ..Default::default() };

    assert_eq!(rows(hide(&["side"])), (3, true), "the commits of side go away");
    assert_eq!(rows(hide(&["side", "other"])), (2, true), "two hidden branches");
    // main is hidden, but side and other reach its commits.
    assert_eq!(rows(hide(&["main"])), (5, true), "the shared history stays");
    // A branch of the filter that is also hidden does not show.
    assert_eq!(rows(LogFilter { branches: vec!["side".into(), "other".into()], ..hide(&["side"]) }), (3, true));
    // Only an excluded ref: the commits of the other refs that are not in it.
    assert_eq!(rows(LogFilter { branches: vec!["^main".into()], ..Default::default() }), (3, true));
    assert_eq!(rows(LogFilter::default()), (5, false));
    let _ = std::fs::remove_dir_all(&dir);
}
