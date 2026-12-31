//! ローカル共有ディレクトリ解決・シンボリックリンク／リパースポイント防御付きアトミック JSON I/O・共有 OSC 設定管理。

use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::osc::{OscConfig, OscRelayError, validate_osc_config};

/// OS 標準ローカル状態ディレクトリ配下に作成する共通フォルダ名。
pub const STATE_DIR_NAME: &str = "toolkit-machirun";

/// 共有 JSON 設定・ピアファイルの最大許容サイズ（64 KiB）。
pub(crate) const MAX_STATE_FILE_BYTES: u64 = 64 * 1024;

/// 共有 OSC 設定のファイル名。
const SHARED_OSC_CONFIG_FILENAME: &str = "osc_config.json";

/// 識別子の最大文字数。
const MAX_IDENTIFIER_LEN: usize = 64;

/// アトミック置換時の一時ファイル連番。
static NEXT_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// Windows ファイルロック競合に対する `rename` リトライ回数。
const ATOMIC_RENAME_ATTEMPTS: usize = 4;

/// `rename` リトライ時の待機間隔。
const ATOMIC_RENAME_RETRY_DELAY: Duration = Duration::from_millis(5);

/// 制限付きファイル読み取りの分類結果。
pub(crate) enum BoundedRead {
    Content(String),
    NotFound,
    Skipped,
    TransientError,
}

/// 現在の UNIX エポック時刻 [ms] を返す。
pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// ローカル共有状態ルートディレクトリを解決する（`dir_override` 指定時はそのパスを優先）。
pub fn resolve_state_root_dir(dir_override: Option<&str>) -> PathBuf {
    if let Some(custom) = dir_override {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }

    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA")
        && !local_app_data.trim().is_empty()
    {
        return PathBuf::from(local_app_data).join(STATE_DIR_NAME);
    }

    if let Ok(xdg_state) = std::env::var("XDG_STATE_HOME")
        && !xdg_state.trim().is_empty()
    {
        return PathBuf::from(xdg_state).join(STATE_DIR_NAME);
    }

    if let Ok(home) = std::env::var("HOME")
        && !home.trim().is_empty()
    {
        return PathBuf::from(home)
            .join(".local")
            .join("state")
            .join(STATE_DIR_NAME);
    }

    std::env::temp_dir().join(STATE_DIR_NAME)
}

/// アプリ識別子等をファイル名・サービス名に安全な ASCII 文字列へ正規化する。
pub fn sanitize_identifier(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .take(MAX_IDENTIFIER_LEN)
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        "app".to_string()
    } else {
        trimmed.to_string()
    }
}

/// 共有 OSC 設定ファイルを読み込む（未作成・破損・不正値時は安全な既定設定を返す）。
pub fn load_shared_osc_config(dir_override: Option<&str>) -> OscConfig {
    let path = resolve_state_root_dir(dir_override).join(SHARED_OSC_CONFIG_FILENAME);
    let Some(loaded) = read_json_bounded::<OscConfig>(&path) else {
        return OscConfig::default();
    };
    validate_osc_config(loaded).unwrap_or_default()
}

/// 共有 OSC 設定を検証・正規化してローカル共有ディレクトリへアトミック保存する。
pub fn save_shared_osc_config(
    config: &OscConfig,
    dir_override: Option<&str>,
) -> Result<OscConfig, OscRelayError> {
    let validated = validate_osc_config(config.clone())?;
    let root = resolve_state_root_dir(dir_override);
    fs::create_dir_all(&root).map_err(|err| {
        OscRelayError::Io(format!("共有設定ディレクトリの作成に失敗しました: {err}"))
    })?;
    if fs::symlink_metadata(&root).is_ok_and(|m| is_symlink_or_reparse_point(&m)) {
        return Err(OscRelayError::Io(
            "共有設定ディレクトリにシンボリックリンクまたはジャンクションは指定できません"
                .to_string(),
        ));
    }
    let path = root.join(SHARED_OSC_CONFIG_FILENAME);
    write_json_atomic(&path, &validated)
        .map_err(|err| OscRelayError::Io(format!("共有 OSC 設定の保存に失敗しました: {err}")))?;
    Ok(validated)
}

#[cfg(windows)]
fn has_windows_reparse_attribute(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
    (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
}

#[cfg(not(windows))]
const fn has_windows_reparse_attribute(_meta: &fs::Metadata) -> bool {
    false
}

/// メタデータがシンボリックリンクまたは Windows リパースポイント（ジャンクション等）かを判定する。
pub(crate) fn is_symlink_or_reparse_point(meta: &fs::Metadata) -> bool {
    meta.file_type().is_symlink() || has_windows_reparse_attribute(meta)
}

/// シンボリックリンク・リパースポイント・非通常ファイル・サイズ超過ファイルを拒否して文字列を読み取る。
pub(crate) fn read_bounded_file(path: &Path) -> BoundedRead {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return BoundedRead::NotFound,
        Err(_) => return BoundedRead::TransientError,
    };
    if is_symlink_or_reparse_point(&meta) || !meta.is_file() || meta.len() > MAX_STATE_FILE_BYTES {
        return BoundedRead::Skipped;
    }

    let file = match fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return BoundedRead::NotFound,
        Err(_) => return BoundedRead::TransientError,
    };
    let mut buf = Vec::with_capacity(meta.len() as usize);
    if file
        .take(MAX_STATE_FILE_BYTES + 1)
        .read_to_end(&mut buf)
        .is_err()
    {
        return BoundedRead::TransientError;
    }
    if buf.len() as u64 > MAX_STATE_FILE_BYTES {
        return BoundedRead::Skipped;
    }
    match String::from_utf8(buf) {
        Ok(text) => BoundedRead::Content(text),
        Err(_) => BoundedRead::TransientError,
    }
}

pub(crate) fn read_json_bounded<T: DeserializeOwned>(path: &Path) -> Option<T> {
    match read_bounded_file(path) {
        BoundedRead::Content(raw) => serde_json::from_str::<T>(&raw).ok(),
        BoundedRead::NotFound | BoundedRead::Skipped | BoundedRead::TransientError => None,
    }
}

/// シンボリックリンク／リパースポイントを拒否し、一意な一時ファイル経由で JSON をアトミックに書き込む。
pub(crate) fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> io::Result<()> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
        && fs::symlink_metadata(parent).is_ok_and(|m| is_symlink_or_reparse_point(&m))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "親ディレクトリにシンボリックリンクまたはジャンクションが存在します",
        ));
    }
    if fs::symlink_metadata(path).is_ok_and(|m| is_symlink_or_reparse_point(&m)) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "シンボリックリンクまたはジャンクションへの書き込みは禁止されています",
        ));
    }
    let payload = serde_json::to_vec_pretty(value)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;

    let base_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("state");
    let seq = NEXT_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = path.with_file_name(format!(".{base_name}.tmp.{}.{seq}", std::process::id()));
    if fs::symlink_metadata(&tmp_path).is_ok_and(|m| is_symlink_or_reparse_point(&m)) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "一時ファイルパスにシンボリックリンクまたはジャンクションが存在します",
        ));
    }

    fs::write(&tmp_path, &payload)?;

    let mut last_err = None;
    for attempt in 0..ATOMIC_RENAME_ATTEMPTS {
        match fs::rename(&tmp_path, path) {
            Ok(()) => return Ok(()),
            Err(err) => {
                last_err = Some(err);
                if attempt + 1 < ATOMIC_RENAME_ATTEMPTS {
                    std::thread::sleep(ATOMIC_RENAME_RETRY_DELAY);
                }
            }
        }
    }

    let _ = fs::remove_file(&tmp_path);
    Err(last_err.unwrap_or_else(|| io::Error::other("一時ファイルのアトミック置換に失敗しました")))
}
