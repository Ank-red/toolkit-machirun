//! ループバック限定（`127.0.0.1:0`）の最小 `OSCQuery` HTTP JSON サーバー。
//!
//! `VRChat` クライアントからの `/?HOST_INFO` および `/`（`/usercamera` 等の受信ノードツリー）
//! への GET 照会に応答し、動的割当された OSC UDP 受信ポートを通知する。

use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::JoinHandle;

use super::OscRelayError;

/// 単一 HTTP リクエストの読み取り上限バイト数（4 KiB）。
const MAX_HTTP_REQUEST_BYTES: usize = 4096;

/// 単一 HTTP 接続の処理タイムアウト。
const HTTP_CONN_TIMEOUT: Duration = Duration::from_secs(2);

/// ループバック限定の `OSCQuery` HTTP サーバー。
pub(crate) struct OscQueryHttpServer {
    listener: TcpListener,
    http_port: u16,
    host_info_json: Arc<String>,
    root_tree_json: Arc<String>,
}

impl OscQueryHttpServer {
    /// `127.0.0.1:0` で空きの TCP ポートを確保し、事前構築した応答 JSON とともにサーバーを準備する。
    pub(crate) async fn bind_loopback(
        service_name: &str,
        osc_udp_port: u16,
    ) -> Result<Self, OscRelayError> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .map_err(|err| {
                OscRelayError::Io(format!("OSCQuery HTTP ソケットの確保に失敗しました: {err}"))
            })?;
        let http_port = listener
            .local_addr()
            .map_err(|err| {
                OscRelayError::Io(format!("OSCQuery HTTP ポートの取得に失敗しました: {err}"))
            })?
            .port();

        let host_info_json = Arc::new(build_host_info_json(service_name, osc_udp_port));
        let root_tree_json = Arc::new(build_root_tree_json());

        Ok(Self {
            listener,
            http_port,
            host_info_json,
            root_tree_json,
        })
    }

    /// バインド済みのループバック HTTP ポート番号を返す。
    pub(crate) const fn http_port(&self) -> u16 {
        self.http_port
    }

    /// 非同期 HTTP 応答ループを起動する。
    pub(crate) fn spawn(self, mut stop_rx: watch::Receiver<bool>) -> JoinHandle<()> {
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = stop_rx.changed() => {
                        if *stop_rx.borrow() {
                            break;
                        }
                    }
                    accepted = self.listener.accept() => {
                        let Ok((stream, peer)) = accepted else {
                            continue;
                        };
                        if !peer.ip().is_loopback() {
                            continue;
                        }
                        let host_info = Arc::clone(&self.host_info_json);
                        let root_tree = Arc::clone(&self.root_tree_json);
                        tokio::spawn(async move {
                            let _ = tokio::time::timeout(
                                HTTP_CONN_TIMEOUT,
                                serve_single_connection(stream, &host_info, &root_tree),
                            )
                            .await;
                        });
                    }
                }
            }
        })
    }
}

async fn serve_single_connection(
    mut stream: TcpStream,
    host_info_json: &str,
    root_tree_json: &str,
) {
    let mut buf = [0u8; MAX_HTTP_REQUEST_BYTES];
    let mut read_len = 0usize;

    while read_len < buf.len() {
        match stream.read(&mut buf[read_len..]).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                read_len += n;
                if find_header_end(&buf[..read_len]) {
                    break;
                }
            }
        }
    }
    if read_len == 0 {
        return;
    }

    let (status_code, status_text, body) =
        resolve_oscquery_http_response(&buf[..read_len], host_info_json, root_tree_json);
    let response = format!(
        "HTTP/1.1 {status_code} {status_text}\r\n\
         Content-Type: application/json; charset=utf-8\r\n\
         Content-Length: {}\r\n\
         Cache-Control: no-store\r\n\
         Connection: close\r\n\r\n\
         {body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

fn find_header_end(bytes: &[u8]) -> bool {
    bytes.windows(4).any(|w| w == b"\r\n\r\n") || bytes.windows(2).any(|w| w == b"\n\n")
}

/// 受信した HTTP リクエストバイト列から `OSCQuery` JSON 応答を決定する純粋関数。
pub(crate) fn resolve_oscquery_http_response(
    raw_request: &[u8],
    host_info_json: &str,
    root_tree_json: &str,
) -> (u16, &'static str, String) {
    let Ok(text) = std::str::from_utf8(raw_request) else {
        return (
            400,
            "Bad Request",
            r#"{"error":"invalid utf-8"}"#.to_string(),
        );
    };
    let Some(first_line) = text.lines().next() else {
        return (
            400,
            "Bad Request",
            r#"{"error":"empty request"}"#.to_string(),
        );
    };
    let mut parts = first_line.split_whitespace();
    let Some(method) = parts.next() else {
        return (
            400,
            "Bad Request",
            r#"{"error":"missing method"}"#.to_string(),
        );
    };
    let Some(target) = parts.next() else {
        return (
            400,
            "Bad Request",
            r#"{"error":"missing target"}"#.to_string(),
        );
    };

    if !method.eq_ignore_ascii_case("GET") {
        return (
            405,
            "Method Not Allowed",
            r#"{"error":"method not allowed"}"#.to_string(),
        );
    }

    let (raw_path, query) = target.split_once('?').unwrap_or((target, ""));
    if query_has_host_info(query) {
        return (200, "OK", host_info_json.to_string());
    }

    let normalized_path = if raw_path.len() > 1 {
        raw_path.trim_end_matches('/')
    } else {
        raw_path
    };

    match normalized_path {
        "" | "/" => (200, "OK", root_tree_json.to_string()),
        "/usercamera" => (200, "OK", build_usercamera_node_json().to_string()),
        "/usercamera/Pose" => (200, "OK", build_pose_leaf_json().to_string()),
        "/avatar" => (200, "OK", build_avatar_node_json().to_string()),
        _ => (404, "Not Found", r#"{"error":"not found"}"#.to_string()),
    }
}

fn query_has_host_info(query: &str) -> bool {
    query.split('&').any(|pair| {
        let key = pair.split_once('=').map_or(pair, |(k, _)| k);
        key.eq_ignore_ascii_case("HOST_INFO")
    })
}

pub(crate) fn build_host_info_json(service_name: &str, osc_udp_port: u16) -> String {
    json!({
        "NAME": service_name,
        "EXTENSIONS": {
            "ACCESS": true,
            "CLIPMODE": false,
            "RANGE": false,
            "TYPE": true,
            "VALUE": false
        },
        "OSC_IP": "127.0.0.1",
        "OSC_PORT": osc_udp_port,
        "OSC_TRANSPORT": "UDP"
    })
    .to_string()
}

fn build_pose_leaf_json() -> serde_json::Value {
    json!({
        "FULL_PATH": "/usercamera/Pose",
        "ACCESS": 2,
        "TYPE": "ffffff",
        "DESCRIPTION": "VRChat user camera 6DoF pose receiver"
    })
}

fn build_usercamera_node_json() -> serde_json::Value {
    json!({
        "FULL_PATH": "/usercamera",
        "ACCESS": 2,
        "CONTENTS": {
            "Pose": build_pose_leaf_json()
        }
    })
}

fn build_avatar_node_json() -> serde_json::Value {
    json!({
        "FULL_PATH": "/avatar",
        "ACCESS": 2,
        "CONTENTS": {
            "change": {
                "FULL_PATH": "/avatar/change",
                "ACCESS": 2,
                "TYPE": "s"
            }
        }
    })
}

pub(crate) fn build_root_tree_json() -> String {
    json!({
        "DESCRIPTION": "Machirun local OSCQuery receiver",
        "FULL_PATH": "/",
        "ACCESS": 0,
        "CONTENTS": {
            "usercamera": build_usercamera_node_json(),
            "avatar": build_avatar_node_json()
        }
    })
    .to_string()
}
