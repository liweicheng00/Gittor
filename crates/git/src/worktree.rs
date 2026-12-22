//! Worktrees and recently used branches.

use crate::{GitError, Repo, Result};
use serde::Serialize;

#[derive(Debug, Serialize)]
#[derive(ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub path: String,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub detached: bool,
    pub bare: bool,
    pub locked: bool,
    pub prunable: bool,
    /// The worktree that this repository window shows.
    pub current: bool,
    pub main: bool,
}

/// What a worktree is for, and its state: the text of its card in the Worktrees tab.
#[derive(Debug, Default, Serialize, PartialEq, Eq)]
#[derive(ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeDetails {
    pub path: String,
    /// The subjects of the newest commits, newest first: the commits that no base branch has. The main
    /// worktree gives its last commit.
    pub subjects: Vec<String>,
    /// The number of commits that no base branch has. It is null for the main worktree.
    pub own: Option<usize>,
    /// The time of the last commit, in seconds.
    #[ts(type = "number")]
    pub time: i64,
    /// The number of changed and unversioned files, or null when git cannot read them.
    pub changed: Option<usize>,
    /// The tracked branch is gone from the remote, as at the last fetch.
    pub gone: bool,
}

/// What stops `git worktree remove` without --force. Git checks the same: the output of
/// `git status --porcelain --ignore-submodules=none` in the worktree, the submodules, and the lock.
#[derive(Debug, Default, Serialize, PartialEq, Eq)]
#[derive(ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeBlockers {
    /// The first files that git counts, as `git status --short` shows them, for example "?? .DS_Store".
    pub files: Vec<String>,
    /// The number of other files that git counts.
    pub more: usize,
    /// The worktree has a submodule. Git removes such a worktree only with --force, also a clean one.
    pub submodules: bool,
    /// The worktree is locked: the reason, or "" when the lock has none.
    pub locked: Option<String>,
}

impl WorktreeBlockers {
    pub fn clean(&self) -> bool {
        self.files.is_empty() && !self.submodules && self.locked.is_none()
    }
}

#[derive(Debug, Serialize)]
#[derive(ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct RecentBranch {
    pub name: String,
    pub oid: String,
    pub subject: String,
    /// When HEAD last moved to the branch, in seconds.
    pub time: i64,
}

impl Repo {
    pub fn worktrees(&self) -> Result<Vec<Worktree>> {
        let raw = self.git(&["worktree", "list", "--porcelain"])?;
        let text = String::from_utf8_lossy(&raw);
        let here = std::fs::canonicalize(&self.root).unwrap_or_else(|_| self.root.clone());
        let mut out = Vec::new();
        for block in text.split("\n\n").filter(|b| !b.trim().is_empty()) {
            let mut w = Worktree {
                path: String::new(),
                head: None,
                branch: None,
                detached: false,
                bare: false,
                locked: false,
                prunable: false,
                current: false,
                main: out.is_empty(),
            };
            for line in block.lines() {
                let (key, value) = line.split_once(' ').unwrap_or((line, ""));
                match key {
                    "worktree" => w.path = value.to_string(),
                    "HEAD" => w.head = Some(value.to_string()),
                    "branch" => w.branch = Some(value.trim_start_matches("refs/heads/").to_string()),
                    "detached" => w.detached = true,
                    "bare" => w.bare = true,
                    "locked" => w.locked = true,
                    "prunable" => w.prunable = true,
                    _ => {}
                }
            }
            w.current = std::fs::canonicalize(&w.path).map(|p| p == here).unwrap_or(false);
            out.push(w);
        }
        Ok(out)
    }

    /// The details of each worktree that has a folder, in the order of `worktrees`. The status of a large
    /// worktree is slow, so a few threads share the work.
    pub fn worktree_details(&self) -> Result<Vec<WorktreeDetails>> {
        const THREADS: usize = 4;
        let all: Vec<Worktree> = self.worktrees()?.into_iter().filter(|w| !w.bare && !w.prunable).collect();
        let bases = self.base_refs(all.iter().find(|w| w.main).and_then(|w| w.branch.as_deref()));
        let raw = self.git(&["for-each-ref", "--format=%(refname:lstrip=2)%00%(upstream:track)", "refs/heads"])?;
        let gone: std::collections::HashSet<String> =
            String::from_utf8_lossy(&raw).lines().filter_map(|l| l.strip_suffix("\0[gone]")).map(String::from).collect();
        let next = std::sync::atomic::AtomicUsize::new(0);
        let mut out: Vec<(usize, WorktreeDetails)> = std::thread::scope(|scope| {
            let work = || {
                let mut part = Vec::new();
                loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some(w) = all.get(i) else { return part };
                    let mut d = self.details_of(w, &bases);
                    d.gone = w.branch.as_ref().is_some_and(|b| gone.contains(b));
                    part.push((i, d));
                }
            };
            let threads: Vec<_> = (0..THREADS.min(all.len())).map(|_| scope.spawn(work)).collect();
            threads.into_iter().flat_map(|t| t.join().unwrap_or_default()).collect()
        });
        out.sort_by_key(|(i, _)| *i);
        Ok(out.into_iter().map(|(_, d)| d).collect())
    }

    /// The branches that work starts from and goes back to: the default branch of origin, and the usual
    /// names, local and on origin. Without one of them, it is the branch of the main worktree.
    fn base_refs(&self, main: Option<&str>) -> Vec<String> {
        let mut names = vec!["refs/remotes/origin/HEAD".to_string()];
        for b in ["main", "master", "develop"] {
            names.push(format!("refs/heads/{b}"));
            names.push(format!("refs/remotes/origin/{b}"));
        }
        let exists = |r: &String| self.git(&["rev-parse", "-q", "--verify", &format!("{r}^{{commit}}")]).is_ok();
        names.retain(exists);
        if names.is_empty() {
            names.extend(main.map(|b| format!("refs/heads/{b}")).filter(exists));
        }
        names
    }

    fn details_of(&self, w: &Worktree, bases: &[String]) -> WorktreeDetails {
        const SUBJECTS: &str = "5";
        let mut d = WorktreeDetails { path: w.path.clone(), ..Default::default() };
        let text = |args: &[&str]| self.git(args).map(|o| String::from_utf8_lossy(&o).into_owned()).unwrap_or_default();
        // A branch without a commit has a head of zeros.
        if let Some(head) = w.head.as_deref().filter(|h| h.bytes().any(|b| b != b'0')) {
            let last = text(&["log", "-1", "--format=%ct%x00%s", head, "--"]);
            let (time, subject) = last.trim_end().split_once('\0').unwrap_or(("0", ""));
            d.time = time.parse().unwrap_or(0);
            if w.main {
                d.subjects.push(subject.to_string());
            } else {
                let mut range = vec![head, "--not"];
                range.extend(bases.iter().map(String::as_str));
                range.push("--");
                d.own = text(&[&["rev-list", "--count"], &range[..]].concat()).trim().parse().ok();
                d.subjects = text(&[&["log", "--no-merges", "-n", SUBJECTS, "--format=%s"], &range[..]].concat()).lines().map(String::from).collect();
            }
        }
        let status = crate::git_command()
            .arg("-C")
            .arg(&w.path)
            .args(["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"])
            .env("GIT_OPTIONAL_LOCKS", "0")
            .output();
        d.changed = status.ok().filter(|o| o.status.success()).map(|o| o.stdout.split(|&b| b == 0).filter(|e| !e.is_empty()).count());
        d
    }

    /// Adds a worktree at `path`. With `new_branch`, it creates `branch` at `at`; otherwise it checks out
    /// the existing branch `branch`, or detaches at `at` when `branch` is empty.
    pub fn add_worktree(&self, path: &str, branch: &str, new_branch: bool, at: &str) -> Result<()> {
        if path.trim().is_empty() || path.starts_with('-') {
            return Err(GitError("Choose a folder for the worktree".into()));
        }
        let mut args = vec!["worktree", "add"];
        if new_branch {
            if branch.is_empty() || branch.starts_with('-') {
                return Err(GitError("Enter a name for the new branch".into()));
            }
            args.extend(["-b", branch, "--", path]);
            if !at.is_empty() {
                args.push(at);
            }
        } else if branch.is_empty() {
            args.extend(["--detach", "--", path]);
            if !at.is_empty() {
                args.push(at);
            }
        } else {
            args.extend(["--", path, branch]);
        }
        self.git(&args).map(|_| ())
    }

    /// What stops the removal of the worktree at `path` without --force.
    pub fn worktree_blockers(&self, path: &str) -> Result<WorktreeBlockers> {
        const SHOWN: usize = 15;
        let mut out = WorktreeBlockers::default();
        // The lock, from the list of worktrees: "locked" or "locked <reason>".
        let want = std::fs::canonicalize(path).unwrap_or_else(|_| path.into());
        let raw = self.git(&["worktree", "list", "--porcelain"])?;
        for block in String::from_utf8_lossy(&raw).split("\n\n") {
            let wt = block.lines().find_map(|l| l.strip_prefix("worktree ")).unwrap_or("");
            if std::fs::canonicalize(wt).unwrap_or_else(|_| wt.into()) != want {
                continue;
            }
            out.locked = block.lines().find_map(|l| (l == "locked").then(String::new).or_else(|| l.strip_prefix("locked ").map(String::from)));
        }
        let status = crate::git_command()
            .arg("-C")
            .arg(path)
            .args(["status", "--porcelain", "-z", "--ignore-submodules=none"])
            .env("GIT_OPTIONAL_LOCKS", "0")
            .output()
            .map_err(|e| GitError(format!("cannot run git: {e}")))?;
        if !status.status.success() {
            return Err(GitError(String::from_utf8_lossy(&status.stderr).trim().to_string()));
        }
        let mut entries = status.stdout.split(|&b| b == 0).filter(|e| !e.is_empty());
        while let Some(e) = entries.next() {
            let e = String::from_utf8_lossy(e).into_owned();
            // A rename or a copy has its old path in the next entry.
            if e.starts_with('R') || e.starts_with('C') {
                entries.next();
            }
            if out.files.len() < SHOWN {
                out.files.push(e);
            } else {
                out.more += 1;
            }
        }
        // An initialized submodule: its status line does not start with "-".
        let subs = crate::git_command().arg("-C").arg(path).args(["submodule", "status"]).env("GIT_OPTIONAL_LOCKS", "0").output();
        out.submodules = subs.is_ok_and(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).lines().any(|l| !l.is_empty() && !l.starts_with('-')));
        Ok(out)
    }

    /// Removes a worktree. `unlock` unlocks it first; `force` removes it with changes and submodules.
    pub fn remove_worktree(&self, path: &str, force: bool, unlock: bool) -> Result<()> {
        if unlock {
            // A worktree without a lock gives an error here; the removal then tells the real problem.
            let _ = self.git(&["worktree", "unlock", "--", path]);
        }
        let mut args = vec!["worktree", "remove"];
        if force {
            args.push("--force");
        }
        args.extend(["--", path]);
        self.git(&args).map(|_| ())
    }

    pub fn prune_worktrees(&self) -> Result<()> {
        self.git(&["worktree", "prune"]).map(|_| ())
    }

    /// Local branches that HEAD moved to most recently (from the HEAD reflog), newest first. The current
    /// branch is left out.
    pub fn recent_branches(&self, limit: usize) -> Result<Vec<RecentBranch>> {
        let raw = self.git(&["reflog", "show", "--format=%gs%x00%ct", "-n", "1000", "HEAD", "--"]).unwrap_or_default();
        let current = self.git(&["symbolic-ref", "-q", "--short", "HEAD"]).ok().map(|b| String::from_utf8_lossy(&b).trim().to_string());
        let mut names: Vec<(String, i64)> = Vec::new();
        for line in String::from_utf8_lossy(&raw).lines() {
            let (subject, time) = line.split_once('\0').unwrap_or((line, "0"));
            let Some(rest) = subject.strip_prefix("checkout: moving from ") else { continue };
            let Some((_, to)) = rest.rsplit_once(" to ") else { continue };
            if Some(to) == current.as_deref() || names.iter().any(|(n, _)| n == to) {
                continue;
            }
            names.push((to.to_string(), time.parse().unwrap_or(0)));
        }
        let mut out = Vec::new();
        for (name, time) in names {
            if out.len() >= limit {
                break;
            }
            // Keep only names that are still local branches (a reflog line can name a commit or a deleted branch).
            let Ok(raw) = self.git(&["log", "-1", "--format=%H%x00%s", &format!("refs/heads/{name}"), "--"]) else { continue };
            let text = String::from_utf8_lossy(&raw);
            let (oid, subject) = text.trim().split_once('\0').unwrap_or(("", ""));
            if oid.is_empty() {
                continue;
            }
            out.push(RecentBranch { name, oid: oid.to_string(), subject: subject.to_string(), time });
        }
        Ok(out)
    }
}
