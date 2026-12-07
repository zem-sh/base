pub mod actions;
pub mod pane;
mod storage;

use zem_addon_sdk::AddonContext;

async fn refresh_list_from_event(payload: &serde_json::Value, ctx: &AddonContext) {
    actions::refresh_list(ctx, storage::session_id(payload)).await;
}

/// `cwd_changed` handler contribution of the notes addon.
pub async fn on_cwd_changed(payload: &serde_json::Value, ctx: &AddonContext) {
    refresh_list_from_event(payload, ctx).await;
}
