//! Tauri / OpenVR 非依存のループバック限定 OSC 受信基盤（`OSCQuery` 動的ポート ＋ Leader/Follower 共有リレー）。

mod manager;
pub(crate) mod mdns;
pub(crate) mod oscquery;
mod protocol;
mod relay;

use std::collections::HashMap;
use std::io::ErrorKind;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio::net::UdpSocket;
use tokio::sync::{oneshot, watch};
use tokio::task::JoinHandle;

use crate::storage::sanitize_identifier;

pub use manager::OscRuntimeManager;
pub use protocol::{
    DEFAULT_UI_EMIT_INTERVAL, OSC_ADDR_CAMERA_POSE, OSC_ADDR_USERCAMERA_PREFIX, RELAY_ADDR_ACK,
    RELAY_ADDR_PREFIX, RELAY_ADDR_SUB, RELAY_ADDR_UNSUB, RELAY_ADDR_YIELD, validate_osc_config,
};

use mdns::{
    MdnsServiceSpec, discover_local_ipv4_interfaces, discover_local_ipv4_via_route_probes,
    spawn_mdns_responder,
};
use oscquery::OscQueryHttpServer;
use protocol::{disable_udp_connreset, format_socket_addr};
use relay::{
    ActiveRelay, OscQueryDirectLoopArgs, run_oscquery_direct_loop, run_relay_loop,
    try_subscribe_follower,
};

/// `OscRelayHandle::stop` が `Yield` / `Unsub` / mDNS Goodbye 送出完了を待つ既定タイムアウト。
const DEFAULT_STOP_TIMEOUT: Duration = Duration::from_millis(350);

/// 既定の OSC 受信ホスト（ループバック限定）。
pub const DEFAULT_OSC_HOST: &str = "127.0.0.1";

/// 既定の `VRChat` OSC 固定フォールバック受信ポート。
pub const DEFAULT_OSC_RECV_PORT: u16 = 9001;

/// OSC 受信ポートの割当・解決方式。
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum OscBindMode {
    /// `OSCQuery`（mDNS + ループバック HTTP JSON）により OS 割当の空きポートで直接受信する（既定・`9001` 非占有）。
    #[default]
    Auto,
    /// 指定した固定ループバックポートで待ち受ける（対応アプリ間は Leader / Follower 共有リレー）。
    Manual,
}

/// エコシステム共通の OSC 受信設定。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OscConfig {
    /// ポート割当方式（既定: `Auto`）。
    #[serde(default)]
    pub mode: OscBindMode,
    /// バインド対象ホスト（`127.0.0.1` / `localhost` / `::1` のみ許可）。
    pub host: String,
    /// `Manual` モードまたは mDNS 利用不可環境でのフォールバック UDP 受信ポート（`1..=65535`、既定 `9001`）。
    pub recv_port: u16,
}

impl Default for OscConfig {
    fn default() -> Self {
        Self {
            mode: OscBindMode::Auto,
            host: DEFAULT_OSC_HOST.to_string(),
            recv_port: DEFAULT_OSC_RECV_PORT,
        }
    }
}

/// `VRChat` `/usercamera/Pose` から抽出された 6DoF 座標・姿勢。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pose {
    /// ワールド X 座標 [m]。
    pub x: f32,
    /// ワールド Y 座標 [m]。
    pub y: f32,
    /// ワールド Z 座標 [m]。
    pub z: f32,
    /// X 軸回転角 [deg]。
    pub rx: f32,
    /// Y 軸回転角 [deg]。
    pub ry: f32,
    /// Z 軸回転角 [deg]。
    pub rz: f32,
}

/// 単調非減少ミリ秒タイムスタンプ付きの受信ポーズパケット。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OscPosePacket {
    /// 受信した座標・姿勢。
    pub pose: Pose,
    /// 単調非減少の受信 Unix 時刻 [ms]（NTP 微小逆行時の全履歴消去を防止）。
    pub received_at_ms: i64,
}

/// OSC 受信ランタイムの動作ロール。
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum OscRelayRole {
    /// 受信停止中。
    #[default]
    Stopped,
    /// `OSCQuery` 動的空きポートで独立受信中（`9001` 非占有）。
    OscQuery,
    /// 固定ポートを排他保持し他ピアへ中継する親受信ロール。
    Leader,
    /// 親ピアからループバック中継を受ける子受信ロール。
    Follower,
    /// 外部の非対応アプリケーションが固定ポートを占有中。
    Conflict,
}

/// 起動した OSC リスナーの実効ポート・モード情報。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OscRuntimeInfo {
    /// 実効モード（mDNS 不可によるフォールバック時は `Manual`）。
    pub effective_mode: OscBindMode,
    /// 実際に待ち受けているローカル UDP ポート番号（`OscQuery` 時は動的ポート、`Follower` 時は親ポート）。
    pub bound_port: u16,
    /// `OSCQuery` HTTP JSON サーバーのループバック TCP ポート（`OscQuery` 稼働時のみ）。
    pub oscquery_http_port: Option<u16>,
}

/// OSC 受信基盤で発生し得る型付きエラー。
#[derive(Debug, Error)]
pub enum OscRelayError {
    /// 設定値（非ループバックホスト・ポート 0 等）が不正。
    #[error("{0}")]
    InvalidConfig(String),
    /// 外部の非対応アプリケーションが指定固定ポートを占有中。
    #[error("{0}")]
    PortConflict(String),
    /// ソケット確保や符号化等の I/O エラー。
    #[error("{0}")]
    Io(String),
}

impl OscRelayError {
    /// 外部アプリケーションとのポート競合エラーかどうかを返す。
    pub const fn is_port_conflict(&self) -> bool {
        matches!(self, Self::PortConflict(_))
    }
}

/// 稼働中の OSC 受信タスクハンドル。
pub struct OscRelayHandle {
    stop_tx: oneshot::Sender<()>,
    join_handle: JoinHandle<()>,
}

impl OscRelayHandle {
    /// タスクが終了済みかどうかを返す。
    pub fn is_finished(&self) -> bool {
        self.join_handle.is_finished()
    }

    /// 停止信号を送り、`Yield` / `Unsub` / mDNS Goodbye 送出完了をタイムアウト付きで待機する。
    pub async fn stop(self) {
        let _ = self.stop_tx.send(());
        let _ = tokio::time::timeout(DEFAULT_STOP_TIMEOUT, self.join_handle).await;
    }

    /// 同期コンテキストから停止信号のみを送る。
    pub fn signal_stop(self) {
        let _ = self.stop_tx.send(());
    }
}

/// 起動直後の受信タスクハンドル・初期ロール・実効ポート情報。
pub struct SpawnedOscRelay {
    /// 実行中タスクハンドル。
    pub handle: OscRelayHandle,
    /// 起動直後の動作ロール（`OscQuery` / `Leader` / `Follower`）。
    pub initial_role: OscRelayRole,
    /// 実際に割り当てられたポート・モード情報。
    pub runtime: OscRuntimeInfo,
}

/// 共有受信状態（最新ポーズ・最終受信時刻）。
#[derive(Debug, Clone, Default)]
pub struct SharedPoseState {
    /// 最新受信ポーズ。
    pub latest_pose: Arc<Mutex<Option<Pose>>>,
    /// 単調非減少の最終受信 Unix 時刻 [ms]。
    pub last_received_at_ms: Arc<Mutex<Option<i64>>>,
}

/// `OSCQuery` 自動割当または Leader / Follower 共存リレー付き OSC 受信タスクを起動する。
pub async fn spawn_osc_listener<F, R>(
    config: &OscConfig,
    app_id: &str,
    shared: SharedPoseState,
    on_pose: F,
    on_role: R,
) -> Result<SpawnedOscRelay, OscRelayError>
where
    F: Fn(OscPosePacket) + Send + 'static,
    R: Fn(OscRelayRole) + Send + 'static,
{
    spawn_osc_listener_with_interval(
        config,
        app_id,
        shared,
        DEFAULT_UI_EMIT_INTERVAL,
        on_pose,
        on_role,
    )
    .await
}

/// 通知最小間隔を明示指定して OSC 受信タスクを起動する。
pub async fn spawn_osc_listener_with_interval<F, R>(
    config: &OscConfig,
    app_id: &str,
    shared: SharedPoseState,
    emit_interval: Duration,
    on_pose: F,
    on_role: R,
) -> Result<SpawnedOscRelay, OscRelayError>
where
    F: Fn(OscPosePacket) + Send + 'static,
    R: Fn(OscRelayRole) + Send + 'static,
{
    let validated = validate_osc_config(config.clone())?;
    if validated.mode == OscBindMode::Auto
        && validated.host == DEFAULT_OSC_HOST
        && let Ok(prepared) = prepare_oscquery_endpoints(app_id).await
    {
        return Ok(start_prepared_oscquery(
            prepared,
            shared,
            emit_interval,
            on_pose,
            on_role,
        ));
    }

    spawn_manual_relay_listener(&validated, app_id, shared, emit_interval, on_pose, on_role).await
}

struct PreparedOscQuery {
    udp_socket: UdpSocket,
    udp_port: u16,
    http_port: u16,
    subtask_stop_tx: watch::Sender<bool>,
    http_task: JoinHandle<()>,
    mdns_task: JoinHandle<()>,
}

async fn prepare_oscquery_endpoints(app_id: &str) -> Result<PreparedOscQuery, OscRelayError> {
    let udp_socket = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|err| {
            OscRelayError::Io(format!(
                "OSCQuery 動的 UDP ソケットの確保に失敗しました: {err}"
            ))
        })?;
    disable_udp_connreset(&udp_socket);
    let udp_port = udp_socket
        .local_addr()
        .map_err(|err| OscRelayError::Io(format!("動的 UDP ポート取得失敗: {err}")))?
        .port();

    let safe_id = sanitize_identifier(app_id);
    let pid = std::process::id();
    let temp_spec = MdnsServiceSpec::new(&safe_id, pid, 0, udp_port);
    let http_server = OscQueryHttpServer::bind_loopback(&temp_spec.service_name, udp_port).await?;
    let http_port = http_server.http_port();

    let initial_interfaces = tokio::time::timeout(
        Duration::from_millis(250),
        tokio::task::spawn_blocking(discover_local_ipv4_interfaces),
    )
    .await
    .ok()
    .and_then(Result::ok)
    .unwrap_or_else(discover_local_ipv4_via_route_probes);

    let spec = MdnsServiceSpec::new(&safe_id, pid, http_port, udp_port);
    let (subtask_stop_tx, subtask_stop_rx) = watch::channel(false);
    let mdns_task = spawn_mdns_responder(spec, &initial_interfaces, subtask_stop_rx.clone())?;
    let http_task = http_server.spawn(subtask_stop_rx);

    Ok(PreparedOscQuery {
        udp_socket,
        udp_port,
        http_port,
        subtask_stop_tx,
        http_task,
        mdns_task,
    })
}

fn start_prepared_oscquery<F, R>(
    prepared: PreparedOscQuery,
    shared: SharedPoseState,
    emit_interval: Duration,
    on_pose: F,
    on_role: R,
) -> SpawnedOscRelay
where
    F: Fn(OscPosePacket) + Send + 'static,
    R: Fn(OscRelayRole) + Send + 'static,
{
    let (stop_tx, stop_rx) = oneshot::channel();
    let join_handle = tokio::spawn(run_oscquery_direct_loop(
        OscQueryDirectLoopArgs {
            socket: prepared.udp_socket,
            stop_rx,
            subtask_stop_tx: prepared.subtask_stop_tx,
            http_task: prepared.http_task,
            mdns_task: prepared.mdns_task,
            shared,
            emit_interval,
        },
        on_pose,
        on_role,
    ));

    SpawnedOscRelay {
        handle: OscRelayHandle {
            stop_tx,
            join_handle,
        },
        initial_role: OscRelayRole::OscQuery,
        runtime: OscRuntimeInfo {
            effective_mode: OscBindMode::Auto,
            bound_port: prepared.udp_port,
            oscquery_http_port: Some(prepared.http_port),
        },
    }
}

async fn spawn_manual_relay_listener<F, R>(
    validated: &OscConfig,
    app_id: &str,
    shared: SharedPoseState,
    emit_interval: Duration,
    on_pose: F,
    on_role: R,
) -> Result<SpawnedOscRelay, OscRelayError>
where
    F: Fn(OscPosePacket) + Send + 'static,
    R: Fn(OscRelayRole) + Send + 'static,
{
    let bind_str = format_socket_addr(&validated.host, validated.recv_port);
    let bind_addr: SocketAddr = bind_str.parse().map_err(|_| {
        OscRelayError::InvalidConfig(format!("無効な OSC アドレスです: {bind_str}"))
    })?;

    let (stop_tx, mut stop_rx) = oneshot::channel();
    let (active, initial_role) = match UdpSocket::bind(bind_addr).await {
        Ok(socket) => {
            disable_udp_connreset(&socket);
            (
                ActiveRelay::Leader {
                    socket,
                    subscribers: HashMap::new(),
                },
                OscRelayRole::Leader,
            )
        }
        Err(err) if err.kind() == ErrorKind::AddrInUse => {
            let (socket, session_nonce) =
                try_subscribe_follower(bind_addr.ip(), bind_addr, app_id, &mut stop_rx).await?;
            (
                ActiveRelay::Follower {
                    socket,
                    leader_addr: bind_addr,
                    session_nonce,
                    last_leader_seen: Instant::now(),
                },
                OscRelayRole::Follower,
            )
        }
        Err(err) => {
            return Err(OscRelayError::Io(format!(
                "UDP ポート {bind_addr} のバインドに失敗しました: {err}"
            )));
        }
    };

    let app_id_owned = app_id.to_string();
    let join_handle = tokio::spawn(run_relay_loop(
        active,
        bind_addr,
        app_id_owned,
        stop_rx,
        shared,
        emit_interval,
        on_pose,
        on_role,
    ));

    Ok(SpawnedOscRelay {
        handle: OscRelayHandle {
            stop_tx,
            join_handle,
        },
        initial_role,
        runtime: OscRuntimeInfo {
            effective_mode: OscBindMode::Manual,
            bound_port: validated.recv_port,
            oscquery_http_port: None,
        },
    })
}
