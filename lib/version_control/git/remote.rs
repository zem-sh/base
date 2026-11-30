use crate::version_control::git::{GitRemote, IntoStringError};
use anyhow::{bail, Context, Result};
use git2::Repository;
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

/// Run a git remote command. When `passphrase` is provided, a temporary
/// SSH_ASKPASS script supplies it to ssh. Otherwise BatchMode=yes is used.
pub(crate) fn execute_remote_git_command(
    repo_dir: &Path,
    args: &[&str],
    operation: &str,
    passphrase: Option<&str>,
) -> Result<()> {
    let mut cmd = Command::new("git");
    cmd.current_dir(repo_dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .args(args);

    let _temp_dir: Option<tempfile::TempDir>;

    if let Some(pass) = passphrase {
        let dir = tempfile::tempdir()?;
        let script_path = dir.path().join("ssh-askpass");
        let mut f = std::fs::File::create(&script_path)?;
        let escaped = pass.replace('\'', "'\\''");
        write!(f, "#!/bin/sh\nprintf '%s' '{}'", escaped)?;
        drop(f);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o700));
        }

        cmd.env("DISPLAY", "dummy")
            .env("SSH_ASKPASS", script_path.to_str().unwrap_or(""))
            .env("SSH_ASKPASS_REQUIRE", "force");
        // No BatchMode — let ssh try the key and use our ASKPASS

        _temp_dir = Some(dir);
    } else {
        cmd.env("GIT_SSH_COMMAND", "ssh -oBatchMode=yes");
        _temp_dir = None;
    }

    let output = cmd
        .output()
        .with_context(|| format!("Failed to execute git {operation}"))?;

    if output.status.success() {
        return Ok(());
    }

    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let details = if !stderr.is_empty() {
        stderr
    } else if !stdout.is_empty() {
        stdout
    } else {
        "no output".into()
    };
    bail!("Git {operation} failed: {details}");
}

fn run_remote(repo_path: &str, args: &[&str], op: &str, pass: Option<&str>) -> Result<()> {
    execute_remote_git_command(Path::new(repo_path), args, op, pass)
}

pub fn git_push(
    repo_path: String,
    branch: Option<String>,
    remote: String,
    passphrase: Option<String>,
) -> Result<(), String> {
    let mut args = vec!["push", &remote];
    let bs;
    if let Some(ref b) = branch {
        bs = b.clone();
        args.push(&bs);
    }
    run_remote(&repo_path, &args, "push", passphrase.as_deref()).into_string_error()
}

pub fn git_pull(
    repo_path: String,
    branch: Option<String>,
    remote: String,
    passphrase: Option<String>,
) -> Result<(), String> {
    let mut args = vec!["pull", &remote];
    let bs;
    if let Some(ref b) = branch {
        bs = b.clone();
        args.push(&bs);
    }
    run_remote(&repo_path, &args, "pull", passphrase.as_deref()).into_string_error()
}

pub fn git_fetch(
    repo_path: String,
    remote: Option<String>,
    passphrase: Option<String>,
) -> Result<(), String> {
    let mut args = vec!["fetch"];
    let rs;
    if let Some(ref r) = remote {
        rs = r.clone();
        args.push(&rs);
    }
    run_remote(&repo_path, &args, "fetch", passphrase.as_deref()).into_string_error()
}

/// Name of the remote that owns `branch`'s upstream (e.g. `origin` for the
/// upstream branch `origin/main`), falling back to `origin` when it cannot be
/// resolved (no repo, no upstream, or a local `.` upstream).
pub fn git_upstream_remote(repo_path: String, branch: String) -> String {
    let fallback = "origin".to_string();
    let Ok(repo) = Repository::open(&repo_path) else {
        return fallback;
    };
    let Ok(local) = repo.find_branch(&branch, git2::BranchType::Local) else {
        return fallback;
    };
    let Ok(upstream) = local.upstream() else {
        return fallback;
    };
    let Some(upstream_name) = upstream.name().ok().flatten() else {
        return fallback;
    };
    let Some((remote, _)) = upstream_name.split_once('/') else {
        return fallback;
    };
    if repo.find_remote(remote).is_ok() {
        remote.to_string()
    } else {
        fallback
    }
}

pub fn git_get_remotes(repo_path: String) -> Result<Vec<GitRemote>, String> {
    let repo = Repository::open(&repo_path)
        .context("Failed to open repository")
        .into_string_error()?;
    let remote_names = repo
        .remotes()
        .context("Failed to get remote names")
        .into_string_error()?;
    let mut remotes = Vec::new();
    for name in remote_names.iter().flatten() {
        if let Ok(remote) = repo.find_remote(name) {
            if let Some(url) = remote.url() {
                remotes.push(GitRemote {
                    name: name.to_string(),
                    url: url.to_string(),
                });
            }
        }
    }
    Ok(remotes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::version_control::git::git_status;
    use std::process::Command;
    use tempfile::TempDir;

    /// Run `git` in `dir`, failing the test on a non-zero exit.
    fn git(dir: &std::path::Path, args: &[&str]) {
        let out = Command::new("git")
            .args(["-c", "user.name=Test", "-c", "user.email=test@example.com"])
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    /// A work repo cloned from a fresh bare origin with one pushed commit.
    fn setup_cloned_repo(work: &std::path::Path, origin: &std::path::Path) {
        std::fs::create_dir_all(work).unwrap();
        Command::new("git").arg("init").arg("--bare").arg(origin).output().unwrap();
        git(work, &["init", "-b", "main"]);
        git(work, &["remote", "add", "origin", origin.to_str().unwrap()]);
        std::fs::write(work.join("README.md"), "v1\n").unwrap();
        git(work, &["add", "."]);
        git(work, &["commit", "-m", "init"]);
        // `-u` sets main's upstream to origin/main, like a first push.
        git(work, &["push", "-u", "origin", "main"]);
    }

    #[test]
    fn upstream_remote_resolves_from_tracking_branch() {
        let tmp = TempDir::new().unwrap();
        let origin = tmp.path().join("origin.git");
        let work = tmp.path().join("work");
        setup_cloned_repo(&work, &origin);

        let remote = git_upstream_remote(work.to_str().unwrap().to_string(), "main".to_string());
        assert_eq!(remote, "origin");
    }

    #[test]
    fn upstream_remote_falls_back_without_upstream() {
        let tmp = TempDir::new().unwrap();
        let work = tmp.path().join("repo");
        std::fs::create_dir_all(&work).unwrap();
        Command::new("git").arg("init").arg(&work).output().unwrap();

        let remote = git_upstream_remote(work.to_str().unwrap().to_string(), "main".to_string());
        assert_eq!(remote, "origin");
    }

    /// The git-layer sequence `handle_sync_remote` runs: push when ahead,
    /// fetch + pull when behind — both directions must converge to synced.
    #[test]
    fn sync_sequence_pushes_when_ahead_and_pulls_when_behind() {
        let tmp = TempDir::new().unwrap();
        let origin = tmp.path().join("origin.git");
        let work = tmp.path().join("work");
        setup_cloned_repo(&work, &origin);
        let cwd = work.to_str().unwrap().to_string();
        let branch = "main".to_string();
        let remote = git_upstream_remote(cwd.clone(), branch.clone());
        assert_eq!(remote, "origin");

        // Ahead: a local commit is pushed back to origin.
        std::fs::write(work.join("README.md"), "v2\n").unwrap();
        git(&work, &["add", "."]);
        git(&work, &["commit", "-m", "local change"]);
        assert_eq!(git_status(cwd.clone()).unwrap().ahead, 1);
        git_push(cwd.clone(), Some(branch.clone()), remote.clone(), None).unwrap();
        assert_eq!(git_status(cwd.clone()).unwrap().ahead, 0);

        // Behind: a commit lands on the origin side; fetch + pull catches up.
        let mirror = tmp.path().join("mirror");
        Repository::clone(origin.to_str().unwrap(), &mirror).unwrap();
        std::fs::write(mirror.join("OTHER.md"), "remote\n").unwrap();
        git(&mirror, &["add", "."]);
        git(&mirror, &["commit", "-m", "remote change"]);
        git(&mirror, &["push", "origin", "main"]);

        git_fetch(cwd.clone(), Some(remote.clone()), None).unwrap();
        assert_eq!(git_status(cwd.clone()).unwrap().behind, 1);
        git_pull(cwd.clone(), Some(branch), remote, None).unwrap();

        let status = git_status(cwd).unwrap();
        assert_eq!(status.ahead, 0);
        assert_eq!(status.behind, 0);
    }
}
