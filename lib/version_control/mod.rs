pub mod actions;
mod git;
mod github;
mod handlers;
pub mod pane;
mod status;
mod types;
mod wrap;

use zem_addon_sdk::AddonContext;

use status::{set_idle_status, update_status_bar};

fn cwd_from_event(payload: &serde_json::Value) -> &str {
    payload.get("cwd").and_then(|v| v.as_str()).unwrap_or("")
}

/// `cwd_changed` handler contribution of the version-control addon.
pub async fn on_cwd_changed(payload: &serde_json::Value, ctx: &AddonContext) {
    let cwd = cwd_from_event(payload);
    if !cwd.is_empty() {
        update_status_bar(ctx, cwd).await;
    } else {
        set_idle_status(ctx).await;
    }
}

/// `file_changed` handler contribution of the version-control addon.
pub async fn on_file_changed(payload: &serde_json::Value, ctx: &AddonContext) {
    let cwd = cwd_from_event(payload);
    if !cwd.is_empty() {
        update_status_bar(ctx, cwd).await;
    }
}

/// Startup contribution of the version-control addon.
pub async fn on_startup(ctx: &AddonContext) {
    set_idle_status(ctx).await;
}
