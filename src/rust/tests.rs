//! `toolkit-machirun` Rust クレート（`OSCQuery`・mDNS・共有リレー・共有設定・テレメトリ単一オーナー調停）の単体・結合テスト。

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::fs;
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rosc::{OscBundle, OscMessage, OscPacket, OscType};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};

use crate::osc::mdns::{
    MDNS_DEFAULT_TTL_SECS, MdnsServiceSpec, decode_dns_name, encode_mdns_announcement,
    is_relevant_mdns_query,
};
use crate::osc::oscquery::{
    build_host_info_json, build_root_tree_json, resolve_oscquery_http_response,
};
use crate::{
    OSC_ADDR_CAMERA_POSE, OscBindMode, OscConfig, OscRelayRole, OscRuntimeManager, Pose,
    SharedPoseState, TELEMETRY_PEER_STALE_MS, TelemetryCoordinator, TelemetryOwnerRole,
    TelemetryPeerIdentity, load_shared_osc_config, save_shared_osc_config,
    spawn_osc_listener_with_interval, validate_osc_config,
};

fn create_temp_state_dir(label: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "toolkit_machirun_test_{label}_{}_{}",
        std::process::id(),
        crate::now_unix_ms()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn encode_pose_datagram(x: f32, y: f32, z: f32, ry: f32) -> Vec<u8> {
    rosc::encoder::encode(&OscPacket::Message(OscMessage {
        addr: OSC_ADDR_CAMERA_POSE.to_string(),
        args: vec![
            OscType::Float(x),
            OscType::Float(y),
            OscType::Float(z),
            OscType::Float(0.0),
            OscType::Float(ry),
            OscType::Float(0.0),
        ],
    }))
    .unwrap()
}

#[test]
fn oscquery_http_pure_router_handles_host_info_and_tree() {
    let host_info = build_host_info_json("Machirun-nav-100", 54321);
    let root_tree = build_root_tree_json();

    let (code, _, body) = resolve_oscquery_http_response(
        b"GET /?HOST_INFO HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        &host_info,
        &root_tree,
    );
    assert_eq!(code, 200);
    let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(parsed["OSC_IP"], "127.0.0.1");
    assert_eq!(parsed["OSC_PORT"], 54321);
    assert_eq!(parsed["OSC_TRANSPORT"], "UDP");

    let (code_root, _, body_root) =
        resolve_oscquery_http_response(b"GET / HTTP/1.1\r\n\r\n", &host_info, &root_tree);
    assert_eq!(code_root, 200);
    let tree_json: serde_json::Value = serde_json::from_str(&body_root).unwrap();
    assert_eq!(
        tree_json["CONTENTS"]["usercamera"]["CONTENTS"]["Pose"]["TYPE"],
        "ffffff"
    );
    assert_eq!(tree_json["CONTENTS"]["usercamera"]["ACCESS"], 2);

    let (code_sub, _, _) = resolve_oscquery_http_response(
        b"GET /usercamera/ HTTP/1.1\r\n\r\n",
        &host_info,
        &root_tree,
    );
    assert_eq!(code_sub, 200);

    let (code_404, _, _) =
        resolve_oscquery_http_response(b"GET /unknown HTTP/1.1\r\n\r\n", &host_info, &root_tree);
    assert_eq!(code_404, 404);

    let (code_405, _, _) =
        resolve_oscquery_http_response(b"POST / HTTP/1.1\r\n\r\n", &host_info, &root_tree);
    assert_eq!(code_405, 405);
}

#[test]
fn mdns_announcement_and_query_matching_preserve_loopback_and_resist_pointer_loops() {
    let spec = MdnsServiceSpec::new("navigator", 4242, 51000, 52000);
    let pkt = encode_mdns_announcement(&spec, MDNS_DEFAULT_TTL_SECS);
    assert!(pkt.len() > 64);
    // Header: QR=1, AA=1 (0x8400), ANCOUNT = 9
    assert_eq!(&pkt[2..4], &[0x84, 0x00]);
    assert_eq!(u16::from_be_bytes([pkt[6], pkt[7]]), 9);
    // 末尾 A レコードの RDATA は必ず 127.0.0.1
    assert_eq!(&pkt[pkt.len() - 4..], &[127, 0, 0, 1]);

    let goodbye = encode_mdns_announcement(&spec, 0);
    assert_eq!(u16::from_be_bytes([goodbye[6], goodbye[7]]), 7);

    // `_oscjson._tcp.local` PTR クエリを構築
    let mut query = vec![
        0x00, 0x00, // ID
        0x00, 0x00, // Flags (Query)
        0x00, 0x01, // QDCOUNT = 1
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ];
    for label in ["_oscjson", "_tcp", "local"] {
        query.push(u8::try_from(label.len()).unwrap());
        query.extend_from_slice(label.as_bytes());
    }
    query.push(0);
    query.extend_from_slice(&12u16.to_be_bytes()); // PTR
    query.extend_from_slice(&1u16.to_be_bytes()); // IN
    assert!(is_relevant_mdns_query(&query, &spec));

    // 無関係な `_http._tcp.local` クエリは無視
    let mut unrelated = vec![0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0];
    for label in ["_http", "_tcp", "local"] {
        unrelated.push(u8::try_from(label.len()).unwrap());
        unrelated.extend_from_slice(label.as_bytes());
    }
    unrelated.push(0);
    unrelated.extend_from_slice(&12u16.to_be_bytes());
    unrelated.extend_from_slice(&1u16.to_be_bytes());
    assert!(!is_relevant_mdns_query(&unrelated, &spec));

    // 自己参照圧縮ポインタ（0xC0 0x0C -> offset 12 へ無限ジャンプ）を安全に拒否する
    let malicious = vec![
        0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, // header (12 bytes)
        0xC0, 0x0C, // pointer loop to offset 12
        0x00, 0x0C, 0x00, 0x01,
    ];
    assert!(decode_dns_name(&malicious, 12).is_none());
    assert!(!is_relevant_mdns_query(&malicious, &spec));
}

#[tokio::test]
async fn auto_mode_allocates_distinct_dynamic_ports_even_when_legacy_port_is_occupied() {
    // 外部非対応アプリが固定ポートを排他占有している状況を再現
    let external_occupier = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let occupied_port = external_occupier.local_addr().unwrap().port();

    let cfg = OscConfig {
        mode: OscBindMode::Auto,
        host: "127.0.0.1".to_string(),
        recv_port: occupied_port,
    };

    let poses_a = Arc::new(Mutex::new(Vec::<Pose>::new()));
    let poses_b = Arc::new(Mutex::new(Vec::<Pose>::new()));

    let poses_a_cb = Arc::clone(&poses_a);
    let spawned_a = spawn_osc_listener_with_interval(
        &cfg,
        "app-alpha",
        SharedPoseState::default(),
        Duration::from_millis(1),
        move |pkt| poses_a_cb.lock().unwrap().push(pkt.pose),
        |_| {},
    )
    .await;

    // CI コンテナ等で UDP 5353 マルチキャストバインドが禁止されている環境のみ Manual へフォールバックする
    let Ok(app_a) = spawned_a else {
        return;
    };
    if app_a.initial_role != OscRelayRole::OscQuery {
        app_a.handle.stop().await;
        return;
    }

    let poses_b_cb = Arc::clone(&poses_b);
    let app_b = spawn_osc_listener_with_interval(
        &cfg,
        "app-beta",
        SharedPoseState::default(),
        Duration::from_millis(1),
        move |pkt| poses_b_cb.lock().unwrap().push(pkt.pose),
        |_| {},
    )
    .await
    .unwrap();

    assert_eq!(app_b.initial_role, OscRelayRole::OscQuery);
    assert_ne!(app_a.runtime.bound_port, occupied_port);
    assert_ne!(app_b.runtime.bound_port, occupied_port);
    assert_ne!(app_a.runtime.bound_port, app_b.runtime.bound_port);

    // OSCQuery HTTP サーバーから ?HOST_INFO を実ソケット取得して OSC_PORT 一致を確認
    let http_port_a = app_a.runtime.oscquery_http_port.unwrap();
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, http_port_a))
        .await
        .unwrap();
    stream
        .write_all(b"GET /?HOST_INFO HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        .await
        .unwrap();
    let mut resp_bytes = Vec::new();
    stream.read_to_end(&mut resp_bytes).await.unwrap();
    let resp_str = String::from_utf8(resp_bytes).unwrap();
    let (_, json_body) = resp_str.split_once("\r\n\r\n").unwrap();
    let host_info: serde_json::Value = serde_json::from_str(json_body).unwrap();
    assert_eq!(
        host_info["OSC_PORT"].as_u64(),
        Some(u64::from(app_a.runtime.bound_port))
    );

    // VRChat 送信役から両アプリの動的ポートへ個別に `/usercamera/Pose` を配信
    let vrc_sender = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let datagram = encode_pose_datagram(12.5, 3.0, -45.0, 180.0);
    vrc_sender
        .send_to(&datagram, (Ipv4Addr::LOCALHOST, app_a.runtime.bound_port))
        .await
        .unwrap();
    vrc_sender
        .send_to(&datagram, (Ipv4Addr::LOCALHOST, app_b.runtime.bound_port))
        .await
        .unwrap();

    tokio::time::sleep(Duration::from_millis(60)).await;
    assert_eq!(poses_a.lock().unwrap().len(), 1);
    assert_eq!(poses_b.lock().unwrap().len(), 1);
    assert!((poses_a.lock().unwrap()[0].x - 12.5).abs() < 1e-4);

    app_a.handle.stop().await;
    app_b.handle.stop().await;
    drop(external_occupier);
}

#[tokio::test]
async fn manual_mode_relays_pose_filters_avatar_bundle_and_promotes_follower_on_stop() {
    let probe = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port = probe.local_addr().unwrap().port();
    drop(probe);

    let cfg = OscConfig {
        mode: OscBindMode::Manual,
        host: "127.0.0.1".to_string(),
        recv_port: port,
    };

    let leader_poses = Arc::new(Mutex::new(Vec::<Pose>::new()));
    let follower_poses = Arc::new(Mutex::new(Vec::<Pose>::new()));
    let follower_roles = Arc::new(Mutex::new(Vec::<OscRelayRole>::new()));

    let lp = Arc::clone(&leader_poses);
    let leader = spawn_osc_listener_with_interval(
        &cfg,
        "app-leader",
        SharedPoseState::default(),
        Duration::from_millis(1),
        move |pkt| lp.lock().unwrap().push(pkt.pose),
        |_| {},
    )
    .await
    .unwrap();
    assert_eq!(leader.initial_role, OscRelayRole::Leader);

    let fp = Arc::clone(&follower_poses);
    let fr = Arc::clone(&follower_roles);
    let follower = spawn_osc_listener_with_interval(
        &cfg,
        "app-follower",
        SharedPoseState::default(),
        Duration::from_millis(1),
        move |pkt| fp.lock().unwrap().push(pkt.pose),
        move |role| fr.lock().unwrap().push(role),
    )
    .await
    .unwrap();
    assert_eq!(follower.initial_role, OscRelayRole::Follower);

    // `/avatar/parameters/*` と `/usercamera/Pose` の混在バンドルを送信
    let mixed_bundle = rosc::encoder::encode(&OscPacket::Bundle(OscBundle {
        timetag: (0, 1).into(),
        content: vec![
            OscPacket::Message(OscMessage {
                addr: "/avatar/parameters/Secret".to_string(),
                args: vec![OscType::Int(99)],
            }),
            OscPacket::Message(OscMessage {
                addr: OSC_ADDR_CAMERA_POSE.to_string(),
                args: vec![
                    OscType::Float(1.0),
                    OscType::Float(2.0),
                    OscType::Float(3.0),
                    OscType::Float(0.0),
                    OscType::Float(90.0),
                    OscType::Float(0.0),
                ],
            }),
        ],
    }))
    .unwrap();

    let sender = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    sender
        .send_to(&mixed_bundle, (Ipv4Addr::LOCALHOST, port))
        .await
        .unwrap();

    tokio::time::sleep(Duration::from_millis(60)).await;
    assert_eq!(leader_poses.lock().unwrap().len(), 1);
    assert_eq!(follower_poses.lock().unwrap().len(), 1);

    // Leader を停止すると Follower が Yield を受けて新 Leader に昇格する
    leader.handle.stop().await;
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert!(
        follower_roles
            .lock()
            .unwrap()
            .contains(&OscRelayRole::Leader)
    );

    // 昇格後も同一ポートへの送信を受信できる
    let second_pose = encode_pose_datagram(8.0, 9.0, 10.0, 270.0);
    sender
        .send_to(&second_pose, (Ipv4Addr::LOCALHOST, port))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(60)).await;
    assert_eq!(follower_poses.lock().unwrap().len(), 2);

    follower.handle.stop().await;
}

#[test]
fn shared_osc_config_persists_and_rejects_non_loopback() {
    let dir = create_temp_state_dir("osc_cfg");
    let dir_str = dir.to_str().unwrap();

    assert_eq!(load_shared_osc_config(Some(dir_str)), OscConfig::default());

    let custom = OscConfig {
        mode: OscBindMode::Manual,
        host: "localhost".to_string(),
        recv_port: 9015,
    };
    let saved = save_shared_osc_config(&custom, Some(dir_str)).unwrap();
    assert_eq!(saved.host, "127.0.0.1");
    assert_eq!(saved.mode, OscBindMode::Manual);
    assert_eq!(saved.recv_port, 9015);
    assert_eq!(load_shared_osc_config(Some(dir_str)), saved);

    assert!(
        validate_osc_config(OscConfig {
            mode: OscBindMode::Manual,
            host: "0.0.0.0".to_string(),
            recv_port: 9001,
        })
        .is_err()
    );
    assert!(
        validate_osc_config(OscConfig {
            mode: OscBindMode::Manual,
            host: "127.0.0.1".to_string(),
            recv_port: 0,
        })
        .is_err()
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn telemetry_coordinator_enforces_single_owner_sticky_retention_and_failover() {
    let dir = create_temp_state_dir("telemetry_coord");
    let dir_str = dir.to_str().unwrap();

    let mut coord_a = TelemetryCoordinator::with_pid(
        TelemetryPeerIdentity {
            app_id: "app-driver".to_string(),
            display_name: "App Driver".to_string(),
        },
        1001,
        Some(dir_str),
    )
    .unwrap();
    let mut coord_b = TelemetryCoordinator::with_pid(
        TelemetryPeerIdentity {
            app_id: "app-navigator".to_string(),
            display_name: "App Navigator".to_string(),
        },
        1002,
        Some(dir_str),
    )
    .unwrap();

    // 両方未同意時は Disabled
    let s0 = coord_a.sync_at(false, 1_000);
    assert_eq!(s0.role, TelemetryOwnerRole::Disabled);
    assert_eq!(s0.active_peer_count, 0);

    // App A が先に有効化 -> Owner
    let sa1 = coord_a.sync_at(true, 2_000);
    assert_eq!(sa1.role, TelemetryOwnerRole::Owner);
    assert_eq!(sa1.owner_app_id.as_deref(), Some("app-driver"));
    assert_eq!(sa1.active_peer_count, 1);

    // App B が後から有効化 -> Standby（App A がスティッキー維持）
    let sb1 = coord_b.sync_at(true, 2_500);
    assert_eq!(sb1.role, TelemetryOwnerRole::Standby);
    assert_eq!(sb1.owner_app_id.as_deref(), Some("app-driver"));
    assert_eq!(sb1.owner_display_name.as_deref(), Some("App Driver"));
    assert_eq!(sb1.active_peer_count, 2);

    // ハートビート継続中はオーナーが奪われない
    let sa2 = coord_a.sync_at(true, 4_000);
    let sb2 = coord_b.sync_at(true, 4_200);
    assert_eq!(sa2.role, TelemetryOwnerRole::Owner);
    assert_eq!(sb2.role, TelemetryOwnerRole::Standby);

    // App A がオプトイン解除 -> App B が即座に Owner へ自動昇格
    let sa_off = coord_a.sync_at(false, 5_000);
    assert_eq!(sa_off.role, TelemetryOwnerRole::Disabled);
    let sb_promoted = coord_b.sync_at(true, 5_100);
    assert_eq!(sb_promoted.role, TelemetryOwnerRole::Owner);
    assert_eq!(sb_promoted.owner_app_id.as_deref(), Some("app-navigator"));
    assert_eq!(sb_promoted.active_peer_count, 1);

    // App A が再参加 -> 現職 App B がスティッキー維持し App A は Standby
    let sa_rejoin = coord_a.sync_at(true, 6_000);
    assert_eq!(sa_rejoin.role, TelemetryOwnerRole::Standby);
    assert_eq!(sa_rejoin.owner_app_id.as_deref(), Some("app-navigator"));

    // App B がクラッシュ想定で TTL 超過 -> App A が自動引き継ぎ
    let after_stale = 6_000 + TELEMETRY_PEER_STALE_MS + 500;
    let sa_failover = coord_a.sync_at(true, after_stale);
    assert_eq!(sa_failover.role, TelemetryOwnerRole::Owner);
    assert_eq!(sa_failover.owner_app_id.as_deref(), Some("app-driver"));
    assert_eq!(sa_failover.active_peer_count, 1);

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn osc_runtime_manager_guards_sessions_persists_config_and_tracks_latest_pose() {
    let dir = create_temp_state_dir("osc_mgr");
    let dir_str = dir.to_str().unwrap().to_string();

    let probe_a = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port_a = probe_a.local_addr().unwrap().port();
    drop(probe_a);

    let probe_b = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port_b = probe_b.local_addr().unwrap().port();
    drop(probe_b);

    let manager = OscRuntimeManager::new("test-beluga", Some(dir_str.clone()));
    assert_eq!(manager.role(), OscRelayRole::Stopped);
    assert!(manager.runtime_info().is_none());

    let cfg_a = OscConfig {
        mode: OscBindMode::Manual,
        host: "127.0.0.1".to_string(),
        recv_port: port_a,
    };
    let received_count = Arc::new(Mutex::new(0usize));
    let count_cb = Arc::clone(&received_count);
    let (role_a, rt_a) = manager
        .start_with_interval(
            &cfg_a,
            true,
            Duration::from_millis(1),
            move |_| {
                *count_cb.lock().unwrap() += 1;
            },
            |_| {},
        )
        .await
        .unwrap();
    assert_eq!(role_a, OscRelayRole::Leader);
    assert_eq!(rt_a.bound_port, port_a);
    assert_eq!(manager.session_id(), 1);
    assert_eq!(load_shared_osc_config(Some(&dir_str)).recv_port, port_a);

    // 不正な設定での再起動要求はエラーを返し、既存セッションを破壊しない
    let bad_cfg = OscConfig {
        mode: OscBindMode::Manual,
        host: "0.0.0.0".to_string(),
        recv_port: port_b,
    };
    assert!(manager.start(&bad_cfg, true, |_| {}, |_| {}).await.is_err());
    assert_eq!(manager.session_id(), 1);
    assert_eq!(manager.role(), OscRelayRole::Leader);

    // 新しいポートへの再起動で世代番号が進み、新ポートでポーズを受信できる
    let cfg_b = OscConfig {
        mode: OscBindMode::Manual,
        host: "127.0.0.1".to_string(),
        recv_port: port_b,
    };
    let count_cb_b = Arc::clone(&received_count);
    let (role_b, rt_b) = manager
        .start_with_interval(
            &cfg_b,
            true,
            Duration::from_millis(1),
            move |_| {
                *count_cb_b.lock().unwrap() += 1;
            },
            |_| {},
        )
        .await
        .unwrap();
    assert_eq!(role_b, OscRelayRole::Leader);
    assert_eq!(rt_b.bound_port, port_b);
    assert_eq!(manager.session_id(), 2);

    let sender = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let datagram = encode_pose_datagram(3.5, 1.2, -9.0, 45.0);
    sender
        .send_to(&datagram, (Ipv4Addr::LOCALHOST, port_b))
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;

    let latest = manager.latest_pose_packet().unwrap();
    assert!((latest.pose.x - 3.5).abs() < 1e-4);
    assert_eq!(*received_count.lock().unwrap(), 1);

    manager.stop().await;
    assert_eq!(manager.role(), OscRelayRole::Stopped);
    assert!(manager.runtime_info().is_none());

    let _ = fs::remove_dir_all(&dir);
}
