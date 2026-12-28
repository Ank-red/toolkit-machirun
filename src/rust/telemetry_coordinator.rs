//! 複数アプリ同時起動時の匿名テレメトリ単一送信オーナー調停。
//!
//! 複数の対応アプリで同時に匿名走行データ収集が有効化されている場合でも、
//! 実際にクラウドへバッファリング・送信するプロセスをマシン上で常に 1 つ（`Owner`）へ限定し、
//! 残りのアプリを自動待機（`Standby`）させることで重複送信・レート制限消費・交通量水増しを防ぐ。

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::storage::{
    BoundedRead, now_unix_ms, read_bounded_file, resolve_state_root_dir, sanitize_identifier,
    write_json_atomic,
};

/// テレメトリピアのハートビート最小更新間隔 [ms]。
pub const TELEMETRY_HEARTBEAT_INTERVAL_MS: u64 = 1_500;

/// 応答のないテレメトリピアを期限切れとみなすタイムアウト [ms]。
pub const TELEMETRY_PEER_STALE_MS: u64 = 6_000;

/// テレメトリ調停に参加するアプリの識別情報。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryPeerIdentity {
    /// アプリ識別子（例: `"machirun-driver"`）。
    pub app_id: String,
    /// 利用者向け表示名（例: `"Machirun Driver"`）。
    pub display_name: String,
}

/// テレメトリ単一送信オーナー調停における自プロセスの役割。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TelemetryOwnerRole {
    /// 自プロセスは収集無効（未同意または受信停止中）。
    #[default]
    Disabled,
    /// 自プロセスが唯一の送信オーナーとして収集・送信を担当中。
    Owner,
    /// 他の起動中アプリが送信オーナーを担当中のため重複送信を自動待機中。
    Standby,
}

/// テレメトリ単一送信オーナー調停の現在スナップショット。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryOwnershipStatus {
    /// 自プロセスの送信ロール。
    pub role: TelemetryOwnerRole,
    /// 現在の送信オーナーアプリ ID（不在時は `None`）。
    pub owner_app_id: Option<String>,
    /// 現在の送信オーナーアプリ表示名（不在時は `None`）。
    pub owner_display_name: Option<String>,
    /// 現在テレメトリ有効で生存中の対応プロセス数。
    pub active_peer_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TelemetryPeerRecord {
    instance_id: String,
    app_id: String,
    display_name: String,
    pid: u32,
    started_at_ms: u64,
    updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TelemetryOwnerRecord {
    instance_id: String,
    app_id: String,
    display_name: String,
    updated_at_ms: u64,
}

enum OwnerReadOutcome {
    Found(TelemetryOwnerRecord),
    Missing,
    Unavailable,
}

/// プロセス間で匿名テレメトリ送信オーナーを 1 つに調停するコーディネータ。
#[derive(Debug)]
pub struct TelemetryCoordinator {
    telemetry_dir: PathBuf,
    peers_dir: PathBuf,
    identity: TelemetryPeerIdentity,
    instance_id: String,
    pid: u32,
    started_at_ms: Option<u64>,
    last_heartbeat_ms: u64,
    cached_peers: Vec<TelemetryPeerRecord>,
    last_known_owner_instance: Option<String>,
}

impl TelemetryCoordinator {
    /// 新しいテレメトリ送信オーナー調停器を生成する。
    pub fn new(identity: TelemetryPeerIdentity, dir_override: Option<&str>) -> io::Result<Self> {
        Self::with_pid(identity, std::process::id(), dir_override)
    }

    /// テストや複数インスタンス検証用にプロセス ID を明示指定して生成する。
    pub fn with_pid(
        identity: TelemetryPeerIdentity,
        pid: u32,
        dir_override: Option<&str>,
    ) -> io::Result<Self> {
        let telemetry_dir = resolve_state_root_dir(dir_override).join("telemetry");
        let peers_dir = telemetry_dir.join("peers");
        fs::create_dir_all(&peers_dir)?;
        let TelemetryPeerIdentity {
            mut app_id,
            mut display_name,
        } = identity;
        let safe_app = sanitize_identifier(&app_id);
        if display_name.trim().is_empty() {
            display_name.clone_from(&safe_app);
        } else if display_name.len() != display_name.trim().len() {
            display_name = display_name.trim().to_string();
        }
        if app_id.len() != app_id.trim().len() {
            app_id = app_id.trim().to_string();
        }
        let instance_id = format!("{safe_app}-{pid}");

        Ok(Self {
            telemetry_dir,
            peers_dir,
            identity: TelemetryPeerIdentity {
                app_id,
                display_name,
            },
            instance_id,
            pid,
            started_at_ms: None,
            last_heartbeat_ms: 0,
            cached_peers: Vec::new(),
            last_known_owner_instance: None,
        })
    }

    /// 現在時刻を用いてピア登録・オーナー選出状態を同期する。
    pub fn sync(&mut self, eligible: bool) -> TelemetryOwnershipStatus {
        self.sync_at(eligible, now_unix_ms())
    }

    /// 指定エポック時刻 `now_ms` を基準にピア登録とオーナー選出を同期する。
    pub fn sync_at(&mut self, eligible: bool, now_ms: u64) -> TelemetryOwnershipStatus {
        if !eligible {
            self.release_self_registration();
            let peers = self.scan_alive_peers(now_ms);
            let owner = self.resolve_existing_alive_owner(&peers);
            return TelemetryOwnershipStatus {
                role: TelemetryOwnerRole::Disabled,
                owner_app_id: owner.as_ref().map(|o| o.app_id.clone()),
                owner_display_name: owner.as_ref().map(|o| o.display_name.clone()),
                active_peer_count: peers.len(),
            };
        }

        let started_ms = *self.started_at_ms.get_or_insert(now_ms);
        let needs_heartbeat = self.last_heartbeat_ms == 0
            || now_ms.saturating_sub(self.last_heartbeat_ms) >= TELEMETRY_HEARTBEAT_INTERVAL_MS;
        let self_record = self.build_self_record(started_ms, now_ms);
        if needs_heartbeat && write_json_atomic(&self.self_peer_path(), &self_record).is_ok() {
            self.last_heartbeat_ms = now_ms;
        }

        let mut peers = self.scan_alive_peers(now_ms);
        if !peers.iter().any(|p| p.instance_id == self.instance_id) {
            peers.push(self_record);
        }
        sort_candidates(&mut peers);
        self.cached_peers.clone_from(&peers);

        let chosen_owner = self.elect_or_keep_owner(&peers, now_ms);
        self.last_known_owner_instance = chosen_owner.as_ref().map(|p| p.instance_id.clone());

        let is_self_owner = chosen_owner
            .as_ref()
            .is_some_and(|p| p.instance_id == self.instance_id);
        TelemetryOwnershipStatus {
            role: if is_self_owner {
                TelemetryOwnerRole::Owner
            } else {
                TelemetryOwnerRole::Standby
            },
            owner_app_id: chosen_owner.as_ref().map(|p| p.app_id.clone()),
            owner_display_name: chosen_owner.as_ref().map(|p| p.display_name.clone()),
            active_peer_count: peers.len(),
        }
    }

    /// 終了時またはオプトイン解除時に自プロセスの登録とオーナー権を即時解放する。
    pub fn leave(&mut self) {
        self.release_self_registration();
    }

    fn release_self_registration(&mut self) {
        self.started_at_ms = None;
        self.last_heartbeat_ms = 0;
        let _ = fs::remove_file(self.self_peer_path());
        if let OwnerReadOutcome::Found(owner) = self.read_owner_record()
            && owner.instance_id == self.instance_id
        {
            let _ = fs::remove_file(self.owner_path());
        }
    }

    fn build_self_record(&self, started_at_ms: u64, now_ms: u64) -> TelemetryPeerRecord {
        TelemetryPeerRecord {
            instance_id: self.instance_id.clone(),
            app_id: self.identity.app_id.clone(),
            display_name: self.identity.display_name.clone(),
            pid: self.pid,
            started_at_ms,
            updated_at_ms: now_ms,
        }
    }

    fn self_peer_path(&self) -> PathBuf {
        self.peers_dir.join(format!("{}.json", self.instance_id))
    }

    fn owner_path(&self) -> PathBuf {
        self.telemetry_dir.join("owner.json")
    }

    fn read_owner_record(&self) -> OwnerReadOutcome {
        match read_bounded_file(&self.owner_path()) {
            BoundedRead::Content(raw) => serde_json::from_str::<TelemetryOwnerRecord>(&raw)
                .map_or(OwnerReadOutcome::Unavailable, OwnerReadOutcome::Found),
            BoundedRead::NotFound => OwnerReadOutcome::Missing,
            BoundedRead::Skipped | BoundedRead::TransientError => OwnerReadOutcome::Unavailable,
        }
    }

    fn resolve_existing_alive_owner<'a>(
        &self,
        peers: &'a [TelemetryPeerRecord],
    ) -> Option<&'a TelemetryPeerRecord> {
        match self.read_owner_record() {
            OwnerReadOutcome::Found(rec) => peers.iter().find(|p| p.instance_id == rec.instance_id),
            OwnerReadOutcome::Missing => peers.first(),
            OwnerReadOutcome::Unavailable => self
                .last_known_owner_instance
                .as_deref()
                .and_then(|id| peers.iter().find(|p| p.instance_id == id))
                .or_else(|| peers.first()),
        }
    }

    fn elect_or_keep_owner(
        &self,
        peers: &[TelemetryPeerRecord],
        now_ms: u64,
    ) -> Option<TelemetryPeerRecord> {
        match self.read_owner_record() {
            OwnerReadOutcome::Found(rec) => {
                if let Some(alive_owner) = peers.iter().find(|p| p.instance_id == rec.instance_id) {
                    if alive_owner.instance_id == self.instance_id
                        && now_ms.saturating_sub(rec.updated_at_ms)
                            >= TELEMETRY_HEARTBEAT_INTERVAL_MS
                    {
                        self.write_owner_record(alive_owner, now_ms);
                    }
                    return Some(alive_owner.clone());
                }
            }
            OwnerReadOutcome::Unavailable => {
                if let Some(prev_id) = self.last_known_owner_instance.as_deref()
                    && let Some(prev) = peers.iter().find(|p| p.instance_id == prev_id)
                {
                    return Some(prev.clone());
                }
            }
            OwnerReadOutcome::Missing => {}
        }

        let elected = peers.first()?.clone();
        if elected.instance_id == self.instance_id {
            self.write_owner_record(&elected, now_ms);
            // 同時起動で別プロセスが先に書き込んだ場合は候補順位が最上位の生存オーナーへ合流する
            if let OwnerReadOutcome::Found(rec) = self.read_owner_record()
                && rec.instance_id != self.instance_id
                && let Some(contender) = peers.iter().find(|p| p.instance_id == rec.instance_id)
                && (contender.started_at_ms, contender.instance_id.as_str())
                    < (elected.started_at_ms, elected.instance_id.as_str())
            {
                return Some(contender.clone());
            }
        }
        Some(elected)
    }

    fn write_owner_record(&self, peer: &TelemetryPeerRecord, now_ms: u64) {
        let record = TelemetryOwnerRecord {
            instance_id: peer.instance_id.clone(),
            app_id: peer.app_id.clone(),
            display_name: peer.display_name.clone(),
            updated_at_ms: now_ms,
        };
        let _ = write_json_atomic(&self.owner_path(), &record);
    }

    fn scan_alive_peers(&self, now_ms: u64) -> Vec<TelemetryPeerRecord> {
        let Ok(entries) = fs::read_dir(&self.peers_dir) else {
            return self
                .cached_peers
                .iter()
                .filter(|p| now_ms.saturating_sub(p.updated_at_ms) <= TELEMETRY_PEER_STALE_MS)
                .cloned()
                .collect();
        };

        let mut alive = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            match read_bounded_file(&path) {
                BoundedRead::Content(raw) => {
                    if let Ok(rec) = serde_json::from_str::<TelemetryPeerRecord>(&raw) {
                        if now_ms.saturating_sub(rec.updated_at_ms) > TELEMETRY_PEER_STALE_MS {
                            if rec.instance_id != self.instance_id {
                                let _ = fs::remove_file(&path);
                            }
                            continue;
                        }
                        if !alive
                            .iter()
                            .any(|p: &TelemetryPeerRecord| p.instance_id == rec.instance_id)
                        {
                            alive.push(rec);
                        }
                    } else if let Some(cached) =
                        find_fresh_cached_peer(&path, &self.cached_peers, now_ms)
                    {
                        alive.push(cached);
                    }
                }
                BoundedRead::TransientError => {
                    if let Some(cached) = find_fresh_cached_peer(&path, &self.cached_peers, now_ms)
                    {
                        alive.push(cached);
                    }
                }
                BoundedRead::NotFound | BoundedRead::Skipped => {}
            }
        }
        sort_candidates(&mut alive);
        alive
    }
}

impl Drop for TelemetryCoordinator {
    fn drop(&mut self) {
        self.leave();
    }
}

fn sort_candidates(peers: &mut [TelemetryPeerRecord]) {
    peers.sort_by(|a, b| {
        a.started_at_ms
            .cmp(&b.started_at_ms)
            .then_with(|| a.instance_id.cmp(&b.instance_id))
    });
}

fn find_fresh_cached_peer(
    path: &Path,
    cached: &[TelemetryPeerRecord],
    now_ms: u64,
) -> Option<TelemetryPeerRecord> {
    let stem = path.file_stem().and_then(|s| s.to_str())?;
    cached
        .iter()
        .find(|p| {
            p.instance_id == stem
                && now_ms.saturating_sub(p.updated_at_ms) <= TELEMETRY_PEER_STALE_MS
        })
        .cloned()
}
