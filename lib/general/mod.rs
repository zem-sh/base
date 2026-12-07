pub mod actions;
pub mod config;
mod constants;
pub mod pane;
mod settings;
mod status;

use zem_addon_sdk::AddonContext;

/// Extract `cwd` from a `cwd_changed` payload and re-render the current
/// directory item.
async fn update_cwd_from_event(payload: &serde_json::Value, ctx: &AddonContext) {
    let cwd = payload.get("cwd").and_then(|v| v.as_str()).unwrap_or("");
    status::update_cwd(ctx, cwd).await;
}

/// `cwd_changed` handler contribution of the general (time/date/cwd) addon.
pub async fn on_cwd_changed(payload: &serde_json::Value, ctx: &AddonContext) {
    update_cwd_from_event(payload, ctx).await;
}

/// Startup contribution of the general addon: seed the cwd item and start the
/// clock refresh task.
pub async fn on_startup(ctx: &AddonContext) {
    status::update_cwd(ctx, "").await;
    status::refresh_all(ctx).await;
    status::spawn_refresh_task(ctx.clone());
}
