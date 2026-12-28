//! ANKRED Machirun デスクトップ向けローカル OSC 受信（`OSCQuery` 動的ポート・共有リレー）・
//! 共有 OSC 設定・プロセス間テレメトリ単一送信オーナー調停クレート（`toolkit-machirun`）。
//!
//! - VR オーバーレイ有無に依存せず、デスクトップ／VR 双方のアプリから共通利用可能
//! - `OscBindMode::Auto`（既定）: `127.0.0.1:0` 空きポート + `OSCQuery` (HTTP JSON + mDNS) で `9001` 競合を回避
//! - `OscBindMode::Manual`: 指定ループバックポート上で `/machirun/osc/*` Leader / Follower 共有リレーを実行
//! - `TelemetryCoordinator`: 複数アプリで同時に匿名移動ログ収集が有効でも代表 1 プロセスのみ送信する排他調停

/// ローカル OSC 受信（`OSCQuery` 動的ポートおよび Leader/Follower 共有リレー）。
pub mod osc;
/// ローカル共有ディレクトリ・アトミック JSON 保存・共有 OSC 設定管理。
pub mod storage;
/// プロセス間の匿名テレメトリ単一送信オーナー調停。
pub mod telemetry_coordinator;

pub use osc::{
    DEFAULT_OSC_HOST, DEFAULT_OSC_RECV_PORT, DEFAULT_UI_EMIT_INTERVAL, OSC_ADDR_CAMERA_POSE,
    OSC_ADDR_USERCAMERA_PREFIX, OscBindMode, OscConfig, OscPosePacket, OscRelayError,
    OscRelayHandle, OscRelayRole, OscRuntimeInfo, OscRuntimeManager, Pose, RELAY_ADDR_ACK,
    RELAY_ADDR_PREFIX, RELAY_ADDR_SUB, RELAY_ADDR_UNSUB, RELAY_ADDR_YIELD, SharedPoseState,
    spawn_osc_listener, spawn_osc_listener_with_interval, validate_osc_config,
};
pub use storage::{
    STATE_DIR_NAME, load_shared_osc_config, now_unix_ms, resolve_state_root_dir,
    sanitize_identifier, save_shared_osc_config,
};
pub use telemetry_coordinator::{
    TELEMETRY_HEARTBEAT_INTERVAL_MS, TELEMETRY_PEER_STALE_MS, TelemetryCoordinator,
    TelemetryOwnerRole, TelemetryOwnershipStatus, TelemetryPeerIdentity,
};

#[cfg(test)]
mod tests;
