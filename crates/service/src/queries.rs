//! The read commands.

use crate::{err, history, watch, BlameArgs, BlobArgs, CompareArgs, CompareRefsArgs, MergedBranchesArgs, MergedIntoArgs, UrlArgs, TagArgs, RemoteArgs, ReviewArgs, ReviewEdit, CompareResult, FilePair, FilePairArgs, IndexArgs, ImageArgs, MermaidArgs, MermaidSvg, OidArgs, PathArgs, PushInfoArgs, Result, RevSpec, RewriteCheckArgs, Service};
use gittor_git::changelist::{ChangeListOp, LocalChanges};
use gittor_git::history::{Blame, HistoryEntry};
use gittor_git::merge::MergeSides;
use gittor_git::ops::{RepoState, RewriteCheck, RewriteRange};
use gittor_git::remote::PushInfo;
use gittor_git::stash::{Stash, StashDetail};
use gittor_git::worktree::{RecentBranch, Worktree, WorktreeDetails};
use gittor_git::{BranchInfo, Repo, Rev};

impl Service {
    pub fn refs(&self) -> Result<Vec<BranchInfo>> {
        self.with_repo(|r| r.list_refs().map_err(err))
    }

    pub fn worktrees(&self) -> Result<Vec<Worktree>> {
        self.with_repo(|r| r.worktrees().map_err(err))
    }

    /// What each worktree is for, and its state, for the cards of the Worktrees tab.
    pub fn worktree_details(&self) -> Result<Vec<WorktreeDetails>> {
        self.with_repo(|r| r.worktree_details().map_err(err))
    }

    /// What stops the removal of a worktree without --force.
    pub fn worktree_blockers(&self, args: PathArgs) -> Result<gittor_git::worktree::WorktreeBlockers> {
        self.with_repo(|r| r.worktree_blockers(&args.path).map_err(err))
    }

    /// The pattern that decides about a path of the active repository.
    pub fn check_ignore(&self, args: PathArgs) -> Result<Option<gittor_git::global_ignore::IgnoreMatch>> {
        self.with_repo(|r| r.check_ignore(&args.path).map_err(err))
    }

    pub fn recent_branches(&self) -> Result<Vec<RecentBranch>> {
        self.with_repo(|r| r.recent_branches(10).map_err(err))
    }

    pub fn local_changes(&self) -> Result<LocalChanges> {
        self.with_repo(|r| r.local_changes().map_err(err))
    }

    /// Changes the changelists and returns the new local changes.
    pub fn changelist_op(&self, op: ChangeListOp) -> Result<LocalChanges> {
        self.with_repo(|r| {
            r.changelist_op(op).map_err(err)?;
            r.local_changes().map_err(err)
        })
    }

    pub fn push_info(&self, args: PushInfoArgs) -> Result<PushInfo> {
        self.with_repo(|r| r.push_info(args.branch.as_deref()).map_err(err))
    }

    pub fn stashes(&self) -> Result<Vec<Stash>> {
        self.with_repo(|r| r.stashes().map_err(err))
    }

    pub fn stash_detail(&self, args: IndexArgs) -> Result<StashDetail> {
        self.with_repo(|r| r.stash_detail(args.index).map_err(err))
    }

    pub fn merge_sides(&self, args: PathArgs) -> Result<MergeSides> {
        self.with_repo(|r| r.merge_sides(&args.path).map_err(err))
    }

    pub fn file_history(&self, args: PathArgs) -> Result<Vec<HistoryEntry>> {
        self.with_repo(|r| r.file_history(&args.path).map_err(err))
    }

    pub fn blame(&self, args: BlameArgs) -> Result<Blame> {
        self.with_repo(|r| {
            let rev = match Self::rev(r, &args.rev)? {
                Rev::Commit(o) => Some(o),
                Rev::WorkTree => None,
                Rev::EmptyTree => return Err("The file does not exist in this revision".into()),
            };
            r.blame(rev.as_deref(), &args.path).map_err(err)
        })
    }

    /// Counters that go up when the repository or its files change outside the app.
    pub fn watch_state(&self) -> Result<Option<watch::WatchCounters>> {
        self.with(|s| Ok(s.watcher.as_ref().map(|w| w.state.counters())))
    }

    /// The Local History versions of a file or a directory, or of all files when the path is empty.
    pub fn local_history(&self, args: PathArgs) -> Result<Vec<history::Revision>> {
        let h = self.with(|s| Ok(s.history.clone()))?;
        Ok(h.revisions(Some(args.path.as_str()).filter(|p| !p.is_empty()), 2000))
    }

    pub fn local_history_content(&self, args: BlobArgs) -> Result<history::Content> {
        let h = self.with(|s| Ok(s.history.clone()))?;
        Ok(h.content(args.blob.as_deref()))
    }

    /// The favorite branches and tags of the repository, as full ref names. None until the user chooses
    /// favorites. They are in the common git dir, so all worktrees share them.
    pub fn favorites(&self) -> Result<Option<Vec<String>>> {
        self.ref_list("favorites.json")
    }

    pub fn set_favorites(&self, refs: Vec<String>) -> Result<()> {
        self.set_ref_list("favorites.json", refs)
    }

    /// The branches that the user marked as stale, as full ref names. They are in the common git dir, so
    /// all worktrees share them.
    pub fn stale_branches(&self) -> Result<Vec<String>> {
        Ok(self.ref_list("stale-branches.json")?.unwrap_or_default())
    }

    pub fn set_stale_branches(&self, refs: Vec<String>) -> Result<()> {
        self.set_ref_list("stale-branches.json", refs)
    }

    /// Reads a list of refs from a file of the app in the common git dir. None when the file is missing.
    fn ref_list(&self, file: &str) -> Result<Option<Vec<String>>> {
        self.with_repo(|r| {
            let path = gittor_git::app_dir(&r.common_dir()).join(file);
            Ok(std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()))
        })
    }

    fn set_ref_list(&self, file: &str, refs: Vec<String>) -> Result<()> {
        self.with_repo(|r| {
            let dir = gittor_git::app_dir(&r.common_dir());
            std::fs::create_dir_all(&dir).map_err(err)?;
            std::fs::write(dir.join(file), serde_json::to_vec_pretty(&refs).map_err(err)?).map_err(err)
        })
    }

    pub fn commit_template(&self) -> Result<Option<String>> {
        self.with_repo(|r| Ok(r.commit_template()))
    }

    pub fn remotes(&self) -> Result<Vec<gittor_git::remote::RemoteInfo>> {
        self.with_repo(|r| r.remote_details().map_err(err))
    }

    pub fn submodules(&self) -> Result<Vec<gittor_git::submodule::Submodule>> {
        self.with_repo(|r| r.submodules().map_err(err))
    }

    /// The branches of a submodule, for the quick switch of its branch.
    pub fn submodule_branches(&self, args: PathArgs) -> Result<Vec<gittor_git::submodule::SubmoduleBranch>> {
        self.with_repo(|r| r.submodule_branches(&args.path).map_err(err))
    }

    /// The commits between the recorded and the checked-out commit of a submodule, for the Submodules tab.
    pub fn submodule_range(&self, args: PathArgs) -> Result<gittor_git::submodule::SubmoduleRange> {
        self.with_repo(|r| r.submodule_range(&args.path).map_err(err))
    }

    /// The remote branches that contain a commit, as "origin/main", for the protected-branch check.
    pub fn remote_containing(&self, args: OidArgs) -> Result<Vec<String>> {
        self.with_repo(|r| {
            if args.oid.starts_with('-') {
                return Err(format!("{} is not a commit", args.oid));
            }
            let out = r.git(&["for-each-ref", "--contains", &args.oid, "--format=%(refname:lstrip=2)", "refs/remotes"]).map_err(err)?;
            Ok(String::from_utf8_lossy(&out).lines().filter(|l| !l.ends_with("/HEAD")).map(String::from).collect())
        })
    }

    /// The paths of the files of the working tree, for the Files tab: the tracked files and the files that
    /// git does not ignore. Each path shows once, also with a conflict.
    pub fn worktree_files(&self) -> Result<Vec<String>> {
        self.with_repo(|r| {
            let out = r.git(&["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).map_err(err)?;
            let mut files: Vec<String> = out.split(|&b| b == 0).filter(|p| !p.is_empty()).map(|p| String::from_utf8_lossy(p).into_owned()).collect();
            files.sort();
            files.dedup();
            Ok(files)
        })
    }

    /// The files and folders that git ignores, for the Files tab. An empty path gives the whole working
    /// tree; an ignored folder gives its entries.
    pub fn ignored_files(&self, args: PathArgs) -> Result<Vec<String>> {
        self.with_repo(|r| r.ignored_files(&args.path).map_err(err))
    }

    /// The paths of all files in the tree of a commit, for Show Repository at Revision.
    pub fn tree_files(&self, args: OidArgs) -> Result<Vec<String>> {
        self.with_repo(|r| {
            if args.oid.starts_with('-') {
                return Err(format!("{} is not a commit", args.oid));
            }
            let out = r.git(&["ls-tree", "-r", "-z", "--name-only", "--full-tree", &args.oid]).map_err(err)?;
            Ok(out.split(|&b| b == 0).filter(|p| !p.is_empty()).map(|p| String::from_utf8_lossy(p).into_owned()).collect())
        })
    }

    /// One file of a commit.
    pub fn file_at(&self, args: crate::FileAtArgs) -> Result<gittor_git::FileContent> {
        self.with_repo(|r| r.file_content(&Rev::Commit(args.oid.clone()), &args.path).map_err(err))
    }

    /// The commits whose parent is `oid`, newest first, for Go to Child.
    pub fn children(&self, args: OidArgs) -> Result<Vec<String>> {
        self.with(|s| {
            let Some(node) = s.topo.node_of(&args.oid) else { return Ok(Vec::new()) };
            let oid = s.topo.oids[node];
            Ok((0..s.topo.oids.len()).filter(|&n| s.topo.parents[n].contains(&oid)).map(|n| s.topo.oid_hex(n)).collect())
        })
    }

    pub fn head_message(&self) -> Result<String> {
        self.with_repo(|r| r.head_message().map_err(err))
    }

    pub fn state(&self) -> Result<RepoState> {
        self.with_repo(|r| r.state().map_err(err))
    }

    pub fn rewrite_range(&self, args: OidArgs) -> Result<RewriteRange> {
        self.with_repo(|r| r.rewrite_range(&args.oid).map_err(err))
    }

    /// Replays a plan in memory, without a change of the repository, and gives the result of each step.
    pub fn rewrite_check(&self, args: RewriteCheckArgs) -> Result<RewriteCheck> {
        self.with_repo(|r| r.rewrite_check(&args.base, &args.plan).map_err(err))
    }

    pub(crate) fn rev(repo: &Repo, spec: &RevSpec) -> Result<Rev> {
        match spec {
            RevSpec::Commit(o) => Ok(Rev::Commit(o.clone())),
            RevSpec::ParentOf(o) => repo.first_parent(o).map_err(err),
            RevSpec::Worktree => Ok(Rev::WorkTree),
        }
    }

    /// The commits that each of two refs has and the other has not.
    pub fn compare_refs(&self, args: CompareRefsArgs) -> Result<gittor_git::remote::RefComparison> {
        self.with_repo(|r| r.compare_refs(&args.left, &args.right).map_err(err))
    }

    /// The files that conflict when `right` merges into `left`.
    pub fn merge_conflicts(&self, args: CompareRefsArgs) -> Result<Vec<String>> {
        self.with_repo(|r| Ok(r.merge_conflicts(&args.left, &args.right)))
    }

    /// The reviews of the repository, for the Reviews tab.
    pub fn reviews(&self) -> Result<Vec<gittor_git::review::ReviewSummary>> {
        self.with_repo(|r| r.reviews().map_err(err))
    }

    pub fn review(&self, args: ReviewArgs) -> Result<gittor_git::review::ReviewDetail> {
        self.with_repo(|r| r.review(&args.branch).map_err(err))
    }

    /// Changes the review data. It holds the session lock, so two edits do not overwrite each other.
    pub fn review_edit(&self, edit: ReviewEdit) -> Result<()> {
        self.with(|s| {
            let r = &s.repo;
            match edit {
                ReviewEdit::Start { branch, base } => r.start_review(&branch, &base),
                ReviewEdit::Remove { branch } => r.remove_review(&branch),
                ReviewEdit::Archive { branch, archived } => r.archive_review(&branch, archived),
                ReviewEdit::Viewed { branch, paths, viewed, commit } => r.set_viewed(&branch, &paths, viewed, commit.as_deref()),
                ReviewEdit::Comment { branch, path, line, end_line, text, commit } => r.add_review_comment(&branch, &path, line, end_line, &text, commit.as_deref()),
                ReviewEdit::DeleteComment { branch, id } => r.delete_review_comment(&branch, &id),
                ReviewEdit::EditComment { branch, id, text } => r.edit_review_comment(&branch, &id, &text),
                ReviewEdit::ResolveComment { branch, id, resolved } => r.resolve_review_comment(&branch, &id, resolved),
            }
            .map_err(err)
        })
    }

    /// The notes on the local changes of a file, or of all files when `path` is empty. The notes of a
    /// file that changed go away.
    pub fn local_notes(&self, args: PathArgs) -> Result<Vec<gittor_git::local_notes::LocalNote>> {
        let path = (!args.path.is_empty()).then_some(args.path.as_str());
        self.with(|s| s.repo.local_notes(path).map_err(err))
    }

    /// Adds, deletes or resolves a note on the local changes of a file.
    pub fn local_note_edit(&self, edit: gittor_git::local_notes::LocalNoteEdit) -> Result<()> {
        self.with(|s| s.repo.local_note_edit(edit).map_err(err))
    }

    pub fn tag_info(&self, args: TagArgs) -> Result<gittor_git::tags::TagInfo> {
        self.with_repo(|r| r.tag_info(&args.name).map_err(err))
    }

    /// The tags of a remote. It needs the network, so the front end asks only after a fetch or on request.
    pub fn remote_tags(&self, args: RemoteArgs) -> Result<Vec<String>> {
        self.with_repo(|r| r.remote_tags(&args.remote, args.quiet).map_err(err))
    }

    /// Opens a web page in the default browser. Only http and https URLs open, so a remote URL can
    /// never start a program.
    pub fn open_url(&self, args: UrlArgs) -> Result<()> {
        let url = args.url.trim();
        let ok = (url.starts_with("https://") || url.starts_with("http://")) && !url.chars().any(|c| c.is_whitespace() || c.is_control());
        if !ok {
            return Err(format!("not a web address: {url}"));
        }
        let mut cmd = if cfg!(target_os = "macos") {
            std::process::Command::new("open")
        } else if cfg!(windows) {
            // FileProtocolHandler does not go through a shell, so & and | in the URL stay text.
            let mut c = std::process::Command::new("rundll32");
            c.arg("url.dll,FileProtocolHandler");
            c
        } else {
            std::process::Command::new("xdg-open")
        };
        cmd.arg(url).spawn().map(|_| ()).map_err(|e| format!("cannot open the browser: {e}"))
    }

    /// The local branches whose commits are all on a branch, as `git branch --merged`.
    pub fn merged_into(&self, args: MergedIntoArgs) -> Result<gittor_git::cleanup::MergedBranches> {
        self.with_repo(|r| r.merged_into(&args.target).map_err(err))
    }

    /// The local branches that Delete Merged Branches deletes.
    pub fn merged_branches(&self, args: MergedBranchesArgs) -> Result<gittor_git::cleanup::MergedBranches> {
        self.with_repo(|r| r.merged_branches(&args.upstreams).map_err(err))
    }

    pub fn compare(&self, args: CompareArgs) -> Result<CompareResult> {
        self.with_repo(|repo| {
            let (l, r) = (Self::rev(repo, &args.left)?, Self::rev(repo, &args.right)?);
            Ok(CompareResult { changes: repo.list_changes(&l, &r).map_err(err)? })
        })
    }

    /// A Mermaid diagram of the Markdown preview as SVG. It needs no repository.
    pub fn mermaid_svg(&self, args: MermaidArgs) -> Result<MermaidSvg> {
        Ok(match crate::mermaid::svg(&args.source, args.dark, args.bg.as_deref()) {
            Ok(svg) => MermaidSvg { svg: Some(svg), error: None },
            Err(e) => MermaidSvg { svg: None, error: Some(e) },
        })
    }

    /// An image of the repository as a `data:` URL, for the Markdown preview. Null when it is not there.
    pub fn image_data(&self, args: ImageArgs) -> Result<Option<String>> {
        self.with_repo(|repo| repo.image_data(&Self::rev(repo, &args.rev)?, &args.path).map_err(err))
    }

    pub fn file_pair(&self, args: FilePairArgs) -> Result<FilePair> {
        self.with_repo(|repo| {
            let (l, r) = (Self::rev(repo, &args.left)?, Self::rev(repo, &args.right)?);
            let left_path = args.old_path.as_deref().unwrap_or(&args.path);
            Ok(FilePair {
                left: repo.file_content(&l, left_path).map_err(err)?,
                right: repo.file_content(&r, &args.path).map_err(err)?,
            })
        })
    }
}
