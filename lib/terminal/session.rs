use std::collections::HashMap;
use std::sync::Arc;

use tokio::sync::mpsc;
use tokio::sync::{Mutex, RwLock};

use zem_addon_sdk::AddonContext;
use zem_addon_sdk::OutputEvent;

use crate::terminal::agent::{
    is_viewport_navigation, now_ms, setting_bool, AgentKind, AgentRegistry, AgentSnapshot,
};
use crate::terminal::osc::Osc1337Event;
use crate::terminal::pty::{self, PtySession};

const DEFAULT_AUTOSAVE_INTERVAL_SECS: u64 = 10;

pub const DEFAULT_SCROLLBACK_SIZE: usize = 10 * 1024 * 1024;

/// Hard cap on the scrollback replayed to a newly attached client. Users can
/// configure a larger scrollback, but replay is copied and pushed through the
/// addon socket on every attach, so the initial screen stays bounded at the
/// default size.
const MAX_REPLAY_BYTES: usize = DEFAULT_SCROLLBACK_SIZE;

/// Host data key holding the pane size the persisted scrollback was written at,
/// encoded as `"{cols}x{rows}"`.
const SCROLLBACK_SIZE_KEY: &str = "scrollback_size";

/// Fast agent-watch cadence, used while something can change imminently: a
/// pane is armed for an agent command (the process may still be booting) or a
/// detected agent is not idle. Deliberately fast (400ms): full-screen TUI
/// agents like Pi keep their working signal (the `⠋ Working...` braille
/// spinner) on screen only for the duration of each request — for a fast model
/// that window can be ~1s — so a slower tick would often land entirely
/// outside it and "working" would never be persisted.
const AGENT_WATCH_INTERVAL_FAST: std::time::Duration = std::time::Duration::from_millis(400);

/// Idle agent-watch cadence. With no armed command and no agent detected there
/// is nothing time-sensitive to observe, so the loop backs off to one `ps`
/// snapshot every two seconds instead of paying for five per second in every
/// open terminal. An arm wakes it immediately via `watch_kick`.
const AGENT_WATCH_INTERVAL_IDLE: std::time::Duration = std::time::Duration::from_secs(2);

/// How long an armed pane tolerates the agent process not showing up in the
/// process snapshot before the arm is dropped. Must comfortably outlast slow
/// agent boots: `claude`/`codex` spawn a node/bun runtime and can take
/// several seconds to exec their main process (cold `npx`/`bunx` resolution
/// longer), and a single `ps` snapshot can miss a mid-fork process. A drop
/// here is final — the pane is never re-inspected — so this window is the
/// difference between "detected" and "not detected at all".
///
/// After the window, an armed pane whose agent process is gone is treated as
/// closed — detection terminates (launch-mode panes have no shell integration
/// `CmdEnd`, so the process tree is their close signal).
const ARM_CONFIRM_MS: u64 = 15_000;

#[derive(Clone)]
pub struct SessionManager {
    sessions: Arc<Mutex<HashMap<i32, PtySession>>>,
    ctx: AddonContext,
    settings: Arc<Mutex<serde_json::Value>>,
    create_lock: Arc<tokio::sync::Mutex<()>>,
    /// Agent mechanisms + identity tables. Read on every detection tick,
    /// written when settings change (enable toggles / custom markers).
    agents: Arc<RwLock<AgentRegistry>>,
    /// Panes with an active agent command (`(kind, armed_at_ms)`). Detection
    /// is tied to the command lifecycle: armed when an agent command starts
    /// (shell `CmdStart` or a launch command), disarmed when it ends
    /// (`CmdEnd` or the agent process disappearing).
    agent_arms: Arc<Mutex<HashMap<i32, (AgentKind, u64)>>>,
    /// Monotonic command generations. Watch ticks capture a generation and
    /// re-check it before host writes, so an old async tick cannot resurrect
    /// an agent after CmdEnd or a new command.
    agent_generations: Arc<Mutex<HashMap<i32, u64>>>,
    /// Serializes host metadata writes for each pane. A watch tick can await
    /// several RPCs; this prevents CmdEnd cleanup from interleaving and lets
    /// the final clear win over an older persistence operation.
    agent_write_locks: Arc<Mutex<HashMap<i32, Arc<tokio::sync::Mutex<()>>>>>,
    /// Wakes the agent watch loop early (when a pane arms an agent command or
    /// a session is created) so startup detection never waits out the idle
    /// cadence.
    watch_kick: Arc<tokio::sync::Notify>,
}

impl SessionManager {
    pub fn new(ctx: AddonContext) -> Self {
        let mgr = Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            ctx,
            settings: Arc::new(Mutex::new(
                serde_json::Value::Object(serde_json::Map::new()),
            )),
            create_lock: Arc::new(tokio::sync::Mutex::new(())),
            agents: Arc::new(RwLock::new(AgentRegistry::builtin())),
            agent_arms: Arc::new(Mutex::new(HashMap::new())),
            agent_generations: Arc::new(Mutex::new(HashMap::new())),
            agent_write_locks: Arc::new(Mutex::new(HashMap::new())),
            watch_kick: Arc::new(tokio::sync::Notify::new()),
        };
        mgr.spawn_agent_watch();
        mgr
    }

    pub async fn load_settings(&self) {
        if let Ok(settings) = self.ctx.get_settings().await {
            let mut s = self.settings.lock().await;
            *s = settings.clone();
            drop(s);
            self.apply_settings(&settings).await;
        }
    }

    /// Rebuild the agent registry from settings (per-agent enable toggles and
    /// custom status markers). Runs at startup and on every `settings_changed`.
    async fn apply_settings(&self, settings: &serde_json::Value) {
        let mut registry = self.agents.write().await;
        registry.configure(settings);
        tracing::debug!(agents = registry.mechanisms_len(), "agent settings applied");
    }

    /// React to the host's `settings_changed` app event. The event is
    /// broadcast to every addon process, so only our own addon's settings are
    /// applied. Re-reading from the host keeps the local cache authoritative
    /// regardless of how the settings were changed.
    pub async fn handle_settings_changed(&self, payload: &serde_json::Value) {
        let addon_id = payload
            .get("addon_id")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        // The event carries the canonical manifest id (`sh.zem.base`) while this
        // addon was spawned with the short key (`base`); accept either.
        let is_ours = addon_id == self.ctx.addon_id() || addon_id == crate::ADDON_ID;
        if !is_ours {
            return;
        }
        tracing::info!("terminal addon settings changed — reapplying agent detection");
        self.load_settings().await;
    }

    pub async fn get_scrollback_size(&self) -> usize {
        let settings = self.settings.lock().await;
        settings
            .get("max_scrollback_size")
            .and_then(|v| v.as_u64())
            .map(|v| (v * 1024 * 1024) as usize)
            .unwrap_or(DEFAULT_SCROLLBACK_SIZE)
    }

    pub async fn get_autosave_interval(&self) -> std::time::Duration {
        let settings = self.settings.lock().await;
        let secs = settings
            .get("autosave_interval_seconds")
            .and_then(|v| v.as_u64())
            .unwrap_or(DEFAULT_AUTOSAVE_INTERVAL_SECS);
        std::time::Duration::from_secs(secs.clamp(1, 300))
    }

    /// `temp_cwd` — whether an idle pane inside a git working tree shows the
    /// repository name instead of the folder name as its temp title.
    async fn use_git_repo_name(&self) -> bool {
        let settings = self.settings.lock().await;
        setting_bool(&settings, "temp_cwd", false)
    }

    /// Minimum command duration before a completion notification is sent —
    /// failed or successful (`notify_duration_seconds`, default 30s).
    async fn get_notify_threshold(&self) -> std::time::Duration {
        let settings = self.settings.lock().await;
        let secs = settings
            .get("notify_duration_seconds")
            .and_then(|v| v.as_u64())
            .unwrap_or(30);
        std::time::Duration::from_secs(secs.clamp(1, 3600))
    }

    /// `notify_success` — whether long-running successful commands get a
    /// completion notification. Failures always notify (past the threshold).
    async fn get_notify_success(&self) -> bool {
        let settings = self.settings.lock().await;
        setting_bool(&settings, "notify_success", false)
    }

    pub async fn create(
        &self,
        pane_id: i32,
        cwd: &str,
        extra: &serde_json::Value,
    ) -> Result<(), String> {
        // Stop old session if any (save scrollback to DB first)
        {
            let mut sessions = self.sessions.lock().await;
            if let Some(mut old) = sessions.remove(&pane_id) {
                tracing::info!("pane {} - stopping existing session", pane_id);
                let scrollback_data = old.scrollback.lock().await.get_all();
                let size = old.replay.lock().await.size();
                old.stop();
                self.save_scrollback_data(pane_id, scrollback_data, size)
                    .await;
            }
        }

        let scrollback_size = self.get_scrollback_size().await;

        // Create new PTY
        let launch = extra.get("launch").unwrap_or(&serde_json::Value::Null);
        let explicit_args: Vec<String> = launch
            .get("args")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        let (command, args) = match launch.get("command").and_then(|v| v.as_str()) {
            Some(raw) => {
                let mut parts = raw.split_whitespace();
                let prog = parts.next().unwrap_or_default();
                let mut split_args: Vec<String> = parts.map(|s| s.to_string()).collect();
                if !explicit_args.is_empty() {
                    split_args = explicit_args;
                }
                (if prog.is_empty() { None } else { Some(prog) }, split_args)
            }
            None => (None, explicit_args),
        };
        let init_cols = extra
            .get("init_cols")
            .and_then(|v| v.as_u64())
            .unwrap_or(80) as u16;
        let init_rows = extra
            .get("init_rows")
            .and_then(|v| v.as_u64())
            .unwrap_or(24) as u16;
        let mut parts = pty::open_pty(pane_id, cwd, command, &args, init_cols, init_rows)?;
        let reader = std::mem::replace(&mut parts.reader, Box::new(std::io::empty()));
        let session = PtySession::new(pane_id, cwd, parts, scrollback_size, init_cols, init_rows);
        let launch_agent_kind = self.launch_agent_kind(extra).await;
        if let Some(kind) = launch_agent_kind {
            // Arm before starting the reader. A directly launched Pi process
            // can paint its first full-screen frame immediately; pre-arming
            // here prevents that frame from being wiped by a later async arm.
            session.agent.lock().await.pre_arm(kind, now_ms());
        }

        // Load saved scrollback from DB and replay it into the new session's buffer
        let saved_scrollback = self.load_scrollback_from_db(pane_id).await;
        if !saved_scrollback.is_empty() {
            session.scrollback.lock().await.write(&saved_scrollback);
            // Rebuild the rendered screen model from the persisted bytes. The
            // model collapses stale TUI frames to their final screen, so the
            // attach replay does not re-stack every frame ever painted (the
            // session-switch symptom).
            //
            // Parse them at the width they were written at, not at the width
            // the pane happens to open at: a narrower model wraps every wider
            // row, and the row that holds the shell's last prompt (prompt text
            // plus a right-aligned segment, i.e. full width) splits into a
            // second, almost blank row. That orphan row then sits directly
            // above the new shell's prompt and is replayed on every attach.
            // Once the client's attach resize arrives, wider rows are clipped
            // instead of reflowed, so they stay on one line. The height is
            // left as the pane opened: it only decides how much of the history
            // starts as scrollback, and a taller restore could park rows in
            // the transient-shrink hold, where no replay shows them.
            if let Some((cols, _)) = self.load_scrollback_size(pane_id).await {
                let rows = session.replay.lock().await.size().1;
                session.replay.lock().await.resize(cols, rows);
            }
            session.replay.lock().await.feed(&saved_scrollback);
            tracing::info!(
                "pane {} - loaded {} bytes of scrollback from DB",
                pane_id,
                saved_scrollback.len()
            );
        }

        // Seed only line-oriented tail history. A fresh TUI agent must not
        // replay old escape sequences into its new screen model: stale Pi
        // frames can otherwise look like a live spinner before the new process
        // paints its first screen.
        if !saved_scrollback.is_empty() {
            session.agent.lock().await.seed_tail(&saved_scrollback);
        }

        // Set up channels for background tasks
        let (_cwd_tx, cwd_rx) = mpsc::channel::<String>(4);
        // Status markers must never back-pressure the PTY reader. The watcher
        // deliberately waits during command debounce, so a bounded channel
        // could block terminal output and make agent startup look frozen.
        let (_status_tx, status_rx) = mpsc::unbounded_channel::<Osc1337Event>();

        // Spawn CWD watcher
        let mgr_cwd = self.clone();
        let pane_id_cwd = pane_id;
        tokio::spawn(async move {
            Self::watch_cwd(mgr_cwd, pane_id_cwd, cwd_rx).await;
        });

        // Spawn status watcher
        let mgr_status = self.clone();
        let ctx_status = self.ctx.clone();
        let pane_id_status = pane_id;
        tokio::spawn(async move {
            SessionManager::watch_status(&mgr_status, ctx_status, pane_id_status, status_rx).await;
        });

        // Spawn reader thread. When a shell pane's process ends (EOF — e.g.
        // the user typed `exit` or hit Ctrl+D at an empty prompt) it signals
        // `exit_tx`, and the watcher below closes the pane through the host so
        // the layout updates instead of leaving a dead shell behind. Closing
        // an already-closed pane is a host no-op. Launch-mode panes (a direct
        // command, no shell) are excluded: their process ending is not an
        // "exit" — Ctrl+C on a dev server or a finished `ls` must not tear
        // the pane down.
        let (exit_tx, mut exit_rx) = mpsc::unbounded_channel::<i32>();
        pty::spawn_reader(
            pane_id,
            reader,
            session.output_tx.clone(),
            session.reader_running.clone(),
            session.scrollback.clone(),
            session.replay.clone(),
            session.cwd.clone(),
            _cwd_tx,
            _status_tx,
            session.agent.clone(),
            self.agents.clone(),
            command.is_none(), // close on exit only for interactive shells
            exit_tx,
        );
        // Use a fresh context (its own socket connection) for the close
        // request. The shared context must NOT be used here: while
        // `close_pane` awaits the host's response, the host calls `on_destroy`
        // back into this addon (session teardown, which itself performs host
        // RPCs over the shared connection) — awaiting a response on the same
        // serialized connection would deadlock.
        let exit_ctx = zem_addon_sdk::AddonContext::from_env();
        tokio::spawn(async move {
            while let Some(pid) = exit_rx.recv().await {
                if let Err(e) = exit_ctx.close_pane(pid).await {
                    tracing::warn!("failed to close pane {} after process exit: {}", pid, e);
                }
            }
        });

        // Spawn periodic scrollback saver
        let save_interval = self.get_autosave_interval().await;
        self.spawn_scrollback_saver(pane_id, save_interval);

        // Store session
        self.sessions.lock().await.insert(pane_id, session);
        tracing::info!("created PTY session for pane {}", pane_id);
        // Inspect the new pane right away (launch-mode agents paint their
        // first frame immediately; a shell pane should register its process).
        self.watch_kick.notify_one();

        // A pane launched directly with an agent command arms detection up
        // front — there is no shell integration involved, so the process tree
        // (and this arm) is the signal. Shell panes arm via the OSC 1337
        // `CmdStart` when the user runs an agent.
        if let Some(kind) = launch_agent_kind {
            self.arm_agent(pane_id, kind).await;
        }

        // Seed the pane's dynamic name: launch panes run their command
        // directly (no shell integration, so no `CmdStart` will fire) and show
        // the launched program; shell panes show the current directory until
        // their first command. Kept updated by `update_temp_name`.
        self.update_temp_name(pane_id, command.unwrap_or("")).await;

        // Type the last command as PTY input so it actually runs after reconnect
        if let Some(last_cmd) = extra.get("last_command").and_then(|v| v.as_str()) {
            if !last_cmd.is_empty() {
                if let Some(session) = self.sessions.lock().await.get_mut(&pane_id) {
                    let input = format!("{}\n", last_cmd);
                    session.write_input(input.as_bytes())?;
                    tracing::info!("typed last command for pane {}: {}", pane_id, last_cmd);
                }
            }
        }

        Ok(())
    }

    /// Reuse an existing session if present, otherwise create one. Serialized
    /// so concurrent attaches from multiple clients can't double-create.
    pub async fn create_or_attach(
        &self,
        pane_id: i32,
        cwd: &str,
        extra: &serde_json::Value,
    ) -> Result<(), String> {
        let _guard = self.create_lock.lock().await;
        {
            let mut sessions = self.sessions.lock().await;
            if let Some(session) = sessions.get_mut(&pane_id) {
                tracing::info!(
                    "pane {} - reusing existing session (concurrent attach)",
                    pane_id
                );
                session
                    .reader_running
                    .store(true, std::sync::atomic::Ordering::Relaxed);
                return Ok(());
            }
        }
        self.create(pane_id, cwd, extra).await
    }

    pub async fn destroy(&self, pane_id: i32, reason: &str) {
        tracing::info!("on_destroy pane {} ({})", pane_id, reason);
        let had_agent = {
            let mut sessions = self.sessions.lock().await;
            match sessions.remove(&pane_id) {
                Some(mut session) => {
                    let scrollback_data = session.scrollback.lock().await.get_all();
                    let size = session.replay.lock().await.size();
                    self.save_scrollback_data(pane_id, scrollback_data, size).await;
                    session.stop();
                    drop(session.writer);
                    drop(session.child);
                    session
                        .agent
                        .try_lock()
                        .ok()
                        .map(|d| d.current.is_some())
                        .unwrap_or(false)
                }
                None => false,
            }
        };
        // Invalidate queued watch writes before clearing host metadata. This
        // ordering prevents a stale tick from being queued between the clear
        // and the generation bump and resurrecting the disconnected agent.
        self.bump_agent_generation(pane_id).await;
        self.agent_arms.lock().await.remove(&pane_id);
        // A killed/disconnected session no longer gets watch ticks — clear any
        // stale `extra.agent` so the pane leaves the Agents collection instead
        // of being pinned to a dead agent forever.
        if had_agent {
            self.clear_agent(pane_id, None).await;
        }
    }

    pub async fn subscribe(&self, pane_id: i32) -> Result<mpsc::Receiver<OutputEvent>, String> {
        // Grab the shared handles under the map lock, but never hold the lock
        // (or a session borrow) across an await: subscribe_output requires a
        // Send future, and the map guard is not.
        let session_info = {
            let sessions = self.sessions.lock().await;
            sessions
                .get(&pane_id)
                .map(|session| (Arc::clone(&session.replay), session.output_tx.clone()))
        };
        let (replay_screen, output_tx) = session_info
            .ok_or_else(|| format!("unknown pane {}", pane_id))?;

        // Replay from the rendered screen model (scrollback rows + live
        // screen + cursor), not raw PTY bytes. The raw stream contains
        // every TUI repaint ("cursor up N lines, redraw") — replayed into
        // a fresh client at an arbitrary size, those stack frozen frames
        // (the wrecked-pane-after-session-switch symptom). The model
        // collapses repaints to their final screen; its serialization has
        // no queries, so a fresh client never answers them into the PTY.
        // Replays are capped: a huge scrollback must not stall attach.
        let replay = replay_screen.lock().await.serialize_capped(MAX_REPLAY_BYTES);
        let mut rx = output_tx.subscribe();
        // A full-screen TUI only redraws on SIGWINCH, and the kernel does
        // not send one for a same-size winsize write — so a reattach that
        // matches the current PTY size would show a blank pane until the
        // user resized. If the foreground program is on the alt screen,
        // nudge it: shrink one row, wait so the TUI's event loop actually
        // observes the shrunk winsize, then restore (back-to-back the two
        // SIGWINCHes coalesce and the TUI never repaints). Plain shells
        // keep their history untouched.
        if replay_screen.lock().await.on_alt_screen() {
            tracing::info!(pane_id, snapshot_bytes = replay.len(), "reattach: alt-screen TUI detected, firing SIGWINCH repane nudge");
            {
                let sessions = self.sessions.lock().await;
                if let Some(session) = sessions.get(&pane_id) {
                    session.shrink_for_repane();
                }
            }
            // Not held across the sleep: the guard borrows a non-Sync
            // MasterPty, which would make this future !Send.
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;
            let sessions = self.sessions.lock().await;
            if let Some(session) = sessions.get(&pane_id) {
                session.restore_after_repane();
            }
            // Diagnostic: did the TUI actually repaint after the nudge? Counts
            // the bytes it broadcast within 500 ms — 0 means the TUI never
            // redrew (nudge ineffective); >0 with a blank pane means the
            // client received the bytes but did not render them.
            let mut repaint_rx = output_tx.subscribe();
            tokio::spawn(async move {
                let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(500);
                let mut repaint_bytes = 0usize;
                while tokio::time::Instant::now() < deadline {
                    match tokio::time::timeout_at(deadline, repaint_rx.recv()).await {
                        Ok(Ok(event)) => repaint_bytes += event.data.len(),
                        _ => break,
                    }
                }
                tracing::info!(repaint_bytes, "reattach: post-nudge repaint window closed");
            });
        } else {
            tracing::info!(pane_id, "reattach: no alt-screen TUI (on_alt=false), no nudge");
        }

            let (output_tx, output_rx) = mpsc::channel(256);
            if !replay.is_empty() {
                let _ = output_tx
                    .send(OutputEvent {
                        data: replay,
                        exited: false,
                    })
                    .await;
            }
            tokio::spawn(async move {
                while let Ok(event) = rx.recv().await {
                    if output_tx.send(event).await.is_err() {
                        break;
                    }
                }
            });
            Ok(output_rx)
    }

    pub async fn write_input(&self, pane_id: i32, data: &[u8]) -> Result<(), String> {
        // A mouse-wheel report is the user scrolling a TUI's viewport. The
        // repaint it triggers redraws transcript history (old error rows
        // included), so tell the detector before those bytes bounce back.
        if is_viewport_navigation(data) {
            let detector = {
                let sessions = self.sessions.lock().await;
                sessions
                    .get(&pane_id)
                    .map(|session| Arc::clone(&session.agent))
            };
            if let Some(detector) = detector {
                detector.lock().await.note_navigation();
            }
        }
        let mut sessions = self.sessions.lock().await;
        let session = sessions
            .get_mut(&pane_id)
            .ok_or_else(|| format!("no session found for pane {} to write input", pane_id))?;
        session.write_input(data)
    }

    pub async fn resize(&self, pane_id: i32, cols: u16, rows: u16, width_px: u16, height_px: u16) {
        let mut sessions = self.sessions.lock().await;
        if let Some(session) = sessions.get_mut(&pane_id) {
            // Degenerate sizes (a client that has not laid out yet) are
            // dropped: applying them makes a TUI repaint at a sliver width on
            // every attach, and those frames stay in scrollback forever.
            if !session.accepts_resize(cols, rows) {
                return;
            }
            // Resize the screen model *before* the PTY. The shell repaints its
            // prompt as soon as the PTY changes size (SIGWINCH), and those
            // bytes are parsed at whatever width the model holds. Applying the
            // size to the PTY first leaves a window where a repaint drawn at
            // the new width is parsed at the old one — the prompt row then
            // wraps inside the model, and every later replay reproduces the
            // wrapped prompt: a phantom gap above the reattached prompt.
            session.replay.lock().await.resize(cols, rows);
            if !session.resize(cols, rows, width_px, height_px) {
                return;
            }
            tracing::info!(
                "pane {} resized to {}x{} ({}x{}px)",
                pane_id,
                cols,
                rows,
                width_px,
                height_px
            );
        } else {
            tracing::warn!("no session found for pane {} to resize", pane_id);
        }
    }

    async fn watch_cwd(mgr: SessionManager, pane_id: i32, mut rx: mpsc::Receiver<String>) {
        while let Some(new_cwd) = rx.recv().await {
            if let Err(e) = mgr.ctx.set_cwd(pane_id, &new_cwd).await {
                tracing::warn!("Failed to save CWD for pane {}: {}", pane_id, e);
            }
            // The pane's dynamic name is the current directory's basename at
            // the prompt — a running command takes it over on `CmdStart`.
            // OSC 7 is emitted when the shell draws its prompt (i.e. while
            // idle), so this can't race a running command's name in practice.
            mgr.update_temp_name(pane_id, "").await;
        }
    }

    async fn save_scrollback_data(&self, pane_id: i32, data: Vec<u8>, size: (u16, u16)) {
        if data.is_empty() {
            return;
        }
        if let Err(e) = self.ctx.set_pane_data(pane_id, "scrollback", &data).await {
            tracing::warn!("Failed to save scrollback for pane {}: {}", pane_id, e);
        }
        // The bytes are only reconstructible at the width they were written
        // at; a degenerate size is not worth persisting (the previous, usable
        // one is the better guess).
        if size.0 >= 2 && size.1 >= 2 {
            let encoded = format!("{}x{}", size.0, size.1);
            if let Err(e) = self
                .ctx
                .set_pane_data(pane_id, SCROLLBACK_SIZE_KEY, encoded.as_bytes())
                .await
            {
                tracing::warn!(
                    "Failed to save scrollback size for pane {}: {}",
                    pane_id,
                    e
                );
            }
        }
    }

    async fn load_scrollback_from_db(&self, pane_id: i32) -> Vec<u8> {
        self.ctx
            .get_data(pane_id, "scrollback")
            .await
            .unwrap_or_default()
    }

    /// Pane size the persisted scrollback was captured at, when known.
    async fn load_scrollback_size(&self, pane_id: i32) -> Option<(u16, u16)> {
        let raw = self.ctx.get_data(pane_id, SCROLLBACK_SIZE_KEY).await.ok()?;
        parse_size(&String::from_utf8(raw).ok()?)
    }

    fn spawn_scrollback_saver(&self, pane_id: i32, interval: std::time::Duration) {
        let ctx = self.ctx.clone();
        let sessions = self.sessions.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(interval).await;
                // Clone the buffer handle and release the session map before
                // any await: the host RPC can take a while and must not block
                // the manager (create/close/resize need the same map).
                let (scrollback, replay, running) = {
                    let sessions = sessions.lock().await;
                    match sessions.get(&pane_id) {
                        Some(session) => (
                            Arc::clone(&session.scrollback),
                            Arc::clone(&session.replay),
                            session
                                .reader_running
                                .load(std::sync::atomic::Ordering::Relaxed),
                        ),
                        None => break,
                    }
                };
                if !running {
                    break;
                }
                // Only copy and persist when the reader actually wrote since
                // the last successful save. An idle terminal otherwise paid a
                // full-buffer copy plus a host round-trip every interval.
                let (version, data) = {
                    let scrollback = scrollback.lock().await;
                    if !scrollback.is_dirty() {
                        continue;
                    }
                    (scrollback.version(), scrollback.get_all())
                };
                if data.is_empty() {
                    continue;
                }
                let size = replay.lock().await.size();
                let saved = match ctx.set_pane_data(pane_id, "scrollback", &data).await {
                    Ok(()) => {
                        scrollback.lock().await.mark_saved(version);
                        true
                    }
                    Err(e) => {
                        tracing::warn!("Scrollback autosave failed for pane {}: {}", pane_id, e);
                        false
                    }
                };
                if saved && size.0 >= 2 && size.1 >= 2 {
                    // Written next to the bytes so a restore parses them at the
                    // width they were produced at (see `create`).
                    let encoded = format!("{}x{}", size.0, size.1);
                    if let Err(e) = ctx
                        .set_pane_data(pane_id, SCROLLBACK_SIZE_KEY, encoded.as_bytes())
                        .await
                    {
                        tracing::warn!(
                            "Scrollback size autosave failed for pane {}: {}",
                            pane_id,
                            e
                        );
                    }
                }
            }
        });
    }

    /// Save scrollback for all active sessions (called on server_stopped)
    pub async fn save_all_scrollback(&self) {
        let pane_ids: Vec<i32> = self.sessions.lock().await.keys().copied().collect();
        for pane_id in pane_ids {
            let (data, size) = {
                let sessions = self.sessions.lock().await;
                let Some(session) = sessions.get(&pane_id) else {
                    continue;
                };
                // Clone the handles and release the session map before any
                // await: a `&PtySession` is not `Send`.
                (Arc::clone(&session.scrollback), Arc::clone(&session.replay))
            };
            let (data, size) = {
                let data = data.lock().await.get_all();
                let size = size.lock().await.size();
                (data, size)
            };
            self.save_scrollback_data(pane_id, data, size).await;
        }
    }

    /// Merge launch params (if any) into the status extra before persisting, so
    /// the pane's configured launch command survives status updates. Also
    /// preserves the live `agent` object — otherwise the OSC status watcher
    /// would clobber `extra.agent` on every CmdStart/CmdEnd and briefly eject
    /// agent panes from the Agents collection.
    async fn set_status_extra_preserving_launch(
        ctx: &AddonContext,
        pane_id: i32,
        base: &serde_json::Value,
    ) {
        let mut merged = base.clone();
        if let Ok(current) = ctx.get_extra_json(pane_id).await {
            if let Some(obj) = merged.as_object_mut() {
                if let Some(launch) = current.get("launch") {
                    obj.insert("launch".to_string(), launch.clone());
                }
                if let Some(agent) = current.get("agent") {
                    obj.insert("agent".to_string(), agent.clone());
                }
            }
        }
        let _ = ctx.set_extra(pane_id, &merged).await;
    }

    async fn watch_status(
        mgr: &SessionManager,
        ctx: AddonContext,
        pane_id: i32,
        mut rx: mpsc::UnboundedReceiver<Osc1337Event>,
    ) {
        let mut last_cmd = String::new();
        // Commands shorter than this won't trigger the "running" status (e.g. `ls`, `pwd`).
        let debounce = std::time::Duration::from_millis(100);
        // Unix ms when the current command started — gates completion
        // notifications: only commands that run at least the configured
        // threshold (`notify_duration_seconds`) ever notify.
        let mut cmd_started_ms: Option<u64> = None;

        while let Some(event) = rx.recv().await {
            match event {
                Osc1337Event::CmdText(text) => {
                    last_cmd = text;
                }
                Osc1337Event::CmdStart => {
                    // Record when the command started so `finalize_status` can
                    // decide whether it ran long enough to notify.
                    cmd_started_ms = Some(now_ms());
                    // If the command is a supported agent, arm detection for
                    // the pane — detection is tied to the agent command's
                    // lifecycle, and the agent watch loop owns the pane
                    // status from here (idle at the prompt, running/error
                    // while working). The generic "running" is skipped so
                    // opening an agent never flashes running.
                    let is_agent_cmd = mgr.maybe_arm_agent(pane_id, &last_cmd).await;

                    // Debounce: wait before marking as "running".
                    // If CmdEnd arrives before the timer fires (e.g. a quick `ls`),
                    // skip the "running" intermediate state entirely.
                    let timer = tokio::time::sleep(debounce);
                    tokio::pin!(timer);

                    loop {
                        tokio::select! {
                            _ = &mut timer => {
                                // Debounce window expired — mark as running.
                                // Agent commands are skipped (the agent loop
                                // owns their status); agent panes detected from
                                // a previous cycle are also skipped so
                                // per-tool-command OSC events don't flicker the
                                // status between real ticks.
                                if !is_agent_cmd && !mgr.is_agent_pane(pane_id).await {
                                    let _ = ctx.set_status(pane_id, "running").await;
                                }
                                Self::set_status_extra_preserving_launch(
                                    &ctx,
                                    pane_id,
                                    &serde_json::json!({"last_command": last_cmd, "running": true}),
                                ).await;
                                // The pane's dynamic name follows the running
                                // program (agent panes are skipped — the agent
                                // loop owns their name).
                                mgr.update_temp_name(pane_id, &last_cmd).await;
                                break;
                            }
                            event = rx.recv() => {
                                match event {
                                    Some(Osc1337Event::CmdEnd(exit_code)) => {
                                        // Command finished within the debounce window
                                        let was_agent = mgr.disarm_agent(pane_id, &last_cmd, exit_code).await;
                                        Self::finalize_status(mgr, &ctx, pane_id, &last_cmd, exit_code, was_agent, cmd_started_ms).await;
                                        cmd_started_ms = None;
                                        break; // Return to the main event loop for future commands
                                    }
                                    Some(Osc1337Event::CmdText(text)) => {
                                        last_cmd = text;
                                        // Continue the debounce wait
                                    }
                                    Some(Osc1337Event::CmdStart) => {
                                        // A new command started — restart the debounce window
                                        cmd_started_ms = Some(now_ms());
                                        timer.as_mut().reset(tokio::time::Instant::now() + debounce);
                                    }
                                    None => return,
                                }
                            }
                        }
                    }
                }
                Osc1337Event::CmdEnd(exit_code) => {
                    let was_agent = mgr.disarm_agent(pane_id, &last_cmd, exit_code).await;
                    Self::finalize_status(
                        mgr,
                        &ctx,
                        pane_id,
                        &last_cmd,
                        exit_code,
                        was_agent,
                        cmd_started_ms,
                    )
                    .await;
                    cmd_started_ms = None;
                }
            }
        }
    }

    /// Handle a CmdEnd event: set final status (idle/cancelled/error) and optionally notify.
    /// `was_agent` is set when the pane had an armed agent command (disarmed by
    /// the caller) — the agent watch loop owns its status and error reporting.
    /// `cmd_started_ms` is when the command began (from the CmdStart event) —
    /// completion notifications only fire for commands that ran at least the
    /// configured threshold.
    async fn finalize_status(
        mgr: &SessionManager,
        ctx: &AddonContext,
        pane_id: i32,
        last_cmd: &str,
        exit_code: i32,
        was_agent: bool,
        cmd_started_ms: Option<u64>,
    ) {
        let is_cancel = Self::is_cancellation(exit_code);
        // For agent panes the agent watch loop owns the pane status — each tool
        // command the agent runs would otherwise flip the status to idle/error
        // between ticks and hide the agent's real state (idle while waiting).
        // `extra` (last_command / running / exit_code) is still recorded.
        let is_agent = mgr.is_agent_pane(pane_id).await;
        let is_agent_pane = is_agent || was_agent;
        // A *held* agent error (the agent already exited with a failure and the
        // watch loop is showing the error for the failure window) must not pin
        // the pane: the next normal command means the user is back at shell
        // work, so release the stale error and fall through to the command's
        // own idle/error status.
        let held_agent_error = !was_agent && is_agent && !mgr.is_agent_armed(pane_id).await;
        if held_agent_error {
            mgr.release_held_agent_error(pane_id).await;
        }
        if !is_agent_pane || held_agent_error {
            let status = if exit_code == 0 || is_cancel {
                "idle"
            } else {
                "error"
            };
            let _ = ctx.set_status(pane_id, status).await;
        }
        let extra = serde_json::json!({
            "last_command": last_cmd,
            "running": false,
            "exit_code": exit_code
        });
        Self::set_status_extra_preserving_launch(ctx, pane_id, &extra).await;
        // Completion notifications — only for commands that ran at least the
        // configured threshold (`notify_duration_seconds`, default 30s).
        // Shorter commands never notify, failed or successful. Agent panes
        // are handled by the agent watch loop (which owns their status and
        // error toasts), so skip them to avoid duplicates.
        let threshold_ms = mgr.get_notify_threshold().await.as_millis() as u64;
        let ran_long =
            cmd_started_ms.is_some_and(|started| now_ms().saturating_sub(started) >= threshold_ms);
        if ran_long && !is_agent_pane {
            let secs = cmd_started_ms
                .map(|started| now_ms().saturating_sub(started) / 1000)
                .unwrap_or(0);
            // Actual failures (not user-cancelled Ctrl+C) always notify.
            if exit_code != 0 && !is_cancel {
                let _ = ctx
                    .notify(
                        pane_id,
                        "Command Failed",
                        &format!(
                            "`{}` exited with code {} after {}s",
                            last_cmd, exit_code, secs
                        ),
                        "error",
                        false,
                        None,
                    )
                    .await;
            } else if exit_code == 0 && mgr.get_notify_success().await {
                let _ = ctx
                    .notify(
                        pane_id,
                        "Command Finished",
                        &format!("`{}` finished in {}s", last_cmd, secs),
                        "success",
                        false,
                        None,
                    )
                    .await;
            }
        }
        // The command finished — the pane is back at the prompt, so its
        // dynamic name falls back to the current directory.
        mgr.update_temp_name(pane_id, "").await;
    }

    // -----------------------------------------------------------------------
    // Agent detection
    // -----------------------------------------------------------------------

    /// Whether the pane currently has a detected agent (used to suppress the
    /// generic command-failure notification so the agent loop reports errors).
    /// Armed panes count even before the first detection tick persists them.
    pub async fn is_agent_pane(&self, pane_id: i32) -> bool {
        if self.agent_arms.lock().await.contains_key(&pane_id) {
            return true;
        }
        let sessions = self.sessions.lock().await;
        sessions
            .get(&pane_id)
            .and_then(|session| session.agent.try_lock().ok())
            .map(|detector| detector.current.is_some())
            .unwrap_or(false)
    }

    /// Whether the pane currently has an *active* agent command (armed, not yet
    /// ended). Distinct from [`is_agent_pane`], which also counts a held error
    /// snapshot left after an agent already exited with a failure.
    async fn is_agent_armed(&self, pane_id: i32) -> bool {
        self.agent_arms.lock().await.contains_key(&pane_id)
    }

    /// If `command` is a supported agent, arm detection for the pane — the
    /// agent command's lifecycle starts now. Returns whether it matched.
    async fn bump_agent_generation(&self, pane_id: i32) -> u64 {
        let write_lock = self.agent_write_lock(pane_id).await;
        let _write_guard = write_lock.lock().await;
        let mut generations = self.agent_generations.lock().await;
        let generation = generations.entry(pane_id).or_insert(0);
        *generation = generation.saturating_add(1);
        *generation
    }

    async fn is_current_agent_generation(&self, pane_id: i32, generation: u64) -> bool {
        self.agent_generations
            .lock()
            .await
            .get(&pane_id)
            .copied()
            .unwrap_or(0)
            == generation
    }

    async fn maybe_arm_agent(&self, pane_id: i32, command: &str) -> bool {
        let kind = {
            let registry = self.agents.read().await;
            registry.identify_command(command).map(|(kind, _)| kind)
        };
        match kind {
            Some(kind) => {
                self.arm_agent(pane_id, kind).await;
                true
            }
            None => false,
        }
    }

    /// Arm agent detection for a pane with the given agent kind. The detector
    /// is reset for a clean slate (the previous command's output must not leak
    /// into the new agent's status) unless the pane is already armed with the
    /// same agent (a re-entrant `CmdStart` must not wipe a live session).
    async fn arm_agent(&self, pane_id: i32, kind: AgentKind) {
        let is_new = {
            let mut arms = self.agent_arms.lock().await;
            match arms.get(&pane_id) {
                Some((existing, _)) if *existing == kind => false,
                _ => {
                    arms.insert(pane_id, (kind, now_ms()));
                    true
                }
            }
        };
        if is_new {
            // Skip the idle wait: the agent process is booting right now.
            self.watch_kick.notify_one();
            let generation = self.bump_agent_generation(pane_id).await;
            if let Some(session) = self.sessions.lock().await.get(&pane_id) {
                session.agent.lock().await.confirm_arm(kind, now_ms());
            }
            tracing::debug!(pane_id, generation, agent = ?kind, "agent lifecycle armed");
        }
    }

    /// End an agent command's lifecycle (`CmdEnd`). Only the agent command's
    /// own end terminates detection — a tool command the agent ran through the
    /// interactive shell (a terminal/PTY tool) fires its own `CmdStart`/
    /// `CmdEnd` and must not kill the session, so `last_cmd` is re-checked
    /// against the agent registry first. A normal close (exit 0 or Ctrl+C)
    /// terminates immediately — `extra.agent` is removed so the pane leaves
    /// the Agents collection. A non-zero exit keeps the current agent state so
    /// the watch loop holds a visible error until the failure window expires
    /// (or the next normal command releases it — see `finalize_status`).
    /// Returns whether the pane's agent command ended, so callers can suppress
    /// the generic command-status handling.
    async fn disarm_agent(&self, pane_id: i32, last_cmd: &str, exit_code: i32) -> bool {
        let is_agent_cmd = {
            let registry = self.agents.read().await;
            registry.identify_command(last_cmd).is_some()
        };
        if !is_agent_cmd {
            return false;
        }
        let was_armed = { self.agent_arms.lock().await.remove(&pane_id).is_some() };
        if !was_armed {
            return false;
        }
        self.bump_agent_generation(pane_id).await;
        if let Some(session) = self.sessions.lock().await.get(&pane_id) {
            session.agent.lock().await.clear_arm();
        }
        let clean = exit_code == 0 || Self::is_cancellation(exit_code);
        if clean {
            // Clear the host first; only record the in-memory clear once the
            // write succeeds — marking None before would make `changed()`
            // false and a transiently-failed clear would never be retried,
            // leaving a stale `extra.agent` that pins the pane to the Agents
            // collection forever.
            if self.clear_agent(pane_id, None).await {
                if let Some(session) = self.sessions.lock().await.get(&pane_id) {
                    let mut detector = session.agent.lock().await;
                    detector.mark_persisted(None);
                    detector.clear_arm();
                }
                // The agent loop owned the status while the agent ran —
                // restore the shell's idle state on close.
                let _ = self.ctx.set_status(pane_id, "idle").await;
            }
        }
        true
    }

    /// The agent kind a pane's `launch.command` runs, if any (launch-mode
    /// panes bypass the shell, so there is no `CmdStart` to arm from).
    async fn launch_agent_kind(&self, extra: &serde_json::Value) -> Option<AgentKind> {
        let command = extra
            .get("launch")
            .and_then(|launch| launch.get("command"))
            .and_then(|c| c.as_str())
            .unwrap_or("");
        if command.is_empty() {
            return None;
        }
        let registry = self.agents.read().await;
        registry.identify_command(command).map(|(kind, _)| kind)
    }

    fn spawn_agent_watch(&self) {
        let this = self.clone();
        tokio::spawn(async move {
            loop {
                // Tick first: startup should inspect panes immediately instead
                // of waiting out the idle cadence.
                this.agent_watch_tick().await;
                let delay = this.agent_watch_cadence().await;
                tokio::select! {
                    _ = tokio::time::sleep(delay) => {}
                    _ = this.watch_kick.notified() => {}
                }
            }
        });
    }

    /// Delay before the next detection pass. Fast while a pane is armed (the
    /// agent process may still be booting) or any agent is currently detected
    /// (its working/idle signal can flip within a second — see
    /// `AGENT_WATCH_INTERVAL_FAST`); idle otherwise, so plain shells do not pay
    /// a `ps` snapshot five times a second.
    async fn agent_watch_cadence(&self) -> std::time::Duration {
        if !self.agent_arms.lock().await.is_empty() {
            return AGENT_WATCH_INTERVAL_FAST;
        }
        let detectors: Vec<Arc<Mutex<crate::terminal::agent::AgentDetector>>> = {
            let sessions = self.sessions.lock().await;
            sessions
                .values()
                .map(|session| Arc::clone(&session.agent))
                .collect()
        };
        for detector in detectors {
            if detector.lock().await.current.is_some() {
                return AGENT_WATCH_INTERVAL_FAST;
            }
        }
        AGENT_WATCH_INTERVAL_IDLE
    }

    /// One detection pass over every pane.
    ///
    /// Identification is process-tree based, like herdr's foreground-process
    /// detection: a pane is inspected on every tick whether or not the shell
    /// integration announced the command. Gating the tick on an armed command
    /// made detection depend entirely on the shell integration — panes whose
    /// shell never emits OSC 1337 markers (fresh install, ssh, tmux, launch
    /// mode) showed no agent at all. Arming is now only a hint: it supplies
    /// the booting grace window and skips waiting for a process match.
    async fn agent_watch_tick(&self) {
        let sessions: Vec<(
            i32,
            Option<u32>,
            Arc<Mutex<crate::terminal::agent::AgentDetector>>,
        )> = {
            let sessions = self.sessions.lock().await;
            sessions
                .iter()
                .map(|(id, session)| {
                    (
                        *id,
                        session.child.process_id(),
                        Arc::clone(&session.agent),
                    )
                })
                .collect()
        };
        if sessions.is_empty() {
            return;
        }
        let armed: HashMap<i32, (AgentKind, u64)> = self.agent_arms.lock().await.clone();
        let generations = self.agent_generations.lock().await.clone();
        let active: Vec<(
            i32,
            Option<u32>,
            Arc<Mutex<crate::terminal::agent::AgentDetector>>,
            u64,
        )> = sessions
            .into_iter()
            .map(|(pane_id, pid, detector)| {
                (
                    pane_id,
                    pid,
                    detector,
                    generations.get(&pane_id).copied().unwrap_or(0),
                )
            })
            .collect();
        // `ps` is a synchronous subprocess. Running it on Tokio's executor
        // was the main source of visible lag during agent startup and under
        // multiple panes. Keep the async watch loop responsive by isolating
        // process discovery on the blocking pool.
        let Some(ps) = tokio::task::spawn_blocking(crate::terminal::agent::process::PsSnapshot::capture)
            .await
            .ok()
            .flatten()
        else {
            return;
        };
        let now = now_ms();

        for (pane_id, root_pid, detector, generation) in active {
            let armed_kind = armed.get(&pane_id).map(|(kind, _)| *kind);
            let armed_since = armed.get(&pane_id).map(|(_, at)| *at).unwrap_or(0);
            // Read the registry per-pane and clone the matched mechanism so the
            // guard drops before any await (a settings write must never be
            // starved by a long tick).
            let found = {
                let registry = self.agents.read().await;
                registry.identify(&ps, root_pid).and_then(|(kind, name)| {
                    registry
                        .mechanism(kind)
                        .map(|mech| (Arc::clone(mech), name))
                })
            };
            // Prefer the armed command's agent; the process tree confirms it
            // (and supplies the process name). An armed pane whose process is
            // gone or a different agent reads as closed.
            let mech = match armed_kind {
                Some(kind) => match &found {
                    Some((mech, name)) if mech.kind() == kind => {
                        Some((Arc::clone(mech), name.clone()))
                    }
                    _ => None,
                },
                None => found.clone(),
            };

            // Once the armed agent's process is gone — or resolves to a
            // different agent / was disabled in settings (`mech` None) — past
            // the confirm window, the command lifecycle is over even if
            // `CmdEnd` was missed (launch mode has no shell integration; a
            // killed agent may not emit one).
            let lifecycle_over = armed_kind.is_some()
                && mech.is_none()
                && now.saturating_sub(armed_since) >= ARM_CONFIRM_MS;
            if lifecycle_over {
                self.agent_arms.lock().await.remove(&pane_id);
                let generation = self.bump_agent_generation(pane_id).await;
                detector.lock().await.clear_arm();
                tracing::debug!(
                    pane_id,
                    generation,
                    ?armed_kind,
                    "agent arm dropped — no matching process within the confirm window"
                );
            }

            let mut det = detector.lock().await;
            let next = det.detect(
                mech.as_ref()
                    .map(|(mech, name)| (mech.as_ref(), name.clone())),
                now,
            );
            if !det.changed(&next) {
                continue;
            }
            let status_transition = next.as_ref().is_some_and(|snapshot| {
                det.current.as_ref().map(|current| current.status.as_str())
                    != Some(snapshot.status.as_str())
            });
            drop(det);

            // The snapshot is only recorded as persisted *after* the host
            // write succeeds. Marking it before — while swallowing write
            // errors — could silently drop a pane from detection forever: the
            // in-memory state would say "detected", `changed()` would stay
            // false, and the failed `extra.agent` write would never retry. On
            // a transient failure the next tick re-sees the change and retries.
            match next {
                Some(snapshot) => {
                    if !self.is_current_agent_generation(pane_id, generation).await {
                        continue;
                    }
                    if self.persist_agent(pane_id, &snapshot, generation).await {
                        if status_transition {
                            self.notify_agent_status(pane_id, &snapshot).await;
                        }
                        let write_lock = self.agent_write_lock(pane_id).await;
                        let _write_guard = write_lock.lock().await;
                        if self.is_current_agent_generation(pane_id, generation).await {
                            detector.lock().await.mark_persisted(Some(snapshot));
                        }
                    }
                }
                None => {
                    if self.clear_agent(pane_id, Some(generation)).await {
                        let mut detector = detector.lock().await;
                        detector.mark_persisted(None);
                        detector.clear_arm();
                    }
                }
            }
        }
    }

    async fn agent_write_lock(&self, pane_id: i32) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.agent_write_locks.lock().await;
        locks
            .entry(pane_id)
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    /// Persist `extra.agent` + pane status. The pane stays in the Agents
    /// collection for as long as `extra.agent` exists (host rule-driven).
    /// Returns whether the `extra.agent` write succeeded — the caller only
    /// records the snapshot as persisted when it did, so a transient failure
    /// is retried on the next watch tick instead of dropping the pane
    /// silently.
    async fn persist_agent(&self, pane_id: i32, snapshot: &AgentSnapshot, generation: u64) -> bool {
        let write_lock = self.agent_write_lock(pane_id).await;
        let _write_guard = write_lock.lock().await;
        // Re-check while holding the same lock used by clear_agent. If the
        // lifecycle ended while this write was queued, never resurrect the
        // stale snapshot.
        if !self.is_current_agent_generation(pane_id, generation).await {
            return false;
        }
        let mut extra = self
            .ctx
            .get_extra_json(pane_id)
            .await
            .unwrap_or_else(|_| serde_json::json!({}));
        if !extra.is_object() {
            extra = serde_json::json!({});
        }
        if let Some(obj) = extra.as_object_mut() {
            obj.insert(
                "agent".to_string(),
                serde_json::to_value(snapshot).unwrap_or(serde_json::Value::Null),
            );
        }
        if self.ctx.set_extra(pane_id, &extra).await.is_err() {
            tracing::warn!(pane_id, agent = %snapshot.kind, "failed to persist extra.agent");
            return false;
        }
        // Drive the pane's dynamic name/icon from the agent identity: while an
        // agent runs, the pane shows the agent's display name (e.g. "Pi") and
        // an `agent:<id>` icon (rendered as a per-agent glyph client-side).
        // The user's manually-set name/icon still win — the host resolves
        // manual → temp → default. Cleared again in `clear_agent` when the
        // agent closes, restoring the plain terminal identity.
        let _ = self.ctx.set_temp_name(pane_id, &snapshot.display).await;
        let _ = self
            .ctx
            .set_temp_icon(pane_id, &format!("agent:{}", snapshot.kind))
            .await;
        // The pane's own status field is the single source of truth for agent
        // state — the agent snapshot keeps its status in memory only and is
        // never persisted into `extra.agent` (see `AgentSnapshot::status`).
        // An agent waiting at its prompt is `idle`, one waiting on a question
        // (permission dialog, y/n) is `blocked`, and only active work is
        // `working` (distinct from a generic command's `running`).
        let status = match snapshot.status.as_str() {
            "error" => "error",
            "working" => "working",
            "blocked" => "blocked",
            _ => "idle",
        };
        let _ = self.ctx.set_status(pane_id, status).await;
        tracing::debug!(
            pane_id,
            agent = %snapshot.kind,
            status = %snapshot.status,
            "agent state persisted"
        );
        true
    }

    /// Release a held agent error: the agent already exited with a failure and
    /// the watch loop is displaying the error during the failure window. Called
    /// when the user runs a normal command — the stale error must not pin the
    /// pane. Mirrors the watch loop's `None` clear path (generation bump, then
    /// clear `extra.agent` and reset the detector).
    async fn release_held_agent_error(&self, pane_id: i32) {
        let generation = self.bump_agent_generation(pane_id).await;
        if self.clear_agent(pane_id, Some(generation)).await {
            if let Some(session) = self.sessions.lock().await.get(&pane_id) {
                let mut detector = session.agent.lock().await;
                detector.mark_persisted(None);
                detector.clear_arm();
            }
        }
    }

    /// Remove `extra.agent` so the pane leaves the Agents collection.
    /// Returns whether the removal write succeeded (or there was nothing to
    /// remove) — on failure the caller keeps the in-memory snapshot so the
    /// next watch tick retries.
    async fn clear_agent(&self, pane_id: i32, expected_generation: Option<u64>) -> bool {
        let write_lock = self.agent_write_lock(pane_id).await;
        let _write_guard = write_lock.lock().await;
        if let Some(generation) = expected_generation {
            if !self.is_current_agent_generation(pane_id, generation).await {
                return false;
            }
        }
        let mut extra = self
            .ctx
            .get_extra_json(pane_id)
            .await
            .unwrap_or_else(|_| serde_json::json!({}));
        let had_agent = extra.get("agent").is_some();
        // Don't force status to idle when another command is already running
        // (the OSC watcher may have just set `running`).
        let is_running = extra
            .get("running")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if had_agent {
            if let Some(obj) = extra.as_object_mut() {
                obj.remove("agent");
            }
            if self.ctx.set_extra(pane_id, &extra).await.is_err() {
                tracing::warn!(pane_id, "failed to clear extra.agent");
                return false;
            }
            // Restore the pane's own identity — drop the agent-driven icon;
            // the temp name falls back to the current directory (or a running
            // command).
            let _ = self.ctx.set_temp_icon(pane_id, "").await;
            self.update_temp_name(pane_id, "").await;
            if !is_running {
                let _ = self.ctx.set_status(pane_id, "idle").await;
            }
        }
        tracing::debug!(pane_id, "agent state cleared");
        true
    }

    async fn notify_agent_status(&self, pane_id: i32, snapshot: &AgentSnapshot) {
        let (label, level) = match snapshot.status.as_str() {
            "working" => ("working", "info"),
            "idle" => ("waiting for input", "info"),
            "blocked" => ("needs your input", "warning"),
            "error" => ("stopped with an error", "error"),
            _ => return,
        };
        let body = snapshot.message.as_deref().unwrap_or(label);
        let _ = self
            .ctx
            .notify_if_unfocused(
                pane_id,
                &format!("{} {label}", snapshot.display),
                body,
                level,
                false,
                None,
            )
            .await;
    }

    /// Returns `true` when the exit code corresponds to a user-initiated cancellation.
    /// 130 = 128 + SIGINT, which is what Ctrl+C sends to the foreground process.
    fn is_cancellation(exit_code: i32) -> bool {
        exit_code == 130
    }

    /// Recompute and persist the pane's dynamic temp name: the running
    /// command's program while a command is running (`CmdStart`), otherwise
    /// the basename of the pane's current directory. Agent panes are excluded
    /// — the agent watch loop owns their name (`persist_agent` /
    /// `clear_agent`), so a generic command or cwd change never stomps the
    /// agent identity.
    async fn update_temp_name(&self, pane_id: i32, running_cmd: &str) {
        if self.is_agent_pane(pane_id).await {
            return;
        }
        let cwd = {
            let sessions = self.sessions.lock().await;
            sessions
                .get(&pane_id)
                .and_then(|s| s.cwd.try_lock().ok())
                .and_then(|c| c.clone())
        };
        let base = Self::dynamic_temp_name(running_cmd, cwd.as_deref());
        // With `temp_cwd` enabled, an idle pane inside a git working tree
        // shows the repository name instead of the immediate folder name.
        let name = if running_cmd.trim().is_empty() && self.use_git_repo_name().await {
            Self::git_repo_name(cwd.as_deref().unwrap_or("")).unwrap_or(base)
        } else {
            base
        };
        let _ = self.ctx.set_temp_name(pane_id, &name).await;
    }

    /// The repository root folder name when `dir` is inside a git working
    /// tree (`~/code/zem` → `zem`), else `None`. Walks up until a `.git`
    /// entry (directory or file — covers submodules and worktrees) is found.
    fn git_repo_name(dir: &str) -> Option<String> {
        if dir.is_empty() {
            return None;
        }
        let mut current = std::path::Path::new(dir);
        loop {
            if current.join(".git").exists() {
                return current
                    .file_name()
                    .map(|f| f.to_string_lossy().into_owned());
            }
            current = current.parent()?;
        }
    }

    /// The pane's dynamic temp name: the running command's program while one
    /// is running, else the current directory's basename.
    fn dynamic_temp_name(running_cmd: &str, cwd: Option<&str>) -> String {
        if let Some(program) = running_cmd.split_whitespace().next() {
            if !program.is_empty() {
                return program.to_string();
            }
        }
        cwd.and_then(|c| std::path::Path::new(c).file_name())
            .map(|f| f.to_string_lossy().into_owned())
            .unwrap_or_default()
    }
}

/// Parse a persisted `"{cols}x{rows}"` pane size. Degenerate sizes are
/// rejected: a model rebuilt at one would wrap every row into a sliver.
fn parse_size(text: &str) -> Option<(u16, u16)> {
    let (cols, rows) = text.trim().split_once('x')?;
    let cols: u16 = cols.trim().parse().ok()?;
    let rows: u16 = rows.trim().parse().ok()?;
    if cols >= 2 && rows >= 2 {
        Some((cols, rows))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persisted_scrollback_size_round_trips() {
        assert_eq!(parse_size("120x40"), Some((120, 40)));
        assert_eq!(parse_size(" 120x40 "), Some((120, 40)));
        assert_eq!(parse_size("1x40"), None);
        assert_eq!(parse_size("120x0"), None);
        assert_eq!(parse_size("120"), None);
        assert_eq!(parse_size(""), None);
        assert_eq!(parse_size("axb"), None);
    }

    #[test]
    fn dynamic_name_uses_running_program() {
        assert_eq!(
            SessionManager::dynamic_temp_name("vim foo.txt", Some("/tmp")),
            "vim"
        );
        assert_eq!(
            SessionManager::dynamic_temp_name("npm run dev", Some("/proj")),
            "npm"
        );
        assert_eq!(
            SessionManager::dynamic_temp_name("claude", Some("/proj")),
            "claude"
        );
        assert_eq!(
            SessionManager::dynamic_temp_name("sudo htop", Some("/")),
            "sudo"
        );
    }

    #[test]
    fn dynamic_name_falls_back_to_cwd_basename() {
        assert_eq!(
            SessionManager::dynamic_temp_name("", Some("/Users/me/code/zem")),
            "zem"
        );
        assert_eq!(
            SessionManager::dynamic_temp_name("   ", Some("/var/log")),
            "log"
        );
        assert_eq!(SessionManager::dynamic_temp_name("", Some("/")), "");
        assert_eq!(SessionManager::dynamic_temp_name("", None), "");
    }

    #[test]
    fn git_repo_name_finds_repo_root_upwards() {
        let dir = std::env::temp_dir().join(format!("zem-git-name-test-{}", std::process::id()));
        let nested = dir.join("src");
        std::fs::create_dir_all(&nested).expect("create temp dirs");
        std::fs::write(dir.join(".git"), "gitdir: fake").expect("create .git");

        assert_eq!(
            SessionManager::git_repo_name(nested.to_str().unwrap()),
            dir.file_name().map(|f| f.to_string_lossy().into_owned())
        );
        assert_eq!(
            SessionManager::git_repo_name(dir.to_str().unwrap()),
            dir.file_name().map(|f| f.to_string_lossy().into_owned())
        );
        // A sibling dir without `.git` up the tree → None.
        let plain = std::env::temp_dir().join(format!("zem-plain-dir-{}", std::process::id()));
        std::fs::create_dir_all(&plain).expect("create plain dir");
        assert_eq!(SessionManager::git_repo_name(plain.to_str().unwrap()), None);
        assert_eq!(SessionManager::git_repo_name(""), None);

        let _ = std::fs::remove_dir_all(&plain);

        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod repane_tests {
    use super::*;
    use crate::terminal::pty::PtyParts;

    #[test]
    fn repane_nudge_delivers_sigwinch_to_child() {
        // A shell that prints its winsize on SIGWINCH proves the nudge fires.
        let dir = std::env::temp_dir().join(format!("repane-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let marker = dir.join("winch.log");
        let _ = std::fs::remove_file(&marker);
        // `sleep` may not receive WINCH handling reliably in /bin/sh; use zsh,
        // whose trap fires inside the built-in sleep replacement, and log from
        // the trap with a redirect that persists across signals.
        let script = format!(
            "trap 'stty size >> \"{}\" 2>/dev/null' WINCH\nwhile :; do sleep 1; done\n",
            marker.display()
        );
        let args: Vec<String> = vec!["-c".into(), script.clone()];
        let parts = pty::open_pty(424242, dir.to_str().unwrap(), Some("/bin/zsh"), &args, 80, 24)
            .unwrap();
        // Mirror PtySession::new's wiring, but drive the reader ourselves so
        // the test stays synchronous and the shell's echo doesn't interleave.
        std::thread::sleep(std::time::Duration::from_millis(400));
        let session = PtySession::new(
            424242,
            dir.to_str().unwrap(),
            parts,
            1000,
            80,
            24,
        );
        session.shrink_for_repane();
        // A 60ms gap (as the reattach path uses) lets the shell observe the
        // shrunk winsize before the restore; zsh coalesces back-to-back
        // SIGWINCHes. The restore at the correct size is what must be observed.
        std::thread::sleep(std::time::Duration::from_millis(60));
        session.restore_after_repane();
        // Shrink and restore land back to back; zsh may coalesce them into one
        // trap run (SIGWINCH is a standard signal, not queued). The restore at
        // the correct size is what must be observed.
        std::thread::sleep(std::time::Duration::from_millis(1200));
        let logged = std::fs::read_to_string(&marker).unwrap_or_default();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(logged.contains("24 80") || logged.contains("80 24"), "restore winch recorded: {logged:?}");
        assert!(!logged.trim().is_empty(), "at least one SIGWINCH observed");
    }

    #[test]
    fn reattach_to_alt_screen_tui_delivers_snapshot_and_nudged_repaint() {
        // The user's scenario, end to end at the addon level: a full-screen
        // TUI is running (alt screen, its own WINCH redraw), the client
        // reattaches at the same pane size, and the new client must receive
        // (1) the replay snapshot of the TUI screen and (2) the TUI's own
        // repaint triggered by the repane nudge. Detection or nudge failing
        // here is the blank-on-reattach symptom.
        let dir = std::env::temp_dir().join(format!("reattach-tui-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = "printf '\\033[?1049h\\033[H\\033[2JMENU-1'; \
                      trap 'printf \"\\033[HREDRAW-%s\" \"$(stty size < /dev/tty)\"' WINCH; \
                      while :; do sleep 1; done\n";
        let args: Vec<String> = vec!["-c".into(), script.into()];
        let parts = pty::open_pty(424243, dir.to_str().unwrap(), Some("/bin/zsh"), &args, 80, 24)
            .unwrap();
        let mut session = PtySession::new(424243, dir.to_str().unwrap(), parts, 1000, 80, 24);

        // Mirror the production reader: every PTY chunk feeds the replay model.
        let reader = session.master.try_clone_reader().expect("pty reader");
        let replay = Arc::clone(&session.replay);
        let reader_running = Arc::clone(&session.reader_running);
        let output_tx = session.output_tx.clone();
        let reader_thread = std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            let mut handle = reader;
            while reader_running.load(std::sync::atomic::Ordering::Relaxed) {
                match handle.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        replay.blocking_lock().feed(&buf[..n]);
                        let _ = output_tx.send(zem_addon_sdk::OutputEvent {
                            data: buf[..n].to_vec(),
                            exited: false,
                        });
                    }
                    Err(_) => break,
                }
            }
        });
        // Broadcast receiver must exist before the nudge so no repaint is lost.
        let mut rx = session.output_tx.subscribe();

        std::thread::sleep(std::time::Duration::from_millis(600));

        // (1) The model must see the TUI on the alt screen.
        assert!(
            session.replay.blocking_lock().on_alt_screen(),
            "replay model failed to detect the alt-screen TUI"
        );
        // (2) The reattach snapshot must contain the TUI screen content.
        let snapshot = session.replay.blocking_lock().serialize_capped(1 << 20);
        let snap_text = String::from_utf8_lossy(&snapshot);
        assert!(snap_text.contains("MENU-1"), "snapshot missing TUI screen: {snap_text:?}");

        // (3) The exact reattach sequence from subscribe(): shrink, real gap,
        // restore. The TUI's WINCH redraw must reach the new client.
        session.shrink_for_repane();
        std::thread::sleep(std::time::Duration::from_millis(60));
        session.restore_after_repane();

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        let mut saw_repaint = false;
        while std::time::Instant::now() < deadline {
            match rx.try_recv() {
                Ok(event) => {
                    let text = String::from_utf8_lossy(&event.data);
                    if text.contains("REDRAW-24 80") || text.contains("REDRAW-80 24") {
                        saw_repaint = true;
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::TryRecvError::Empty) => {
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
                Err(tokio::sync::broadcast::error::TryRecvError::Closed) => break,
                Err(tokio::sync::broadcast::error::TryRecvError::Lagged(_)) => continue,
            }
        }
        session.reader_running.store(false, std::sync::atomic::Ordering::Relaxed);
        // Kill the child first: closing the PTY master gives the reader
        // thread EOF so join() cannot block on an open fd.
        let _ = session.child.kill();
        let _ = reader_thread.join();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(saw_repaint, "reattach nudge did not produce a TUI repaint for the new client");
    }
}
