//! `toolkit-machirun` Rust クレート（`OSCQuery`・mDNS・共有リレー・共有設定・テレメトリ単一オーナー調停）の単体・結合テスト。

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::HashSet;
use std::fs;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rosc::{OscBundle, OscMessage, OscPacket, OscType};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};

use crate::osc::mdns::{
    MDNS_DEFAULT_TTL_SECS, MDNS_MULTICAST_IPV4, MDNS_PORT, MdnsServiceSpec, SERVICE_DNS_SD_META,
    SERVICE_OSC_UDP, SERVICE_OSCJSON, classify_mdns_query, decode_dns_name,
    encode_mdns_announcement_packets, encode_mdns_host_a_packet, encode_mdns_instance_packet,
    encode_mdns_meta_packet,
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

async fn wait_for_condition<F>(timeout: Duration, mut predicate: F) -> bool
where
    F: FnMut() -> bool,
{
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if predicate() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    predicate()
}

#[derive(Debug, PartialEq, Eq)]
struct DecodedDnsRecord {
    name: String,
    rtype: u16,
    rclass: u16,
    ttl: u32,
    rdata: Vec<u8>,
}

fn parse_dns_records(packet: &[u8]) -> (u16, Vec<DecodedDnsRecord>, Vec<DecodedDnsRecord>) {
    assert!(packet.len() >= 12);
    let flags = u16::from_be_bytes([packet[2], packet[3]]);
    let qdcount = u16::from_be_bytes([packet[4], packet[5]]);
    let ancount = usize::from(u16::from_be_bytes([packet[6], packet[7]]));
    let nscount = u16::from_be_bytes([packet[8], packet[9]]);
    let arcount = usize::from(u16::from_be_bytes([packet[10], packet[11]]));
    assert_eq!(qdcount, 0);
    assert_eq!(nscount, 0);

    let mut offset = 12usize;
    let mut decode_n = |count: usize| -> Vec<DecodedDnsRecord> {
        let mut out = Vec::with_capacity(count);
        for _ in 0..count {
            let (name, after_name) = decode_dns_name(packet, offset).unwrap();
            let rtype = u16::from_be_bytes([packet[after_name], packet[after_name + 1]]);
            let rclass = u16::from_be_bytes([packet[after_name + 2], packet[after_name + 3]]);
            let ttl = u32::from_be_bytes([
                packet[after_name + 4],
                packet[after_name + 5],
                packet[after_name + 6],
                packet[after_name + 7],
            ]);
            let rdlen = usize::from(u16::from_be_bytes([
                packet[after_name + 8],
                packet[after_name + 9],
            ]));
            let rdata_start = after_name + 10;
            let rdata_end = rdata_start + rdlen;
            let rdata = packet[rdata_start..rdata_end].to_vec();
            offset = rdata_end;
            out.push(DecodedDnsRecord {
                name,
                rtype,
                rclass,
                ttl,
                rdata,
            });
        }
        out
    };

    let answers = decode_n(ancount);
    let additionals = decode_n(arcount);
    assert_eq!(offset, packet.len());
    (flags, answers, additionals)
}

fn build_mdns_query_packet(qname: &str, qtype: u16, unicast_response: bool) -> Vec<u8> {
    let mut pkt = vec![
        0x00, 0x00, // ID
        0x00, 0x00, // Flags (Standard Query)
        0x00, 0x01, // QDCOUNT = 1
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ];
    for label in qname.trim_end_matches('.').split('.') {
        pkt.push(u8::try_from(label.len()).unwrap());
        pkt.extend_from_slice(label.as_bytes());
    }
    pkt.push(0);
    pkt.extend_from_slice(&qtype.to_be_bytes());
    let qclass: u16 = if unicast_response { 0x8001 } else { 0x0001 };
    pkt.extend_from_slice(&qclass.to_be_bytes());
    pkt
}

fn collect_unique_full_paths(node: &serde_json::Value, visited: &mut HashSet<String>) {
    let full_path = node["FULL_PATH"].as_str().unwrap().to_string();
    assert!(
        visited.insert(full_path.clone()),
        "重複する FULL_PATH が検出されました: {full_path}"
    );
    if let Some(contents) = node.get("CONTENTS").and_then(serde_json::Value::as_object) {
        for child in contents.values() {
            collect_unique_full_paths(child, visited);
        }
    }
}

#[test]
fn oscquery_http_pure_router_handles_host_info_attributes_and_unique_tree() {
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
    assert_eq!(parsed["EXTENSIONS"]["VALUE"], true);
    assert_eq!(parsed["EXTENSIONS"]["DESCRIPTION"], true);

    // absolute-form HTTP リクエストでも HOST_INFO / ルート解決が可能
    let (code_abs, _, _) = resolve_oscquery_http_response(
        b"GET http://127.0.0.1:19999/?HOST_INFO HTTP/1.1\r\n\r\n",
        &host_info,
        &root_tree,
    );
    assert_eq!(code_abs, 200);

    let (code_root, _, body_root) =
        resolve_oscquery_http_response(b"GET / HTTP/1.1\r\n\r\n", &host_info, &root_tree);
    assert_eq!(code_root, 200);
    let tree_json: serde_json::Value = serde_json::from_str(&body_root).unwrap();
    let pose_node = &tree_json["CONTENTS"]["usercamera"]["CONTENTS"]["Pose"];
    assert_eq!(pose_node["TYPE"], "ffffff");
    assert_eq!(pose_node["ACCESS"], 2);
    assert_eq!(pose_node["VALUE"].as_array().unwrap().len(), 6);
    assert_eq!(tree_json["CONTENTS"]["usercamera"]["ACCESS"], 2);

    // vrc-oscquery-lib の RebuildLookup と同様に全ノードの FULL_PATH が一意であることを検証
    let mut visited_paths = HashSet::new();
    collect_unique_full_paths(&tree_json, &mut visited_paths);
    assert!(visited_paths.contains("/"));
    assert!(visited_paths.contains("/usercamera"));
    assert!(visited_paths.contains("/usercamera/Pose"));
    assert!(visited_paths.contains("/usercamera/Mode"));
    assert!(visited_paths.contains("/avatar"));
    assert!(visited_paths.contains("/avatar/change"));

    // 個別ノードおよび単一属性クエリの検証
    let (code_sub, _, _) = resolve_oscquery_http_response(
        b"GET /usercamera/ HTTP/1.1\r\n\r\n",
        &host_info,
        &root_tree,
    );
    assert_eq!(code_sub, 200);

    let (code_attr, _, body_attr) = resolve_oscquery_http_response(
        b"GET /usercamera/Pose?TYPE HTTP/1.1\r\n\r\n",
        &host_info,
        &root_tree,
    );
    assert_eq!(code_attr, 200);
    let attr_json: serde_json::Value = serde_json::from_str(&body_attr).unwrap();
    assert_eq!(attr_json["TYPE"], "ffffff");

    let (code_no_attr, _, _) = resolve_oscquery_http_response(
        b"GET /usercamera?RANGE HTTP/1.1\r\n\r\n",
        &host_info,
        &root_tree,
    );
    assert_eq!(code_no_attr, 204);

    let (code_404, _, _) =
        resolve_oscquery_http_response(b"GET /unknown HTTP/1.1\r\n\r\n", &host_info, &root_tree);
    assert_eq!(code_404, 404);

    let (code_405, _, _) =
        resolve_oscquery_http_response(b"POST / HTTP/1.1\r\n\r\n", &host_info, &root_tree);
    assert_eq!(code_405, 405);
}

fn assert_vrchat_compatible_service_packet(
    pkt: &[u8],
    spec: &MdnsServiceSpec,
    expected_service: &str,
    expected_port: u16,
    expected_ttl: u32,
) {
    let (flags, answers, additionals) = parse_dns_records(pkt);
    assert_eq!(flags, 0x8400);
    // VRChat MeaModDiscovery 互換: Answers は PTR 1 件のみ、AdditionalRecords に SRV + TXT + A(127.0.0.1)
    assert_eq!(answers.len(), 1);
    assert_eq!(additionals.len(), 3);

    assert_eq!(answers[0].rtype, 12);
    assert_eq!(answers[0].name, expected_service);
    assert_eq!(answers[0].ttl, expected_ttl);
    let (ptr_target, _) = decode_dns_name(&answers[0].rdata, 0).unwrap();

    let srv = &additionals[0];
    assert_eq!(srv.rtype, 33);
    assert_eq!(srv.name, ptr_target);
    assert_eq!(srv.ttl, expected_ttl);
    let (first_label, rest_service) = srv.name.split_once('.').unwrap();
    assert_eq!(first_label, spec.service_name);
    assert_eq!(rest_service, expected_service);
    assert_eq!(
        u16::from_be_bytes([srv.rdata[4], srv.rdata[5]]),
        expected_port
    );
    let (srv_target_host, _) = decode_dns_name(&srv.rdata, 6).unwrap();
    assert_eq!(srv_target_host, spec.host_fqdn);

    assert_eq!(additionals[1].rtype, 16);
    assert_eq!(additionals[1].name, ptr_target);
    assert_eq!(additionals[1].ttl, expected_ttl);

    assert_eq!(additionals[2].rtype, 1);
    assert_eq!(additionals[2].name, spec.host_fqdn);
    assert_eq!(additionals[2].ttl, expected_ttl);
    assert_eq!(additionals[2].rdata, vec![127, 0, 0, 1]);
}

#[test]
fn mdns_packets_place_ptr_in_answers_and_srv_txt_a_in_additionals_for_vrchat_discovery() {
    let spec = MdnsServiceSpec::new("com.ankred.machirun_driver", 4242, 51000, 52000);
    assert!(!spec.service_name.contains('.'));
    assert!(!spec.host_fqdn.contains('_'));

    let [oscjson_pkt, osc_udp_pkt] = encode_mdns_announcement_packets(&spec, MDNS_DEFAULT_TTL_SECS);
    assert_vrchat_compatible_service_packet(
        &oscjson_pkt,
        &spec,
        SERVICE_OSCJSON,
        51000,
        MDNS_DEFAULT_TTL_SECS,
    );
    assert_vrchat_compatible_service_packet(
        &osc_udp_pkt,
        &spec,
        SERVICE_OSC_UDP,
        52000,
        MDNS_DEFAULT_TTL_SECS,
    );

    // Goodbye (TTL = 0) でも Answers の PTR と AdditionalRecords の SRV 双方の TTL が 0 になること
    let [bye_json, bye_udp] = encode_mdns_announcement_packets(&spec, 0);
    assert_vrchat_compatible_service_packet(&bye_json, &spec, SERVICE_OSCJSON, 51000, 0);
    assert_vrchat_compatible_service_packet(&bye_udp, &spec, SERVICE_OSC_UDP, 52000, 0);

    // 直接照会（SRV/TXT インスタンス・ホスト A・DNS-SD メタ）パケットの構造検証
    let (_, inst_ans, inst_add) = parse_dns_records(&encode_mdns_instance_packet(
        &spec.oscjson_instance_fqdn(),
        &spec.host_fqdn,
        spec.http_port,
        MDNS_DEFAULT_TTL_SECS,
    ));
    assert_eq!(inst_ans.len(), 2);
    assert_eq!(inst_add.len(), 1);
    assert_eq!(inst_add[0].rdata, vec![127, 0, 0, 1]);

    let (_, host_ans, host_add) = parse_dns_records(&encode_mdns_host_a_packet(
        &spec.host_fqdn,
        MDNS_DEFAULT_TTL_SECS,
    ));
    assert_eq!(host_ans.len(), 1);
    assert_eq!(host_add.len(), 0);
    assert_eq!(host_ans[0].rdata, vec![127, 0, 0, 1]);

    let (_, meta_ans, _) = parse_dns_records(&encode_mdns_meta_packet(MDNS_DEFAULT_TTL_SECS));
    assert_eq!(meta_ans.len(), 2);
}

#[test]
fn mdns_query_classifier_distinguishes_services_qu_bit_and_rejects_pointer_loops() {
    let spec = MdnsServiceSpec::new("navigator", 4242, 51000, 52000);

    let q_oscjson = build_mdns_query_packet(SERVICE_OSCJSON, 12, true);
    let i_oscjson = classify_mdns_query(&q_oscjson, &spec);
    assert!(i_oscjson.has_oscjson_service());
    assert!(!i_oscjson.has_osc_udp_service());
    assert!(i_oscjson.unicast_requested);
    assert!(i_oscjson.is_any());

    let q_osc_udp = build_mdns_query_packet(SERVICE_OSC_UDP, 12, false);
    let i_osc_udp = classify_mdns_query(&q_osc_udp, &spec);
    assert!(!i_osc_udp.has_oscjson_service());
    assert!(i_osc_udp.has_osc_udp_service());
    assert!(!i_osc_udp.unicast_requested);

    let q_host = build_mdns_query_packet(&spec.host_fqdn, 1, true);
    assert!(classify_mdns_query(&q_host, &spec).has_host_a());

    let q_meta = build_mdns_query_packet(SERVICE_DNS_SD_META, 12, false);
    assert!(classify_mdns_query(&q_meta, &spec).has_dns_sd_meta());

    // 無関係な `_http._tcp.local` や IPv6 AAAA (28) のみの照会は反応しない
    let unrelated = build_mdns_query_packet("_http._tcp.local", 12, false);
    assert!(!classify_mdns_query(&unrelated, &spec).is_any());
    let ipv6_only = build_mdns_query_packet(&spec.host_fqdn, 28, false);
    assert!(!classify_mdns_query(&ipv6_only, &spec).is_any());

    // 自己参照圧縮ポインタ（0xC0 0x0C -> offset 12 へ無限ジャンプ）を安全に拒否する
    let malicious = vec![
        0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, // header (12 bytes)
        0xC0, 0x0C, // pointer loop to offset 12
        0x00, 0x0C, 0x00, 0x01,
    ];
    assert!(decode_dns_name(&malicious, 12).is_none());
    assert!(!classify_mdns_query(&malicious, &spec).is_any());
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

    assert!(
        wait_for_condition(Duration::from_millis(1_000), || {
            poses_a.lock().unwrap().len() == 1 && poses_b.lock().unwrap().len() == 1
        })
        .await
    );
    assert!((poses_a.lock().unwrap()[0].x - 12.5).abs() < 1e-4);

    app_a.handle.stop().await;
    app_b.handle.stop().await;
    drop(external_occupier);
}

async fn discover_vrchat_services_back_to_back(
    expected_http_port: u16,
    expected_udp_port: u16,
) -> (Option<u16>, Option<u16>) {
    let local_ifaces = crate::osc::mdns::discover_local_ipv4_interfaces();
    let bind_ip = local_ifaces.first().copied().unwrap_or(Ipv4Addr::LOCALHOST);
    let querier = UdpSocket::bind((bind_ip, 0)).await.unwrap();
    let target = if bind_ip.is_loopback() {
        SocketAddrV4::new(Ipv4Addr::LOCALHOST, MDNS_PORT)
    } else {
        let sock_ref = socket2::SockRef::from(&querier);
        let _ = sock_ref.set_multicast_loop_v4(true);
        let _ = sock_ref.set_multicast_if_v4(&bind_ip);
        SocketAddrV4::new(MDNS_MULTICAST_IPV4, MDNS_PORT)
    };

    // VRChat の RefreshServices() と同様に `_osc._udp.local` と `_oscjson._tcp.local` を待機なしで連続送信する。
    let q_udp = build_mdns_query_packet(SERVICE_OSC_UDP, 12, true);
    let q_json = build_mdns_query_packet(SERVICE_OSCJSON, 12, true);
    querier.send_to(&q_udp, target).await.unwrap();
    querier.send_to(&q_json, target).await.unwrap();

    let mut discovered_http_port = None;
    let mut discovered_udp_port = None;
    let deadline = Instant::now() + Duration::from_millis(800);
    let mut buf = [0u8; 2048];

    while Instant::now() < deadline
        && (discovered_http_port.is_none() || discovered_udp_port.is_none())
    {
        let Ok(Ok((len, _))) =
            tokio::time::timeout(Duration::from_millis(100), querier.recv_from(&mut buf)).await
        else {
            continue;
        };
        if len < 12 {
            continue;
        }
        let qdcount = u16::from_be_bytes([buf[4], buf[5]]);
        let ancount = usize::from(u16::from_be_bytes([buf[6], buf[7]]));
        let nscount = u16::from_be_bytes([buf[8], buf[9]]);
        let arcount = usize::from(u16::from_be_bytes([buf[10], buf[11]]));
        if qdcount != 0 || nscount != 0 || ancount != 1 || arcount < 2 {
            continue;
        }
        let (_, answers, additionals) = parse_dns_records(&buf[..len]);
        let srv = &additionals[0];
        if srv.rtype != 33 || srv.rdata.len() < 7 {
            continue;
        }
        let port = u16::from_be_bytes([srv.rdata[4], srv.rdata[5]]);
        let a_rec = additionals.iter().find(|r| r.rtype == 1).unwrap();
        assert_eq!(a_rec.rdata, vec![127, 0, 0, 1]);

        if answers[0].name == SERVICE_OSCJSON && port == expected_http_port {
            discovered_http_port = Some(port);
        } else if answers[0].name == SERVICE_OSC_UDP && port == expected_udp_port {
            discovered_udp_port = Some(port);
        }
    }

    (discovered_http_port, discovered_udp_port)
}

#[tokio::test]
async fn auto_mode_responds_to_back_to_back_vrchat_mdns_queries_without_cooldown_drop() {
    let cfg = OscConfig::default();
    let received = Arc::new(Mutex::new(Vec::<Pose>::new()));
    let received_cb = Arc::clone(&received);

    let Ok(spawned) = spawn_osc_listener_with_interval(
        &cfg,
        "driver-e2e",
        SharedPoseState::default(),
        Duration::from_millis(1),
        move |pkt| received_cb.lock().unwrap().push(pkt.pose),
        |_| {},
    )
    .await
    else {
        return;
    };
    if spawned.initial_role != OscRelayRole::OscQuery {
        spawned.handle.stop().await;
        return;
    }

    let expected_http_port = spawned.runtime.oscquery_http_port.unwrap();
    let expected_udp_port = spawned.runtime.bound_port;

    let (discovered_http_port, discovered_udp_port) =
        discover_vrchat_services_back_to_back(expected_http_port, expected_udp_port).await;
    assert_eq!(discovered_http_port, Some(expected_http_port));
    assert_eq!(discovered_udp_port, Some(expected_udp_port));

    // mDNS で発見した HTTP ポートから HOST_INFO を取得し、その OSC_PORT へ `/usercamera/Pose` を送信して受信検証
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, expected_http_port))
        .await
        .unwrap();
    stream
        .write_all(b"GET /?HOST_INFO HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        .await
        .unwrap();
    let mut raw_http = Vec::new();
    stream.read_to_end(&mut raw_http).await.unwrap();
    let http_str = String::from_utf8(raw_http).unwrap();
    assert!(
        http_str
            .to_ascii_lowercase()
            .contains("access-control-allow-origin: *")
    );
    let (_, body) = http_str.split_once("\r\n\r\n").unwrap();
    let info: serde_json::Value = serde_json::from_str(body).unwrap();
    let target_osc_port = u16::try_from(info["OSC_PORT"].as_u64().unwrap()).unwrap();

    let vrc_sender = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let pose_bytes = encode_pose_datagram(-32.0, 1.65, 108.25, 45.0);
    vrc_sender
        .send_to(&pose_bytes, (Ipv4Addr::LOCALHOST, target_osc_port))
        .await
        .unwrap();

    assert!(
        wait_for_condition(Duration::from_millis(1_000), || {
            received.lock().unwrap().len() == 1
        })
        .await
    );
    let poses_snapshot = received.lock().unwrap().clone();
    assert_eq!(poses_snapshot.len(), 1);
    assert!((poses_snapshot[0].x - (-32.0)).abs() < 1e-4);
    assert!((poses_snapshot[0].z - 108.25).abs() < 1e-4);

    spawned.handle.stop().await;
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

    assert!(
        wait_for_condition(Duration::from_millis(1_000), || {
            leader_poses.lock().unwrap().len() == 1 && follower_poses.lock().unwrap().len() == 1
        })
        .await
    );
    assert_eq!(leader_poses.lock().unwrap().len(), 1);
    assert_eq!(follower_poses.lock().unwrap().len(), 1);

    // Leader を停止すると Follower が Yield を受けて新 Leader に昇格する
    leader.handle.stop().await;
    assert!(
        wait_for_condition(Duration::from_millis(1_500), || {
            follower_roles
                .lock()
                .unwrap()
                .contains(&OscRelayRole::Leader)
        })
        .await
    );

    // 昇格後も同一ポートへの送信を受信できる
    let second_pose = encode_pose_datagram(8.0, 9.0, 10.0, 270.0);
    sender
        .send_to(&second_pose, (Ipv4Addr::LOCALHOST, port))
        .await
        .unwrap();
    assert!(
        wait_for_condition(Duration::from_millis(1_000), || {
            follower_poses.lock().unwrap().len() == 2
        })
        .await
    );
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

    let manager = OscRuntimeManager::new("app-manager", Some(dir_str.clone()));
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
    let wait_deadline = Instant::now() + Duration::from_millis(600);
    while manager.latest_pose_packet().is_none() && Instant::now() < wait_deadline {
        sender
            .send_to(&datagram, (Ipv4Addr::LOCALHOST, port_b))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(15)).await;
    }

    let latest = manager.latest_pose_packet().unwrap();
    assert!((latest.pose.x - 3.5).abs() < 1e-4);
    assert!(*received_count.lock().unwrap() >= 1);

    manager.stop().await;
    assert_eq!(manager.role(), OscRelayRole::Stopped);
    assert!(manager.runtime_info().is_none());

    let _ = fs::remove_dir_all(&dir);
}
