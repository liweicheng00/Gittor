//! The files that git ignores, for the Files tab: the list of the whole tree, the entries of an ignored
//! folder, and paths outside the repository.

use gittor_git::Repo;
use std::path::Path;
use std::process::Command;

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

#[test]
fn ignored_files() {
    let dir = std::env::temp_dir().join(format!("gittor-ignored-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("build/out")).unwrap();
    git(&dir, &["init", "-q", "-b", "main"]);
    std::fs::write(dir.join(".gitignore"), "/build/\n.env\n").unwrap();
    std::fs::write(dir.join(".env"), "TOKEN=x\n").unwrap();
    std::fs::write(dir.join("main.rs"), "fn main() {}\n").unwrap();
    std::fs::write(dir.join("build/log.txt"), "built\n").unwrap();
    std::fs::write(dir.join("build/out/app.bin"), "bin\n").unwrap();
    let repo = Repo::open(&dir).unwrap();

    // The whole tree: an ignored folder is one entry, and tracked or unversioned files are not there.
    assert_eq!(repo.ignored_files("").unwrap(), vec![".env", "build/"]);
    // An ignored folder gives its entries, one level deep. A folder ends with "/".
    assert_eq!(repo.ignored_files("build/").unwrap(), vec!["build/log.txt", "build/out/"]);
    assert_eq!(repo.ignored_files("build/out/").unwrap(), vec!["build/out/app.bin"]);
    // A folder that is not there gives nothing.
    assert!(repo.ignored_files("gone/").unwrap().is_empty());
    // A path outside the repository, or without the slash of a folder, is an error.
    for bad in ["../", "/etc/", "build/../../", "build"] {
        assert!(repo.ignored_files(bad).is_err(), "{bad}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}
