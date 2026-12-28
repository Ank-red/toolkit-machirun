//! RFC 6762 準拠の軽量ローカル mDNS アナウンサおよびクエリ応答モジュール。
//!
//! - `_oscjson._tcp.local.`（`OSCQuery` HTTP ポート）および `_osc._udp.local.`（OSC UDP ポート）を通知
//! - A レコードは常にループバック `127.0.0.1` のみを返し、ホストの LAN IP を外部へ広告しない
//! - IP マルチキャスト TTL を `1` に制限し、停止時は `TTL = 0`（Goodbye）を送出して登録解除する

use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::time::{Duration, Instant};

use socket2::{Domain, Protocol, SockAddr, Socket, Type};
use tokio::net::UdpSocket;
use tokio::sync::watch;
use tokio::task::JoinHandle;

use super::OscRelayError;

/// mDNS IPv4 マルチキャストグループ（`224.0.0.251`）。
pub(crate) const MDNS_MULTICAST_IPV4: Ipv4Addr = Ipv4Addr::new(224, 0, 0, 251);

/// mDNS 標準 UDP ポート（`5353`）。
pub(crate) const MDNS_PORT: u16 = 5353;

/// 通常広告時の DNS レコード TTL [秒]。
pub(crate) const MDNS_DEFAULT_TTL_SECS: u32 = 120;

const SERVICE_OSCJSON: &str = "_oscjson._tcp.local";
const SERVICE_OSC_UDP: &str = "_osc._udp.local";
const SERVICE_DNS_SD_META: &str = "_services._dns-sd._udp.local";

const DNS_FLAG_RESPONSE_AUTH: u16 = 0x8400;
const DNS_CLASS_IN: u16 = 1;
const DNS_TYPE_A: u16 = 1;
const DNS_TYPE_PTR: u16 = 12;
const DNS_TYPE_TXT: u16 = 16;
const DNS_TYPE_SRV: u16 = 33;
const DNS_TYPE_ANY: u16 = 255;

const MAX_QUESTIONS_TO_SCAN: usize = 32;
const MAX_LABEL_JUMPS: usize = 16;
const PERIODIC_ANNOUNCE_INTERVAL: Duration = Duration::from_secs(15);
const MIN_QUERY_REPLY_GAP: Duration = Duration::from_millis(100);

/// mDNS でローカル通知する `OSCQuery` / OSC サービスの仕様。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MdnsServiceSpec {
    /// サービスインスタンス名（例: `"Machirun-machirun-navigator-1234"`）。
    pub service_name: String,
    /// `.local` 付き仮想ループバックホスト名（例: `"machirun-1234.local"`）。
    pub host_fqdn: String,
    /// ループバック `OSCQuery` HTTP ポート。
    pub http_port: u16,
    /// ループバック OSC UDP 受信ポート。
    pub osc_udp_port: u16,
}

impl MdnsServiceSpec {
    /// アプリ識別子・PID・割当済みポートから安全なサービス仕様を構築する。
    pub(crate) fn new(safe_app_id: &str, pid: u32, http_port: u16, osc_udp_port: u16) -> Self {
        let short_id: String = safe_app_id.chars().take(36).collect();
        Self {
            service_name: format!("Machirun-{short_id}-{pid}"),
            host_fqdn: format!("machirun-{short_id}-{pid}.local"),
            http_port,
            osc_udp_port,
        }
    }

    pub(crate) fn oscjson_instance_fqdn(&self) -> String {
        format!("{}.{SERVICE_OSCJSON}", self.service_name)
    }

    pub(crate) fn osc_udp_instance_fqdn(&self) -> String {
        format!("{}.{SERVICE_OSC_UDP}", self.service_name)
    }
}

/// mDNS アナウンス（または `ttl_secs == 0` の Goodbye）DNS パケットを符号化する。
pub(crate) fn encode_mdns_announcement(spec: &MdnsServiceSpec, ttl_secs: u32) -> Vec<u8> {
    let oscjson_inst = spec.oscjson_instance_fqdn();
    let osc_udp_inst = spec.osc_udp_instance_fqdn();

    let mut records: Vec<Vec<u8>> = Vec::with_capacity(9);
    if ttl_secs > 0 {
        records.push(encode_ptr_record(
            SERVICE_DNS_SD_META,
            SERVICE_OSCJSON,
            ttl_secs,
        ));
        records.push(encode_ptr_record(
            SERVICE_DNS_SD_META,
            SERVICE_OSC_UDP,
            ttl_secs,
        ));
    }
    records.push(encode_ptr_record(SERVICE_OSCJSON, &oscjson_inst, ttl_secs));
    records.push(encode_srv_record(
        &oscjson_inst,
        spec.http_port,
        &spec.host_fqdn,
        ttl_secs,
    ));
    records.push(encode_txt_record(&oscjson_inst, "txtvers=1", ttl_secs));

    records.push(encode_ptr_record(SERVICE_OSC_UDP, &osc_udp_inst, ttl_secs));
    records.push(encode_srv_record(
        &osc_udp_inst,
        spec.osc_udp_port,
        &spec.host_fqdn,
        ttl_secs,
    ));
    records.push(encode_txt_record(&osc_udp_inst, "txtvers=1", ttl_secs));
    records.push(encode_a_record(
        &spec.host_fqdn,
        Ipv4Addr::LOCALHOST,
        ttl_secs,
    ));

    let ancount = u16::try_from(records.len()).unwrap_or(0);
    let mut packet = Vec::with_capacity(512);
    packet.extend_from_slice(&0u16.to_be_bytes()); // ID = 0
    packet.extend_from_slice(&DNS_FLAG_RESPONSE_AUTH.to_be_bytes());
    packet.extend_from_slice(&0u16.to_be_bytes()); // QDCOUNT = 0
    packet.extend_from_slice(&ancount.to_be_bytes());
    packet.extend_from_slice(&0u16.to_be_bytes()); // NSCOUNT = 0
    packet.extend_from_slice(&0u16.to_be_bytes()); // ARCOUNT = 0
    for rec in records {
        packet.extend_from_slice(&rec);
    }
    packet
}

/// 受信した mDNS パケットが自サービスに関連するクエリかどうかを判定する。
pub(crate) fn is_relevant_mdns_query(packet: &[u8], spec: &MdnsServiceSpec) -> bool {
    if packet.len() < 12 {
        return false;
    }
    let flags = u16::from_be_bytes([packet[2], packet[3]]);
    if (flags & 0x8000) != 0 {
        return false;
    }
    let qdcount = usize::from(u16::from_be_bytes([packet[4], packet[5]]));
    if qdcount == 0 {
        return false;
    }

    let oscjson_inst = spec.oscjson_instance_fqdn();
    let osc_udp_inst = spec.osc_udp_instance_fqdn();
    let mut offset = 12usize;

    for _ in 0..qdcount.min(MAX_QUESTIONS_TO_SCAN) {
        let Some((qname, next_offset)) = decode_dns_name(packet, offset) else {
            return false;
        };
        if next_offset + 4 > packet.len() {
            return false;
        }
        let qtype = u16::from_be_bytes([packet[next_offset], packet[next_offset + 1]]);
        offset = next_offset + 4;

        let type_matches = matches!(
            qtype,
            DNS_TYPE_PTR | DNS_TYPE_SRV | DNS_TYPE_TXT | DNS_TYPE_A | DNS_TYPE_ANY
        );
        if !type_matches {
            continue;
        }
        let normalized = qname.trim_end_matches('.');
        if normalized.eq_ignore_ascii_case(SERVICE_OSCJSON)
            || normalized.eq_ignore_ascii_case(SERVICE_OSC_UDP)
            || normalized.eq_ignore_ascii_case(SERVICE_DNS_SD_META)
            || normalized.eq_ignore_ascii_case(&oscjson_inst)
            || normalized.eq_ignore_ascii_case(&osc_udp_inst)
            || normalized.eq_ignore_ascii_case(&spec.host_fqdn)
        {
            return true;
        }
    }
    false
}

/// mDNS 共有 UDP ソケット（ポート 5353）をバインドし、定期通知＋クエリ応答タスクを起動する。
pub(crate) fn spawn_mdns_responder(
    spec: MdnsServiceSpec,
    mut stop_rx: watch::Receiver<bool>,
) -> Result<JoinHandle<()>, OscRelayError> {
    let std_sock = build_shared_mdns_std_socket()?;
    let interfaces = collect_local_multicast_interfaces();
    for &iface in &interfaces {
        let _ = std_sock.join_multicast_v4(&MDNS_MULTICAST_IPV4, &iface);
    }

    let socket = UdpSocket::from_std(std_sock).map_err(|err| {
        OscRelayError::Io(format!("mDNS 非同期ソケットへの変換に失敗しました: {err}"))
    })?;

    Ok(tokio::spawn(async move {
        let announce_bytes = encode_mdns_announcement(&spec, MDNS_DEFAULT_TTL_SECS);
        let goodbye_bytes = encode_mdns_announcement(&spec, 0);
        let target = SocketAddr::V4(SocketAddrV4::new(MDNS_MULTICAST_IPV4, MDNS_PORT));

        send_multicast_on_interfaces(&socket, &announce_bytes, target, &interfaces).await;

        let mut startup_step = 0u8;
        let mut next_startup = tokio::time::Instant::now() + Duration::from_millis(500);
        let mut periodic = tokio::time::interval(PERIODIC_ANNOUNCE_INTERVAL);
        periodic.tick().await;
        let mut last_reply_at: Option<Instant> = None;
        let mut buf = [0u8; 4096];

        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        send_multicast_on_interfaces(&socket, &goodbye_bytes, target, &interfaces).await;
                        break;
                    }
                }
                () = tokio::time::sleep_until(next_startup), if startup_step < 2 => {
                    send_multicast_on_interfaces(&socket, &announce_bytes, target, &interfaces).await;
                    startup_step += 1;
                    next_startup = tokio::time::Instant::now() + Duration::from_millis(1_000);
                }
                _ = periodic.tick() => {
                    send_multicast_on_interfaces(&socket, &announce_bytes, target, &interfaces).await;
                }
                recv = socket.recv_from(&mut buf) => {
                    if let Ok((len, _src)) = recv
                        && is_relevant_mdns_query(&buf[..len], &spec)
                        && last_reply_at.is_none_or(|t| t.elapsed() >= MIN_QUERY_REPLY_GAP)
                    {
                        last_reply_at = Some(Instant::now());
                        send_multicast_on_interfaces(&socket, &announce_bytes, target, &interfaces).await;
                    }
                }
            }
        }
    }))
}

fn build_shared_mdns_std_socket() -> Result<std::net::UdpSocket, OscRelayError> {
    let sock = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))
        .map_err(|err| OscRelayError::Io(format!("mDNS ソケット生成に失敗しました: {err}")))?;
    let _ = sock.set_reuse_address(true);
    #[cfg(unix)]
    let _ = sock.set_reuse_port(true);
    let _ = sock.set_multicast_loop_v4(true);
    let _ = sock.set_multicast_ttl_v4(1);

    let bind_addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, MDNS_PORT);
    sock.bind(&SockAddr::from(bind_addr)).map_err(|err| {
        OscRelayError::Io(format!(
            "mDNS ポート {MDNS_PORT} の共有バインドに失敗しました: {err}"
        ))
    })?;
    sock.set_nonblocking(true).map_err(|err| {
        OscRelayError::Io(format!("mDNS 非ブロッキング設定に失敗しました: {err}"))
    })?;
    Ok(sock.into())
}

fn collect_local_multicast_interfaces() -> Vec<Ipv4Addr> {
    let mut list = vec![Ipv4Addr::LOCALHOST];
    if let Ok(probe) = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))
        && probe
            .connect(SocketAddrV4::new(MDNS_MULTICAST_IPV4, MDNS_PORT))
            .is_ok()
        && let Ok(SocketAddr::V4(local)) = probe.local_addr()
    {
        let ip = *local.ip();
        if !ip.is_unspecified() && !list.contains(&ip) {
            list.push(ip);
        }
    }
    list
}

async fn send_multicast_on_interfaces(
    socket: &UdpSocket,
    payload: &[u8],
    target: SocketAddr,
    interfaces: &[Ipv4Addr],
) {
    let sock_ref = socket2::SockRef::from(socket);
    for &iface in interfaces {
        let _ = sock_ref.set_multicast_if_v4(&iface);
        let _ = socket.send_to(payload, target).await;
    }
}

fn encode_dns_name(fqdn: &str, out: &mut Vec<u8>) {
    for label in fqdn.trim_end_matches('.').split('.') {
        if label.is_empty() {
            continue;
        }
        let bytes = label.as_bytes();
        let len = bytes.len().min(63);
        out.push(u8::try_from(len).unwrap_or(0));
        out.extend_from_slice(&bytes[..len]);
    }
    out.push(0);
}

fn write_rr_header(name: &str, rtype: u16, ttl_secs: u32, rdata_len: u16, out: &mut Vec<u8>) {
    encode_dns_name(name, out);
    out.extend_from_slice(&rtype.to_be_bytes());
    out.extend_from_slice(&DNS_CLASS_IN.to_be_bytes());
    out.extend_from_slice(&ttl_secs.to_be_bytes());
    out.extend_from_slice(&rdata_len.to_be_bytes());
}

fn encode_ptr_record(owner: &str, target_fqdn: &str, ttl_secs: u32) -> Vec<u8> {
    let mut rdata = Vec::with_capacity(64);
    encode_dns_name(target_fqdn, &mut rdata);
    let mut out = Vec::with_capacity(64 + rdata.len());
    write_rr_header(
        owner,
        DNS_TYPE_PTR,
        ttl_secs,
        u16::try_from(rdata.len()).unwrap_or(0),
        &mut out,
    );
    out.extend_from_slice(&rdata);
    out
}

fn encode_srv_record(owner: &str, port: u16, target_host_fqdn: &str, ttl_secs: u32) -> Vec<u8> {
    let mut rdata = Vec::with_capacity(64);
    rdata.extend_from_slice(&0u16.to_be_bytes()); // priority
    rdata.extend_from_slice(&0u16.to_be_bytes()); // weight
    rdata.extend_from_slice(&port.to_be_bytes());
    encode_dns_name(target_host_fqdn, &mut rdata);

    let mut out = Vec::with_capacity(64 + rdata.len());
    write_rr_header(
        owner,
        DNS_TYPE_SRV,
        ttl_secs,
        u16::try_from(rdata.len()).unwrap_or(0),
        &mut out,
    );
    out.extend_from_slice(&rdata);
    out
}

fn encode_txt_record(owner: &str, kv: &str, ttl_secs: u32) -> Vec<u8> {
    let bytes = kv.as_bytes();
    let len = bytes.len().min(255);
    let mut rdata = Vec::with_capacity(1 + len);
    rdata.push(u8::try_from(len).unwrap_or(0));
    rdata.extend_from_slice(&bytes[..len]);

    let mut out = Vec::with_capacity(64 + rdata.len());
    write_rr_header(
        owner,
        DNS_TYPE_TXT,
        ttl_secs,
        u16::try_from(rdata.len()).unwrap_or(0),
        &mut out,
    );
    out.extend_from_slice(&rdata);
    out
}

fn encode_a_record(owner: &str, ip: Ipv4Addr, ttl_secs: u32) -> Vec<u8> {
    let octets = ip.octets();
    let mut out = Vec::with_capacity(64);
    write_rr_header(owner, DNS_TYPE_A, ttl_secs, 4, &mut out);
    out.extend_from_slice(&octets);
    out
}

/// 圧縮ポインタ対応・ホップ上限付きの安全な DNS ドメイン名デコーダ。
pub(crate) fn decode_dns_name(packet: &[u8], start: usize) -> Option<(String, usize)> {
    let mut labels: Vec<&str> = Vec::new();
    let mut pos = start;
    let mut end_after_first = None;
    let mut jumps = 0usize;

    loop {
        let &len_byte = packet.get(pos)?;
        if len_byte == 0 {
            let final_pos = end_after_first.unwrap_or(pos + 1);
            return Some((labels.join("."), final_pos));
        }
        if (len_byte & 0xC0) == 0xC0 {
            let &second = packet.get(pos + 1)?;
            if end_after_first.is_none() {
                end_after_first = Some(pos + 2);
            }
            jumps += 1;
            if jumps > MAX_LABEL_JUMPS {
                return None;
            }
            let ptr = ((usize::from(len_byte & 0x3F)) << 8) | usize::from(second);
            if ptr >= packet.len() {
                return None;
            }
            pos = ptr;
            continue;
        }
        if (len_byte & 0xC0) != 0 {
            return None;
        }
        let label_len = usize::from(len_byte);
        let label_start = pos + 1;
        let label_end = label_start.checked_add(label_len)?;
        let slice = packet.get(label_start..label_end)?;
        let text = std::str::from_utf8(slice).ok()?;
        labels.push(text);
        pos = label_end;
    }
}
