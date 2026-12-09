//! Per-window WebView storage with an exclusive per-id lock (F19 Runner, F28 Code Game Preview).
//!
//! Linux WebKitGTK: `.incognito(true)` makes wry discard the shared WebContext and build an
//! ephemeral one; tauri-runtime-wry then skips custom-protocol registration, so a
//! `tauri://localhost/…` page has no handler and WebKit shows "The URL can't be shown".
//! Each isolated window therefore gets its **own data directory** (protocols register, storage is
//! still per window and never shared with the workbench, plugins or other windows — F1) and
//! incognito stays off so that context is used. macOS / Windows do not skip the registration and
//! keep the non-persistent store.
//!
//! Scope and safety: the root lives under the effective data home (`AGENT_VITALS_HOME` /
//! `overview::data_home()`), never the OS-user cache, so processes with different homes never see
//! each other's directories. Every `<id>` directory has an exclusive `<id>.lock`; sweeping only
//! deletes directories whose lock it can take, so a live window's data is never removed.
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Result of a non-blocking exclusive file lock attempt (F21: cross-platform).
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum FileLockError { Busy, Unavailable }

/// Open (creating if needed) the lock file and take a non-blocking exclusive lock with std
/// `File::try_lock` (Rust 1.89): flock on Unix, LockFileEx on Windows — mandatory per-handle
/// exclusion on both. A second handle in the same process cannot take it either, which the
/// tests use to simulate a concurrent process.
pub(crate) fn try_lock_exclusive(path: &Path) -> Result<std::fs::File, FileLockError> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    { use std::os::unix::fs::OpenOptionsExt; options.mode(0o600); }
    let file = options.open(path).map_err(|_| FileLockError::Unavailable)?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(std::fs::TryLockError::WouldBlock) => Err(FileLockError::Busy),
        Err(std::fs::TryLockError::Error(_)) => Err(FileLockError::Unavailable),
    }
}

/// `<root>/<id>`. The id only accepts `[A-Za-z0-9_-]` (1..=128); no path component can escape root.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn data_dir(root: &Path, id: &str) -> Option<PathBuf> {
    let valid = !id.is_empty() && id.len() <= 128
        && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
    valid.then(|| root.join(id))
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn lock_path(root: &Path, id: &str) -> Option<PathBuf> {
    data_dir(root, id).map(|_| root.join(format!("{id}.lock")))
}

/// Take `<id>.lock` first (a busy lock is refused; never take someone else's directory), then
/// clear a same-named leftover and create the directory so every window starts from empty storage.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn claim_dir(root: &Path, id: &str) -> Result<(PathBuf, std::fs::File), &'static str> {
    let dir = data_dir(root, id).ok_or("webview_store_id_invalid")?;
    let lock_path = lock_path(root, id).ok_or("webview_store_id_invalid")?;
    std::fs::create_dir_all(root).map_err(|_| "webview_store_unavailable")?;
    let lock = try_lock_exclusive(&lock_path).map_err(|_| "webview_store_unavailable")?;
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|_| "webview_store_unavailable")?;
    Ok((dir, lock))
}

/// Window destroyed: remove the directory and the lock file, then drop the lock.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn release_dir(root: &Path, id: &str, lock: std::fs::File) {
    if let Some(dir) = data_dir(root, id) { let _ = std::fs::remove_dir_all(dir); }
    if let Some(path) = lock_path(root, id) { let _ = std::fs::remove_file(path); }
    drop(lock);
}

/// Sweep leftovers (crash or failed removal): only validly named sub-directories of root; `keep`
/// is the window about to open. Only a directory whose `<id>.lock` can be taken is deleted — a lock
/// held by any process (including another handle in this one) means a live window and is kept.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn purge_stale(root: &Path, keep: &str) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if name == keep || data_dir(root, name).is_none() { continue; }
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) { continue; }
        let Some(lock_path) = lock_path(root, name) else { continue };
        let Ok(lock) = try_lock_exclusive(&lock_path) else { continue };
        release_dir(root, name, lock);
    }
}

/// One family of isolated windows (Runner, Code Game Preview): its root directory name under
/// `<home>/state/creator/code-games/`, the locks this process holds, and the error codes it reports.
pub(crate) struct WindowStore {
    dir_name: &'static str,
    log_target: &'static str,
    invalid: &'static str,
    unavailable: &'static str,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    held: Mutex<BTreeMap<String, (PathBuf, std::fs::File)>>,
}

impl WindowStore {
    pub(crate) const fn new(dir_name: &'static str, log_target: &'static str, invalid: &'static str, unavailable: &'static str) -> Self {
        Self { dir_name, log_target, invalid, unavailable, held: Mutex::new(BTreeMap::new()) }
    }

    /// `<home>/state/creator/code-games/<dir_name>`.
    pub(crate) fn root(&self, home: &Path) -> PathBuf {
        home.join("state/creator/code-games").join(self.dir_name)
    }

    /// Storage policy for a new window (call before `.build()`): Linux gets a per-id data directory
    /// with incognito off; macOS / Windows keep `.incognito(true)`.
    pub(crate) fn apply<'a>(&self, home: &Path, id: &str,
        builder: tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle>) -> Result<tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle>, &'static str> {
        #[cfg(target_os = "linux")]
        {
            let root = self.root(home);
            purge_stale(&root, id);
            let (dir, lock) = claim_dir(&root, id).map_err(|error| {
                agent_vitals_runtime::logging::log_warn(self.log_target, &format!("webview data dir: {error}"));
                if error == "webview_store_id_invalid" { self.invalid } else { self.unavailable }
            })?;
            self.held.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(id.to_owned(), (root, lock));
            Ok(builder.data_directory(dir).incognito(false))
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (home, id, self.log_target, self.invalid, self.unavailable);
            Ok(builder.incognito(true))
        }
    }

    /// Window destroyed: remove its directory and lock (no-op on other platforms or unknown ids).
    /// A directory WebKit is still tearing down is left for the next `apply` sweep.
    pub(crate) fn release(&self, id: &str) {
        #[cfg(target_os = "linux")]
        {
            let held = self.held.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(id);
            if let Some((root, lock)) = held { release_dir(&root, id, lock); }
        }
        #[cfg(not(target_os = "linux"))]
        { let _ = id; }
    }
}

/// F40：隔离窗口（Runner `city-run-*`、Preview `code-preview-*`）的 label 判定。
pub(crate) fn is_isolated_window_label(label: &str) -> bool {
    label.starts_with("city-run-") || label.starts_with("code-preview-")
}

/// F40 根因：Linux 上 tauri-runtime-wry 故意让每个 data_directory 的 WebContext 活到
/// 应用退出（tauri#14626，规避 WebKit 网络进程不退）。隔离窗口每次用独立 data
/// directory → 每个 Run/Preview 都有自己的 WebContext；webview 销毁后该 context 的
/// WebKitWebProcess 仍被保留（进程缓存），约 660MB 常驻到退出。关窗前显式
/// `terminate_web_process()` 让这个 Run 的渲染进程立刻退出。只作用于该 webview
/// 自己的 context，不影响 City/Studio（plugin-webview context）。
/// 必须在 webview 还活着时调用：CloseRequested、或 destroy 之前。
pub(crate) fn terminate_web_process(window: &tauri::WebviewWindow, log_target: &str) {
    #[cfg(target_os = "linux")]
    {
        let label = window.label().to_owned();
        let target = log_target.to_owned();
        let result = window.with_webview(move |platform| {
            use webkit2gtk::WebViewExt;
            platform.inner().terminate_web_process();
            agent_vitals_runtime::logging::log_info(&target, &format!("web process terminated window={label}"));
        });
        if let Err(error) = result {
            agent_vitals_runtime::logging::log_warn(log_target, &format!("terminate web process failed window={} error={error}", window.label()));
        }
    }
    #[cfg(not(target_os = "linux"))]
    { let _ = (window, log_target); }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// F40：只有 Runner/Preview 隔离窗口在关闭前终止渲染进程；City/Studio/工作台不受影响，
    /// 且所有关窗路径（× / close / destroy 兜底）都先终止。
    #[test]
    fn isolated_windows_terminate_their_web_process_before_closing() {
        assert!(is_isolated_window_label("city-run-game-run-1"));
        assert!(is_isolated_window_label("code-preview-preview-a"));
        for label in ["workbench", "plugin-city-1", "plugin-creator-studio-2"] { assert!(!is_isolated_window_label(label), "{label}"); }
        let lib = include_str!("lib.rs");
        let close = lib.split("WindowEvent::CloseRequested { api, .. } = event {").nth(1).unwrap();
        assert!(close.split("if window.label() == \"workbench\"").next().unwrap().contains("terminate_web_process"),
            "CloseRequested must terminate an isolated window's web process before it closes");
        let runner = include_str!("city_run_window.rs");
        let handle = runner.split("impl RunnerWindowHandle for WebviewWindow").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert_eq!(handle.matches("terminate_web_process").count(), 2, "close and destroy fallback both terminate first");
    }

    fn temp_home(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!("{tag}-{}-{}", crate::creator_store::now_ms(), std::process::id()))
    }

    /// Storage directories are per id and the id cannot escape the root.
    #[test]
    fn webview_dirs_are_per_id_and_confined() {
        let root = Path::new("/cache/webview-store");
        assert_eq!(data_dir(root, "game-run85ba2a41").unwrap(), root.join("game-run85ba2a41"));
        assert_ne!(data_dir(root, "game-run-a"), data_dir(root, "game-run-b"));
        for bad in ["", "..", "../x", "a/b", "a b", ".hidden", &"x".repeat(129)] {
            assert!(data_dir(root, bad).is_none(), "{bad:?} must be rejected");
        }
    }

    /// Only leftovers are swept — the window about to open and locked (live) ones are kept, invalid
    /// names are never touched.
    #[test]
    fn stale_dirs_are_purged_but_live_and_next_are_kept() {
        let home = temp_home("webview-store-purge");
        let root = home.join("root");
        let (live_dir, live_lock) = claim_dir(&root, "live").unwrap();
        std::fs::create_dir_all(live_dir.join("WebKit")).unwrap();
        for name in ["next", "stale"] { std::fs::create_dir_all(root.join(name).join("WebKit")).unwrap(); }
        std::fs::create_dir_all(root.join("not valid")).unwrap();
        purge_stale(&root, "next");
        assert!(root.join("live/WebKit").is_dir(), "a locked (live) window dir is never purged");
        assert!(root.join("next").is_dir());
        assert!(!root.join("stale").exists());
        assert!(!root.join("stale.lock").exists());
        assert!(root.join("not valid").is_dir(), "names outside the id alphabet are never touched");
        // A second claim of a live id is refused and never clears someone else's directory.
        assert_eq!(claim_dir(&root, "live").unwrap_err(), "webview_store_unavailable");
        assert_eq!(claim_dir(&root, "../x").unwrap_err(), "webview_store_id_invalid");
        assert!(root.join("live/WebKit").is_dir());
        release_dir(&root, "live", live_lock);
        assert!(!root.join("live").exists());
        std::fs::remove_dir_all(home).ok();
    }

    /// Two data homes never see each other; a live lock protects data even from a sweep in the same
    /// root, and the directory becomes reclaimable only after the lock is released.
    #[test]
    fn roots_are_scoped_per_data_home() {
        let store = WindowStore::new("probe-webview", "test", "invalid", "unavailable");
        let (home_a, home_b) = (temp_home("webview-store-home-a"), temp_home("webview-store-home-b"));
        let (root_a, root_b) = (store.root(&home_a), store.root(&home_b));
        assert!(root_a.starts_with(&home_a) && root_b.starts_with(&home_b));
        assert_ne!(root_a, root_b);
        let (dir_a, lock_a) = claim_dir(&root_a, "shared").unwrap();
        std::fs::write(dir_a.join("marker"), b"a").unwrap();
        let (dir_b, lock_b) = claim_dir(&root_b, "shared").unwrap();
        assert_ne!(dir_a, dir_b);
        purge_stale(&root_b, "other");
        assert!(dir_a.join("marker").is_file(), "home B never touches home A");
        purge_stale(&root_a, "other");
        assert!(dir_a.join("marker").is_file(), "a live lock protects the window's data");
        drop(lock_a);
        purge_stale(&root_a, "other");
        assert!(!dir_a.exists());
        release_dir(&root_b, "shared", lock_b);
        std::fs::remove_dir_all(home_a).ok();
        std::fs::remove_dir_all(home_b).ok();
    }

    /// F21: the exclusive lock is mutual, released on drop, created when missing.
    #[test]
    fn exclusive_file_lock_is_mutual_and_released_on_drop() {
        let home = temp_home("webview-store-file-lock");
        std::fs::create_dir_all(&home).unwrap();
        let path = home.join("probe.lock");
        let first = try_lock_exclusive(&path).unwrap();
        assert_eq!(try_lock_exclusive(&path).unwrap_err(), FileLockError::Busy);
        drop(first);
        let again = try_lock_exclusive(&path).unwrap();
        drop(again);
        assert_eq!(try_lock_exclusive(&home.join("missing-dir/probe.lock")).unwrap_err(), FileLockError::Unavailable);
        std::fs::remove_dir_all(home).ok();
    }

    /// The Linux policy: own data directory, incognito off; every other platform keeps incognito.
    #[test]
    fn apply_uses_a_data_directory_on_linux_and_incognito_elsewhere() {
        let source = include_str!("isolated_webview_store.rs");
        let apply = source.split("pub(crate) fn apply<").nth(1).unwrap().split("\n    }\n").next().unwrap();
        let (linux, other) = apply.split_once("#[cfg(not(target_os = \"linux\"))]").unwrap();
        assert!(linux.contains("purge_stale(&root, id)") && linux.contains("claim_dir(&root, id)"));
        assert!(linux.contains(".data_directory(dir).incognito(false)"));
        assert!(other.contains(".incognito(true)") && !other.contains("data_directory"));
    }
}
