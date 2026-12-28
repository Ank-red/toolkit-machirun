//! セッション世代排他・共有設定保存付きの OSC 受信ランタイム管理ヘルパー。
//!
//! 複数回の起動・設定変更・停止が非同期に競合しても `session_id` 世代番号により
//! 古いタスクからのロール通知・ポーズ通知やハンドルの巻き戻りを防ぐ。

use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::storage::{load_shared_osc_config, save_shared_osc_config};

use super::{
    DEFAULT_UI_EMIT_INTERVAL, OscConfig, OscPosePacket, OscRelayError, OscRelayHandle,
    OscRelayRole, OscRuntimeInfo, SharedPoseState, spawn_osc_listener_with_interval,
    validate_osc_config,
};

struct RuntimeSlot {
    session_id: u64,
    config: OscConfig,
    role: OscRelayRole,
    runtime: Option<OscRuntimeInfo>,
    handle: Option<OscRelayHandle>,
}

struct ManagerInner {
    app_id: String,
    state_dir_override: Option<String>,
    shared_pose: SharedPoseState,
    slot: Mutex<RuntimeSlot>,
}

/// セッション世代ガードと共有 OSC 設定保存を統合したランタイム管理ハンドル。
#[derive(Clone)]
pub struct OscRuntimeManager {
    inner: Arc<ManagerInner>,
}

impl OscRuntimeManager {
    /// アプリ識別子を指定してランタイム管理ハンドルを生成する（初期設定は共有設定から読み込む）。
    pub fn new(app_id: impl Into<String>, state_dir_override: Option<String>) -> Self {
        let initial_config = load_shared_osc_config(state_dir_override.as_deref());
        Self {
            inner: Arc::new(ManagerInner {
                app_id: app_id.into(),
                state_dir_override,
                shared_pose: SharedPoseState::default(),
                slot: Mutex::new(RuntimeSlot {
                    session_id: 0,
                    config: initial_config,
                    role: OscRelayRole::Stopped,
                    runtime: None,
                    handle: None,
                }),
            }),
        }
    }

    /// 内部の共有ポーズ状態ハンドルを返す。
    pub fn shared_pose(&self) -> SharedPoseState {
        self.inner.shared_pose.clone()
    }

    /// 最新の受信ポーズと受信時刻をスナップショットとして取得する。
    pub fn latest_pose_packet(&self) -> Option<OscPosePacket> {
        let pose = self
            .inner
            .shared_pose
            .latest_pose
            .lock()
            .ok()
            .and_then(|g| *g)?;
        let received_at_ms = self
            .inner
            .shared_pose
            .last_received_at_ms
            .lock()
            .ok()
            .and_then(|g| *g)
            .unwrap_or(0);
        Some(OscPosePacket {
            pose,
            received_at_ms,
        })
    }

    /// 現在保持している検証済み OSC 設定を返す。
    pub fn config(&self) -> OscConfig {
        match self.inner.slot.lock() {
            Ok(guard) => guard.config.clone(),
            Err(poisoned) => poisoned.into_inner().config.clone(),
        }
    }

    /// 現在の動作ロールを返す。
    pub fn role(&self) -> OscRelayRole {
        match self.inner.slot.lock() {
            Ok(guard) => guard.role,
            Err(poisoned) => poisoned.into_inner().role,
        }
    }

    /// 稼働中リスナーの実効ポート・モード情報を返す（停止中は `None`）。
    pub fn runtime_info(&self) -> Option<OscRuntimeInfo> {
        match self.inner.slot.lock() {
            Ok(guard) => guard.runtime,
            Err(poisoned) => poisoned.into_inner().runtime,
        }
    }

    /// 現在のセッション世代番号を返す。
    pub fn session_id(&self) -> u64 {
        match self.inner.slot.lock() {
            Ok(guard) => guard.session_id,
            Err(poisoned) => poisoned.into_inner().session_id,
        }
    }

    /// 既定の UI 通知間隔（25ms）で OSC リスナーを起動または再起動する。
    pub async fn start<F, R>(
        &self,
        config: &OscConfig,
        persist_shared: bool,
        on_pose: F,
        on_role: R,
    ) -> Result<(OscRelayRole, OscRuntimeInfo), OscRelayError>
    where
        F: Fn(OscPosePacket) + Send + 'static,
        R: Fn(OscRelayRole) + Send + 'static,
    {
        self.start_with_interval(
            config,
            persist_shared,
            DEFAULT_UI_EMIT_INTERVAL,
            on_pose,
            on_role,
        )
        .await
    }

    /// 通知間隔を明示指定して OSC リスナーを起動または再起動する。
    ///
    /// 設定検証または共有設定保存に失敗した場合は、既存リスナーを停止せずエラーを返す。
    pub async fn start_with_interval<F, R>(
        &self,
        config: &OscConfig,
        persist_shared: bool,
        emit_interval: Duration,
        on_pose: F,
        on_role: R,
    ) -> Result<(OscRelayRole, OscRuntimeInfo), OscRelayError>
    where
        F: Fn(OscPosePacket) + Send + 'static,
        R: Fn(OscRelayRole) + Send + 'static,
    {
        let validated = if persist_shared {
            save_shared_osc_config(config, self.inner.state_dir_override.as_deref())?
        } else {
            validate_osc_config(config.clone())?
        };

        let (my_session, prev_handle) = {
            let mut slot = match self.inner.slot.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            slot.session_id = slot.session_id.wrapping_add(1);
            let session = slot.session_id;
            slot.config.clone_from(&validated);
            slot.role = OscRelayRole::Stopped;
            slot.runtime = None;
            (session, slot.handle.take())
        };

        if let Some(prev) = prev_handle {
            prev.stop().await;
        }

        let inner_for_pose = Arc::clone(&self.inner);
        let guarded_pose = move |packet: OscPosePacket| {
            let is_active = match inner_for_pose.slot.lock() {
                Ok(guard) => guard.session_id == my_session,
                Err(poisoned) => poisoned.into_inner().session_id == my_session,
            };
            if is_active {
                on_pose(packet);
            }
        };

        let inner_for_role = Arc::clone(&self.inner);
        let guarded_role = move |next_role: OscRelayRole| {
            let should_emit = {
                let mut slot = match inner_for_role.slot.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                if slot.session_id == my_session {
                    slot.role = next_role;
                    if matches!(next_role, OscRelayRole::Stopped | OscRelayRole::Conflict) {
                        slot.runtime = None;
                    }
                    true
                } else {
                    false
                }
            };
            if should_emit {
                on_role(next_role);
            }
        };

        let spawned = match spawn_osc_listener_with_interval(
            &validated,
            &self.inner.app_id,
            self.inner.shared_pose.clone(),
            emit_interval,
            guarded_pose,
            guarded_role,
        )
        .await
        {
            Ok(s) => s,
            Err(err) => {
                let mut slot = match self.inner.slot.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                if slot.session_id == my_session {
                    slot.role = if err.is_port_conflict() {
                        OscRelayRole::Conflict
                    } else {
                        OscRelayRole::Stopped
                    };
                    slot.runtime = None;
                }
                return Err(err);
            }
        };

        let superseded_info = {
            let mut slot = match self.inner.slot.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            if slot.session_id == my_session {
                slot.role = spawned.initial_role;
                slot.runtime = Some(spawned.runtime);
                slot.handle = Some(spawned.handle);
                None
            } else {
                Some((spawned.handle, slot.role, slot.runtime))
            }
        };

        if let Some((stale_handle, current_role, current_runtime)) = superseded_info {
            stale_handle.stop().await;
            return Ok((current_role, current_runtime.unwrap_or(spawned.runtime)));
        }

        Ok((spawned.initial_role, spawned.runtime))
    }

    /// 稼働中の OSC リスナーを非同期で安全停止し、状態を `Stopped` へ戻す。
    pub async fn stop(&self) {
        let prev_handle = {
            let mut slot = match self.inner.slot.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            slot.session_id = slot.session_id.wrapping_add(1);
            slot.role = OscRelayRole::Stopped;
            slot.runtime = None;
            slot.handle.take()
        };
        if let Some(prev) = prev_handle {
            prev.stop().await;
        }
    }

    /// 同期コンテキストから停止信号のみを送出して状態を `Stopped` へ戻す。
    pub fn signal_stop(&self) {
        let prev_handle = {
            let mut slot = match self.inner.slot.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            slot.session_id = slot.session_id.wrapping_add(1);
            slot.role = OscRelayRole::Stopped;
            slot.runtime = None;
            slot.handle.take()
        };
        if let Some(prev) = prev_handle {
            prev.signal_stop();
        }
    }
}
