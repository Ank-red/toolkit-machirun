//! RFC 6762 / RFC 6763 準拠・VRChat `OSCQuery` 互換の軽量ローカル mDNS アナウンサおよびクエリ応答モジュール。
//!
//! - `_oscjson._tcp.local.`（`OSCQuery` HTTP ポート）および `_osc._udp.local.`（OSC UDP ポート）をサービス単位で個別通知
//! - PTR を Answer セクション、SRV / TXT / A を Additional セクションに配置（RFC 6763 §12.1 および VRChat `MeaModDiscovery` 互換）
//! - A レコードは常にループバック `127.0.0.1` のみを返し、ホストの LAN IP を外部へ広告しない
//! - サービス種別ごとの独立クールダウンと QU ユニキャスト応答、全有効ローカル IPv4 NIC マルチキャスト参加に対応
//! - IP マルチキャスト TTL を `1` に制限し、停止時は `TTL = 0`（Goodbye）を送出して登録解除する

use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, ToSocketAddrs};
use std::time::{Duration, Instant};

use socket2::{Domain, Protocol, SockAddr, Socket, Type};
use tokio::net::UdpSocket;
use tokio::sync::watch;
use tokio::task::JoinHandle;

use super::OscRelayError;
use super::protocol::disable_udp_connreset;

/// mDNS IPv4 マルチキャストグループ（`224.0.0.251`）。
pub(crate) const MDNS_MULTICAST_IPV4: Ipv4Addr = Ipv4Addr::new(224, 0, 0, 251);

/// mDNS 標準 UDP ポート（`5353`）。
pub(crate) const MDNS_PORT: u16 = 5353;

/// 通常広告時の DNS レコード TTL [秒]。
pub(crate) const MDNS_DEFAULT_TTL_SECS: u32 = 120;

pub(crate) const SERVICE_OSCJSON: &str = "_oscjson._tcp.local";
pub(crate) const SERVICE_OSC_UDP: &str = "_osc._udp.local";
pub(crate) const SERVICE_DNS_SD_META: &str = "_services._dns-sd._udp.local";

const DNS_FLAG_RESPONSE_AUTH: u16 = 0x8400;
const DNS_CLASS_IN: u16 = 1;
const DNS_QCLASS_UNICAST_BIT: u16 = 0x8000;
const DNS_QCLASS_MASK: u16 = 0x7FFF;
const DNS_TYPE_A: u16 = 1;
const DNS_TYPE_PTR: u16 = 12;
const DNS_TYPE_TXT: u16 = 16;
const DNS_TYPE_SRV: u16 = 33;
const DNS_TYPE_ANY: u16 = 255;

const MAX_QUESTIONS_TO_SCAN: usize = 32;
const MAX_LABEL_JUMPS: usize = 16;
const MAX_SLUG_LEN: usize = 32;
const STARTUP_ANNOUNCE_STEPS: u8 = 3;
const PERIODIC_ANNOUNCE_INTERVAL: Duration = Duration::from_secs(15);
const MIN_QUERY_REPLY_GAP: Duration = Duration::from_millis(50);

/// mDNS でローカル通知する `OSCQuery` / OSC サービスの仕様。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MdnsServiceSpec {
    /// サービスインスタンス名（ドットを含まない単一ラベル、例: `"Machirun-machirun-driver-1234"`）。
    pub service_name: String,
    /// `.local` 付き RFC 1123 準拠ループバックホスト名（例: `"machirun-machirun-driver-1234.local"`）。
    pub host_fqdn: String,
    /// ループバック `OSCQuery` HTTP ポート。
    pub http_port: u16,
    /// ループバック OSC UDP 受信ポート。
    pub osc_udp_port: u16,
}

impl MdnsServiceSpec {
    /// アプリ識別子・PID・割当済みポートから RFC 1123 / RFC 6763 準拠のサービス仕様を構築する。
    pub(crate) fn new(safe_app_id: &str, pid: u32, http_port: u16, osc_udp_port: u16) -> Self {
        let slug = sanitize_dns_label_slug(safe_app_id, MAX_SLUG_LEN);
        Self {
            service_name: format!("Machirun-{slug}-{pid}"),
            host_fqdn: format!("machirun-{slug}-{pid}.local"),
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

const TARGET_OSCJSON_SERVICE: u8 = 1 << 0;
const TARGET_OSC_UDP_SERVICE: u8 = 1 << 1;
const TARGET_OSCJSON_INSTANCE: u8 = 1 << 2;
const TARGET_OSC_UDP_INSTANCE: u8 = 1 << 3;
const TARGET_HOST_A: u8 = 1 << 4;
const TARGET_DNS_SD_META: u8 = 1 << 5;

/// 受信した mDNS クエリパケットが要求している応答種別ビットセットと QU フラグ。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct MdnsQueryInterest {
    targets: u8,
    /// 対象質問のいずれかで QU（Unicast-Response）ビットが指定された。
    pub unicast_requested: bool,
}

impl MdnsQueryInterest {
    pub(crate) const fn is_any(self) -> bool {
        self.targets != 0
    }

    pub(crate) const fn has_oscjson_service(self) -> bool {
        (self.targets & TARGET_OSCJSON_SERVICE) != 0
    }

    pub(crate) const fn has_osc_udp_service(self) -> bool {
        (self.targets & TARGET_OSC_UDP_SERVICE) != 0
    }

    pub(crate) const fn has_oscjson_instance(self) -> bool {
        (self.targets & TARGET_OSCJSON_INSTANCE) != 0
    }

    pub(crate) const fn has_osc_udp_instance(self) -> bool {
        (self.targets & TARGET_OSC_UDP_INSTANCE) != 0
    }

    pub(crate) const fn has_host_a(self) -> bool {
        (self.targets & TARGET_HOST_A) != 0
    }

    pub(crate) const fn has_dns_sd_meta(self) -> bool {
        (self.targets & TARGET_DNS_SD_META) != 0
    }

    fn mark(&mut self, bit: u8, qu: bool) {
        self.targets |= bit;
        self.unicast_requested |= qu;
    }
}

fn sanitize_dns_label_slug(raw: &str, max_len: usize) -> String {
    let mut slug = String::with_capacity(max_len);
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        if slug.len() >= max_len {
            break;
        }
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !slug.is_empty() && !prev_dash {
            slug.push('-');
            prev_dash = true;
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    if slug.is_empty() {
        "app".to_string()
    } else {
        slug
    }
}

/// 単一サービス（`_oscjson._tcp.local` または `_osc._udp.local`）の mDNS アナウンス／Goodbye パケットを符号化する。
///
/// VRChat `MeaModDiscovery` および RFC 6763 §12.1 に準拠し、`Answers` に `PTR`（1 件）、
/// `AdditionalRecords` に `SRV`・`TXT`・`A(127.0.0.1)`（3 件）を配置する。
pub(crate) fn encode_mdns_service_packet(
    service_type: &str,
    instance_fqdn: &str,
    host_fqdn: &str,
    port: u16,
    ttl_secs: u32,
) -> Vec<u8> {
    let answers = [encode_ptr_record(service_type, instance_fqdn, ttl_secs)];
    let additionals = [
        encode_srv_record(instance_fqdn, port, host_fqdn, ttl_secs),
        encode_txt_record(instance_fqdn, "txtvers=1", ttl_secs),
        encode_a_record(host_fqdn, Ipv4Addr::LOCALHOST, ttl_secs),
    ];
    build_dns_response_packet(&answers, &additionals)
}

/// `_oscjson._tcp.local` と `_osc._udp.local` の 2 サービス分のアナウンス（または `ttl_secs == 0` の Goodbye）パケット対を生成する。
pub(crate) fn encode_mdns_announcement_packets(
    spec: &MdnsServiceSpec,
    ttl_secs: u32,
) -> [Vec<u8>; 2] {
    let oscjson_inst = spec.oscjson_instance_fqdn();
    let osc_udp_inst = spec.osc_udp_instance_fqdn();
    [
        encode_mdns_service_packet(
            SERVICE_OSCJSON,
            &oscjson_inst,
            &spec.host_fqdn,
            spec.http_port,
            ttl_secs,
        ),
        encode_mdns_service_packet(
            SERVICE_OSC_UDP,
            &osc_udp_inst,
            &spec.host_fqdn,
            spec.osc_udp_port,
            ttl_secs,
        ),
    ]
}

/// サービスインスタンス名への直接 SRV/TXT 照会に対する応答パケットを生成する（RFC 6763 §12.2）。
pub(crate) fn encode_mdns_instance_packet(
    instance_fqdn: &str,
    host_fqdn: &str,
    port: u16,
    ttl_secs: u32,
) -> Vec<u8> {
    let answers = [
        encode_srv_record(instance_fqdn, port, host_fqdn, ttl_secs),
        encode_txt_record(instance_fqdn, "txtvers=1", ttl_secs),
    ];
    let additionals = [encode_a_record(host_fqdn, Ipv4Addr::LOCALHOST, ttl_secs)];
    build_dns_response_packet(&answers, &additionals)
}

/// 仮想ループバックホスト名への直接 A レコード照会に対する応答パケットを生成する。
pub(crate) fn encode_mdns_host_a_packet(host_fqdn: &str, ttl_secs: u32) -> Vec<u8> {
    let answers = [encode_a_record(host_fqdn, Ipv4Addr::LOCALHOST, ttl_secs)];
    build_dns_response_packet(&answers, &[])
}

/// `_services._dns-sd._udp.local` メタ照会に対する応答パケットを生成する（RFC 6763 §9）。
pub(crate) fn encode_mdns_meta_packet(ttl_secs: u32) -> Vec<u8> {
    let answers = [
        encode_ptr_record(SERVICE_DNS_SD_META, SERVICE_OSCJSON, ttl_secs),
        encode_ptr_record(SERVICE_DNS_SD_META, SERVICE_OSC_UDP, ttl_secs),
    ];
    build_dns_response_packet(&answers, &[])
}

fn build_dns_response_packet(answers: &[Vec<u8>], additionals: &[Vec<u8>]) -> Vec<u8> {
    let ancount = u16::try_from(answers.len()).unwrap_or(0);
    let arcount = u16::try_from(additionals.len()).unwrap_or(0);
    let payload_bytes: usize = answers.iter().chain(additionals.iter()).map(Vec::len).sum();
    let mut packet = Vec::with_capacity(12 + payload_bytes);
    packet.extend_from_slice(&0u16.to_be_bytes()); // ID = 0
    packet.extend_from_slice(&DNS_FLAG_RESPONSE_AUTH.to_be_bytes());
    packet.extend_from_slice(&0u16.to_be_bytes()); // QDCOUNT = 0
    packet.extend_from_slice(&ancount.to_be_bytes());
    packet.extend_from_slice(&0u16.to_be_bytes()); // NSCOUNT = 0
    packet.extend_from_slice(&arcount.to_be_bytes());
    for rec in answers {
        packet.extend_from_slice(rec);
    }
    for rec in additionals {
        packet.extend_from_slice(rec);
    }
    packet
}

/// 受信した mDNS パケットの質問セクションを解析し、応答すべきサービス種別と QU 要求有無を返す。
pub(crate) fn classify_mdns_query(packet: &[u8], spec: &MdnsServiceSpec) -> MdnsQueryInterest {
    if packet.len() < 12 {
        return MdnsQueryInterest::default();
    }
    let flags = u16::from_be_bytes([packet[2], packet[3]]);
    if (flags & 0x8000) != 0 {
        return MdnsQueryInterest::default();
    }
    let qdcount = usize::from(u16::from_be_bytes([packet[4], packet[5]]));
    if qdcount == 0 {
        return MdnsQueryInterest::default();
    }

    let oscjson_inst = spec.oscjson_instance_fqdn();
    let osc_udp_inst = spec.osc_udp_instance_fqdn();
    let mut interest = MdnsQueryInterest::default();
    let mut offset = 12usize;

    for _ in 0..qdcount.min(MAX_QUESTIONS_TO_SCAN) {
        let Some((qname, next_offset)) = decode_dns_name(packet, offset) else {
            return MdnsQueryInterest::default();
        };
        if next_offset + 4 > packet.len() {
            return MdnsQueryInterest::default();
        }
        let qtype = u16::from_be_bytes([packet[next_offset], packet[next_offset + 1]]);
        let qclass_raw = u16::from_be_bytes([packet[next_offset + 2], packet[next_offset + 3]]);
        offset = next_offset + 4;

        let qclass = qclass_raw & DNS_QCLASS_MASK;
        if qclass != DNS_CLASS_IN && qclass != DNS_TYPE_ANY {
            continue;
        }
        let qu = (qclass_raw & DNS_QCLASS_UNICAST_BIT) != 0;
        let normalized = qname.trim_end_matches('.');

        match_single_question(
            normalized,
            qtype,
            qu,
            spec,
            &oscjson_inst,
            &osc_udp_inst,
            &mut interest,
        );
    }

    interest
}

fn match_single_question(
    normalized: &str,
    qtype: u16,
    qu: bool,
    spec: &MdnsServiceSpec,
    oscjson_inst: &str,
    osc_udp_inst: &str,
    interest: &mut MdnsQueryInterest,
) {
    if normalized.eq_ignore_ascii_case(SERVICE_OSCJSON)
        && matches!(qtype, DNS_TYPE_PTR | DNS_TYPE_ANY)
    {
        interest.mark(TARGET_OSCJSON_SERVICE, qu);
    } else if normalized.eq_ignore_ascii_case(SERVICE_OSC_UDP)
        && matches!(qtype, DNS_TYPE_PTR | DNS_TYPE_ANY)
    {
        interest.mark(TARGET_OSC_UDP_SERVICE, qu);
    } else if normalized.eq_ignore_ascii_case(oscjson_inst)
        && matches!(qtype, DNS_TYPE_SRV | DNS_TYPE_TXT | DNS_TYPE_ANY)
    {
        interest.mark(TARGET_OSCJSON_INSTANCE, qu);
    } else if normalized.eq_ignore_ascii_case(osc_udp_inst)
        && matches!(qtype, DNS_TYPE_SRV | DNS_TYPE_TXT | DNS_TYPE_ANY)
    {
        interest.mark(TARGET_OSC_UDP_INSTANCE, qu);
    } else if normalized.eq_ignore_ascii_case(&spec.host_fqdn)
        && matches!(qtype, DNS_TYPE_A | DNS_TYPE_ANY)
    {
        interest.mark(TARGET_HOST_A, qu);
    } else if normalized.eq_ignore_ascii_case(SERVICE_DNS_SD_META)
        && matches!(qtype, DNS_TYPE_PTR | DNS_TYPE_ANY)
    {
        interest.mark(TARGET_DNS_SD_META, qu);
    }
}

/// マシン上で有効な全ローカル非ループバック IPv4 アドレスを収集する（OS ホスト名解決＋複数ルートプローブ）。
pub(crate) fn discover_local_ipv4_interfaces() -> Vec<Ipv4Addr> {
    let mut addrs = Vec::new();

    for env_key in ["COMPUTERNAME", "HOSTNAME"] {
        if let Ok(raw_host) = std::env::var(env_key) {
            let host = raw_host.trim();
            if !host.is_empty()
                && let Ok(resolved) = (host, 0u16).to_socket_addrs()
            {
                for sock_addr in resolved {
                    if let SocketAddr::V4(v4) = sock_addr {
                        push_usable_lan_ipv4(&mut addrs, *v4.ip());
                    }
                }
            }
        }
    }

    append_route_probe_ipv4_interfaces(&mut addrs);
    addrs
}

/// 非送信 UDP ルートプローブのみでローカル非ループバック IPv4 アドレスを高速収集する。
pub(crate) fn discover_local_ipv4_via_route_probes() -> Vec<Ipv4Addr> {
    let mut addrs = Vec::new();
    append_route_probe_ipv4_interfaces(&mut addrs);
    addrs
}

fn append_route_probe_ipv4_interfaces(addrs: &mut Vec<Ipv4Addr>) {
    let probe_targets = [
        SocketAddrV4::new(MDNS_MULTICAST_IPV4, MDNS_PORT),
        SocketAddrV4::new(Ipv4Addr::new(8, 8, 8, 8), 53),
        SocketAddrV4::new(Ipv4Addr::new(1, 1, 1, 1), 53),
        SocketAddrV4::new(Ipv4Addr::new(192, 168, 0, 1), 9),
        SocketAddrV4::new(Ipv4Addr::new(192, 168, 1, 1), 9),
        SocketAddrV4::new(Ipv4Addr::new(192, 168, 11, 1), 9),
        SocketAddrV4::new(Ipv4Addr::new(10, 0, 0, 1), 9),
        SocketAddrV4::new(Ipv4Addr::new(172, 16, 0, 1), 9),
        SocketAddrV4::new(Ipv4Addr::new(169, 254, 1, 1), 9),
    ];
    for target in probe_targets {
        if let Ok(probe) = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))
            && probe.connect(target).is_ok()
            && let Ok(SocketAddr::V4(local)) = probe.local_addr()
        {
            push_usable_lan_ipv4(addrs, *local.ip());
        }
    }
}

fn push_usable_lan_ipv4(list: &mut Vec<Ipv4Addr>, ip: Ipv4Addr) {
    if !ip.is_unspecified()
        && !ip.is_loopback()
        && !ip.is_multicast()
        && !ip.is_broadcast()
        && !list.contains(&ip)
    {
        list.push(ip);
    }
}

struct PrebuiltMdnsPackets {
    announce: [Vec<u8>; 2],
    goodbye: [Vec<u8>; 2],
    oscjson_instance: Vec<u8>,
    osc_udp_instance: Vec<u8>,
    host_a: Vec<u8>,
    dns_sd_meta: Vec<u8>,
}

impl PrebuiltMdnsPackets {
    fn new(spec: &MdnsServiceSpec) -> Self {
        let oscjson_inst = spec.oscjson_instance_fqdn();
        let osc_udp_inst = spec.osc_udp_instance_fqdn();
        Self {
            announce: encode_mdns_announcement_packets(spec, MDNS_DEFAULT_TTL_SECS),
            goodbye: encode_mdns_announcement_packets(spec, 0),
            oscjson_instance: encode_mdns_instance_packet(
                &oscjson_inst,
                &spec.host_fqdn,
                spec.http_port,
                MDNS_DEFAULT_TTL_SECS,
            ),
            osc_udp_instance: encode_mdns_instance_packet(
                &osc_udp_inst,
                &spec.host_fqdn,
                spec.osc_udp_port,
                MDNS_DEFAULT_TTL_SECS,
            ),
            host_a: encode_mdns_host_a_packet(&spec.host_fqdn, MDNS_DEFAULT_TTL_SECS),
            dns_sd_meta: encode_mdns_meta_packet(MDNS_DEFAULT_TTL_SECS),
        }
    }
}

#[derive(Default)]
struct ServiceReplyThrottle {
    oscjson_service: Option<Instant>,
    osc_udp_service: Option<Instant>,
    oscjson_instance: Option<Instant>,
    osc_udp_instance: Option<Instant>,
    host_a: Option<Instant>,
    dns_sd_meta: Option<Instant>,
}

impl ServiceReplyThrottle {
    fn allow(slot: &mut Option<Instant>, now: Instant) -> bool {
        if slot.is_none_or(|prev| now.duration_since(prev) >= MIN_QUERY_REPLY_GAP) {
            *slot = Some(now);
            true
        } else {
            false
        }
    }
}

struct MulticastMembership {
    interfaces: Vec<Ipv4Addr>,
    fallback_unspecified: bool,
}

impl MulticastMembership {
    fn join_initial(
        std_sock: &std::net::UdpSocket,
        candidates: &[Ipv4Addr],
    ) -> Result<Self, OscRelayError> {
        let mut interfaces = Vec::new();
        for &ip in candidates {
            if !interfaces.contains(&ip)
                && std_sock
                    .join_multicast_v4(&MDNS_MULTICAST_IPV4, &ip)
                    .is_ok()
            {
                interfaces.push(ip);
            }
        }
        let fallback_unspecified = std_sock
            .join_multicast_v4(&MDNS_MULTICAST_IPV4, &Ipv4Addr::UNSPECIFIED)
            .is_ok();

        if interfaces.is_empty()
            && std_sock
                .join_multicast_v4(&MDNS_MULTICAST_IPV4, &Ipv4Addr::LOCALHOST)
                .is_ok()
        {
            interfaces.push(Ipv4Addr::LOCALHOST);
        }

        if interfaces.is_empty() && !fallback_unspecified {
            return Err(OscRelayError::Io(
                "利用可能な mDNS マルチキャストインターフェースがありません".to_string(),
            ));
        }

        Ok(Self {
            interfaces,
            fallback_unspecified,
        })
    }

    fn refresh(&mut self, socket: &UdpSocket, candidates: &[Ipv4Addr]) {
        let sock_ref = socket2::SockRef::from(socket);
        for &ip in candidates {
            if !self.interfaces.contains(&ip)
                && sock_ref
                    .join_multicast_v4(&MDNS_MULTICAST_IPV4, &ip)
                    .is_ok()
            {
                self.interfaces.retain(|existing| !existing.is_loopback());
                self.interfaces.push(ip);
            }
        }
    }

    fn is_local_ipv4(&self, ip: Ipv4Addr) -> bool {
        ip.is_loopback() || self.interfaces.contains(&ip)
    }

    async fn send_multicast_packet(&self, socket: &UdpSocket, payload: &[u8], target: SocketAddr) {
        let sock_ref = socket2::SockRef::from(socket);
        let mut sent_any = false;
        for &iface in &self.interfaces {
            if sock_ref.set_multicast_if_v4(&iface).is_ok() {
                let _ = socket.send_to(payload, target).await;
                sent_any = true;
            }
        }
        if !sent_any && self.fallback_unspecified {
            let _ = sock_ref.set_multicast_if_v4(&Ipv4Addr::UNSPECIFIED);
            let _ = socket.send_to(payload, target).await;
        }
    }

    async fn send_multicast_pair(
        &self,
        socket: &UdpSocket,
        packets: &[Vec<u8>; 2],
        target: SocketAddr,
    ) {
        for pkt in packets {
            self.send_multicast_packet(socket, pkt, target).await;
        }
    }
}

/// mDNS 共有 UDP ソケット（ポート 5353）をバインドし、定期通知＋クエリ応答タスクを起動する。
pub(crate) fn spawn_mdns_responder(
    spec: MdnsServiceSpec,
    initial_interfaces: &[Ipv4Addr],
    mut stop_rx: watch::Receiver<bool>,
) -> Result<JoinHandle<()>, OscRelayError> {
    let std_sock = build_shared_mdns_std_socket()?;
    let mut membership = MulticastMembership::join_initial(&std_sock, initial_interfaces)?;

    let socket = UdpSocket::from_std(std_sock).map_err(|err| {
        OscRelayError::Io(format!("mDNS 非同期ソケットへの変換に失敗しました: {err}"))
    })?;
    disable_udp_connreset(&socket);

    Ok(tokio::spawn(async move {
        let packets = PrebuiltMdnsPackets::new(&spec);
        let target = SocketAddr::V4(SocketAddrV4::new(MDNS_MULTICAST_IPV4, MDNS_PORT));

        membership
            .send_multicast_pair(&socket, &packets.announce, target)
            .await;

        let mut startup_step = 0u8;
        let mut next_startup = tokio::time::Instant::now() + Duration::from_millis(500);
        let mut periodic = tokio::time::interval(PERIODIC_ANNOUNCE_INTERVAL);
        periodic.tick().await;
        let mut throttle = ServiceReplyThrottle::default();
        let mut buf = [0u8; 4096];

        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        membership.send_multicast_pair(&socket, &packets.goodbye, target).await;
                        break;
                    }
                }
                () = tokio::time::sleep_until(next_startup), if startup_step < STARTUP_ANNOUNCE_STEPS => {
                    membership.send_multicast_pair(&socket, &packets.announce, target).await;
                    startup_step += 1;
                    let delay_ms = if startup_step == 1 { 1_000 } else { 2_000 };
                    next_startup = tokio::time::Instant::now() + Duration::from_millis(delay_ms);
                }
                _ = periodic.tick() => {
                    if let Ok(Ok(fresh)) = tokio::time::timeout(
                        Duration::from_millis(200),
                        tokio::task::spawn_blocking(discover_local_ipv4_interfaces),
                    )
                    .await
                    {
                        membership.refresh(&socket, &fresh);
                    }
                    membership.send_multicast_pair(&socket, &packets.announce, target).await;
                }
                recv = socket.recv_from(&mut buf) => {
                    if let Ok((len, src)) = recv {
                        let interest = classify_mdns_query(&buf[..len], &spec);
                        if interest.is_any() {
                            respond_to_mdns_query(
                                &socket,
                                &membership,
                                &packets,
                                &mut throttle,
                                interest,
                                src,
                                target,
                            )
                            .await;
                        }
                    }
                }
            }
        }
    }))
}

async fn respond_to_mdns_query(
    socket: &UdpSocket,
    membership: &MulticastMembership,
    packets: &PrebuiltMdnsPackets,
    throttle: &mut ServiceReplyThrottle,
    interest: MdnsQueryInterest,
    src: SocketAddr,
    multicast_target: SocketAddr,
) {
    let is_local_src = match src {
        SocketAddr::V4(v4) => membership.is_local_ipv4(*v4.ip()),
        SocketAddr::V6(v6) => v6.ip().is_loopback(),
    };
    let legacy_unicast = is_local_src && src.port() != MDNS_PORT;
    let qu_unicast = is_local_src && interest.unicast_requested;
    let now = Instant::now();

    let candidates: [(bool, &[u8], &mut Option<Instant>); 6] = [
        (
            interest.has_oscjson_service(),
            &packets.announce[0],
            &mut throttle.oscjson_service,
        ),
        (
            interest.has_osc_udp_service(),
            &packets.announce[1],
            &mut throttle.osc_udp_service,
        ),
        (
            interest.has_oscjson_instance(),
            &packets.oscjson_instance,
            &mut throttle.oscjson_instance,
        ),
        (
            interest.has_osc_udp_instance(),
            &packets.osc_udp_instance,
            &mut throttle.osc_udp_instance,
        ),
        (interest.has_host_a(), &packets.host_a, &mut throttle.host_a),
        (
            interest.has_dns_sd_meta(),
            &packets.dns_sd_meta,
            &mut throttle.dns_sd_meta,
        ),
    ];

    for (requested, payload, slot) in candidates {
        if !requested {
            continue;
        }
        if legacy_unicast || qu_unicast {
            let _ = socket.send_to(payload, src).await;
        }
        if !legacy_unicast && ServiceReplyThrottle::allow(slot, now) {
            membership
                .send_multicast_packet(socket, payload, multicast_target)
                .await;
        }
    }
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
