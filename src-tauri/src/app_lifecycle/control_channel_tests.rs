use super::*;
use serde_json::json;
use std::net::{SocketAddr, TcpListener};
use std::thread;

fn test_endpoint(address: SocketAddr) -> AppControlEndpoint {
    AppControlEndpoint {
        url: format!("http://{address}"),
        token: "test-token".to_string(),
    }
}

fn read_full_request(stream: &mut TcpStream) -> String {
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .expect("set read timeout");
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    let header_end = loop {
        let read = stream.read(&mut chunk).expect("read request header");
        assert!(read > 0, "请求在读取完成前被关闭");
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(index) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            break index + 4;
        }
    };
    let header = String::from_utf8_lossy(&buffer[..header_end]).to_string();
    let content_length = header
        .lines()
        .find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse::<usize>().ok())
                .flatten()
        })
        .unwrap_or(0);
    while buffer.len() < header_end + content_length {
        let read = stream.read(&mut chunk).expect("read request body");
        assert!(read > 0, "请求体不完整");
        buffer.extend_from_slice(&chunk[..read]);
    }
    String::from_utf8_lossy(&buffer).to_string()
}

fn write_response(stream: &mut TcpStream, status_line: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body,
    );
    stream.write_all(response.as_bytes()).expect("write response");
    let _ = stream.flush();
}

#[test]
fn control_channel_sends_window_action_successfully() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind mock downstream");
    let address = listener.local_addr().expect("mock address");
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept host");
        let request = read_full_request(&mut stream);
        assert!(request.starts_with("POST /control"));
        assert!(request.contains("X-FW-Control-Token: test-token"));
        write_response(&mut stream, "200 OK", r#"{"ok":true}"#);
    });

    let value = send_control_json(test_endpoint(address), json!({ "action": "show" }))
        .expect("control action should succeed");
    assert_eq!(value["ok"], true);
    server.join().expect("join mock downstream");
}

#[test]
fn extracts_fallback_error_detail_from_body() {
    assert_eq!(
        response_error_detail(" 纯文本错误 "),
        Some("纯文本错误".to_string()),
    );
    assert_eq!(
        response_error_detail(r#"{"ok":false}"#),
        Some(r#"{"ok":false}"#.to_string()),
    );
    assert_eq!(response_error_detail("   "), None);
}

#[test]
fn unreachable_endpoint_fails_fast_on_service_connection_request() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind probe port");
    let address = listener.local_addr().expect("probe address");
    drop(listener);

    let started = Instant::now();
    let error = request_service_connection(
        &test_endpoint(address),
        "text-selection.actions",
        "1.0.0",
        Duration::from_secs(3),
        || true,
    )
    .expect_err("未监听端口应快速失败");

    assert!(
        matches!(
            error,
            ProviderControlFailure::ConnectFailed | ProviderControlFailure::Timeout
        ),
        "unexpected error: {error:?}"
    );
    assert!(started.elapsed() < Duration::from_secs(3));
}

#[test]
fn decodes_chunked_transfer_encoding_on_service_connection_reply() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind chunked provider");
    let address = listener.local_addr().expect("addr");
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        let _ = read_full_request(&mut stream);
        let chunk1 = r#"{"connection":{"baseUrl":"#;
        let chunk2 = r#""http://127.0.0.1:41000"}}"#;
        let raw = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n{}\r\n{:x}\r\n{}\r\n0\r\n\r\n",
            chunk1.len(),
            chunk1,
            chunk2.len(),
            chunk2,
        );
        stream.write_all(raw.as_bytes()).expect("write chunked");
        let _ = stream.flush();
    });

    let reply = request_service_connection(
        &test_endpoint(address),
        "text-selection.actions",
        "1.0.0",
        Duration::from_secs(3),
        || true,
    )
    .expect("chunked reply should succeed");
    assert_eq!(reply.status, 200);
    let parsed: Value = serde_json::from_slice(&reply.body).expect("decoded json");
    assert_eq!(parsed["connection"]["baseUrl"], "http://127.0.0.1:41000");
    server.join().expect("join server");
}

fn hold_socket_open(stream: TcpStream, duration: Duration) {
    let (_tx, rx) = std::sync::mpsc::channel::<()>();
    let _ = rx.recv_timeout(duration);
    drop(stream);
}

#[test]
fn content_length_response_completes_immediately_even_when_peer_delays_close() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind keepalive provider");
    let address = listener.local_addr().expect("addr");
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        let _ = read_full_request(&mut stream);
        let body = r#"{"connection":{"baseUrl":"http://127.0.0.1:42001"}}"#;
        let raw = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{}",
            body.len(),
            body,
        );
        stream.write_all(raw.as_bytes()).expect("write response");
        let _ = stream.flush();
        // 发送完整正文后延迟 4 秒才关闭连接（超过 3 秒超时上限）
        hold_socket_open(stream, Duration::from_secs(4));
    });

    let started = Instant::now();
    let reply = request_service_connection(
        &test_endpoint(address),
        "text-selection.actions",
        "1.0.0",
        Duration::from_secs(3),
        || true,
    )
    .expect("收到完整 Content-Length 正文后应立即完成，不能误报超时");
    let elapsed = started.elapsed();

    assert_eq!(reply.status, 200);
    let parsed: Value = serde_json::from_slice(&reply.body).expect("decoded json");
    assert_eq!(parsed["connection"]["baseUrl"], "http://127.0.0.1:42001");
    assert!(
        elapsed < Duration::from_millis(800),
        "收到完整正文后不应继续等待对端关闭: {elapsed:?}"
    );
    // 不阻塞等待对端 4 秒释放
    drop(server);
}

#[test]
fn chunked_response_with_trailer_completes_immediately_even_when_peer_delays_close() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind chunked keepalive");
    let address = listener.local_addr().expect("addr");
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        let _ = read_full_request(&mut stream);
        let part1 = r#"{"connection":{"baseUrl":"http://127.0.0.1:42002","#;
        let part2 = r#""mode":"chunked"}}"#;
        let head = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: keep-alive\r\n\r\n";
        stream.write_all(head.as_bytes()).expect("write head");
        let _ = stream.flush();
        let (_tx, rx) = std::sync::mpsc::channel::<()>();
        let _ = rx.recv_timeout(Duration::from_millis(40));
        stream
            .write_all(format!("{:x};ext=1\r\n{}\r\n", part1.len(), part1).as_bytes())
            .expect("write chunk1");
        let _ = stream.flush();
        let _ = rx.recv_timeout(Duration::from_millis(40));
        stream
            .write_all(
                format!("{:x}\r\n{}\r\n0\r\nX-Trailer: ok\r\n\r\n", part2.len(), part2)
                    .as_bytes(),
            )
            .expect("write final chunk");
        let _ = stream.flush();
        hold_socket_open(stream, Duration::from_secs(4));
    });

    let started = Instant::now();
    let reply = request_service_connection(
        &test_endpoint(address),
        "text-selection.actions",
        "1.0.0",
        Duration::from_secs(3),
        || true,
    )
    .expect("收到完整分块响应及尾段后应立即完成，不能误报超时");
    let elapsed = started.elapsed();

    assert_eq!(reply.status, 200);
    let parsed: Value = serde_json::from_slice(&reply.body).expect("decoded json");
    assert_eq!(parsed["connection"]["mode"], "chunked");
    assert!(
        elapsed < Duration::from_millis(800),
        "收到完整分块响应后不应继续等待对端关闭: {elapsed:?}"
    );
    drop(server);
}

#[test]
fn truncated_content_length_and_chunked_bodies_are_rejected_as_invalid_protocol() {
    // 1. Content-Length 截断
    let l1 = TcpListener::bind(("127.0.0.1", 0)).expect("bind");
    let a1 = l1.local_addr().expect("addr");
    let s1 = thread::spawn(move || {
        let (mut stream, _) = l1.accept().expect("accept");
        let _ = read_full_request(&mut stream);
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n{\"partial\":true")
            .expect("write partial");
    });
    let r1 = request_service_connection(
        &test_endpoint(a1),
        "text-selection.actions",
        "1.0.0",
        Duration::from_secs(2),
        || true,
    );
    assert!(matches!(r1, Err(ProviderControlFailure::InvalidProtocol)));
    s1.join().expect("join");

    // 2. Chunked 缺少终结块 0\r\n\r\n
    let l2 = TcpListener::bind(("127.0.0.1", 0)).expect("bind");
    let a2 = l2.local_addr().expect("addr");
    let s2 = thread::spawn(move || {
        let (mut stream, _) = l2.accept().expect("accept");
        let _ = read_full_request(&mut stream);
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n{}\r\n")
            .expect("write partial chunk");
    });
    let r2 = request_service_connection(
        &test_endpoint(a2),
        "text-selection.actions",
        "1.0.0",
        Duration::from_secs(2),
        || true,
    );
    assert!(matches!(r2, Err(ProviderControlFailure::InvalidProtocol)));
    s2.join().expect("join");
}

#[test]
fn send_control_json_completes_immediately_when_peer_delays_close() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind control keepalive");
    let address = listener.local_addr().expect("addr");
    let server = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        let _ = read_full_request(&mut stream);
        let body = r#"{"ok":true}"#;
        let raw = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{}",
            body.len(),
            body,
        );
        stream.write_all(raw.as_bytes()).expect("write");
        let _ = stream.flush();
        hold_socket_open(stream, Duration::from_secs(6));
    });

    let started = Instant::now();
    let value = send_control_json(test_endpoint(address), json!({ "action": "show" }))
        .expect("普通控制通道也不应因对端延迟关闭而误超时");
    assert_eq!(value["ok"], true);
    assert!(started.elapsed() < Duration::from_millis(800));
    drop(server);
}

#[test]
fn zero_content_length_and_204_complete_immediately_even_when_peer_delays_close() {
    let l1 = TcpListener::bind(("127.0.0.1", 0)).expect("bind cl0");
    let a1 = l1.local_addr().expect("addr");
    let s1 = thread::spawn(move || {
        let (mut stream, _) = l1.accept().expect("accept");
        let _ = read_full_request(&mut stream);
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: keep-alive\r\n\r\n")
            .expect("write cl0");
        let _ = stream.flush();
        hold_socket_open(stream, Duration::from_secs(4));
    });
    let started = Instant::now();
    let r1 = request_service_connection(
        &test_endpoint(a1),
        "text-selection.actions",
        "1.0.0",
        Duration::from_secs(3),
        || true,
    )
    .expect("Content-Length: 0 应立即完成");
    assert_eq!(r1.status, 200);
    assert!(r1.body.is_empty());
    assert!(started.elapsed() < Duration::from_millis(800));
    drop(s1);

    let l2 = TcpListener::bind(("127.0.0.1", 0)).expect("bind 204");
    let a2 = l2.local_addr().expect("addr");
    let s2 = thread::spawn(move || {
        let (mut stream, _) = l2.accept().expect("accept");
        let _ = read_full_request(&mut stream);
        stream
            .write_all(b"HTTP/1.1 204 No Content\r\nConnection: keep-alive\r\n\r\n")
            .expect("write 204");
        let _ = stream.flush();
        hold_socket_open(stream, Duration::from_secs(4));
    });
    let started = Instant::now();
    let r2 = request_service_connection(
        &test_endpoint(a2),
        "text-selection.actions",
        "1.0.0",
        Duration::from_secs(3),
        || true,
    )
    .expect("204 No Content 应立即完成");
    assert_eq!(r2.status, 204);
    assert!(r2.body.is_empty());
    assert!(started.elapsed() < Duration::from_millis(800));
    drop(s2);
}

#[test]
fn close_delimited_response_reads_until_eof_and_conflicting_length_is_rejected() {
    // 1. 既无 Content-Length 也无 Transfer-Encoding 时，按对端关闭结束读取
    let l1 = TcpListener::bind(("127.0.0.1", 0)).expect("bind close-delimited");
    let a1 = l1.local_addr().expect("addr");
    let s1 = thread::spawn(move || {
        let (mut stream, _) = l1.accept().expect("accept");
        let _ = read_full_request(&mut stream);
        stream
            .write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"connection\":{\"mode\":\"eof\"}}",
            )
            .expect("write eof response");
    });
    let r1 = request_service_connection(
        &test_endpoint(a1),
        "text-selection.actions",
        "1.0.0",
        Duration::from_secs(3),
        || true,
    )
    .expect("close-delimited 响应应在 EOF 后成功解析");
    let parsed: Value = serde_json::from_slice(&r1.body).expect("json");
    assert_eq!(parsed["connection"]["mode"], "eof");
    s1.join().expect("join");

    // 2. 冲突 Content-Length 必须立即判为协议错误，不能误等超时
    let l2 = TcpListener::bind(("127.0.0.1", 0)).expect("bind conflicting cl");
    let a2 = l2.local_addr().expect("addr");
    let s2 = thread::spawn(move || {
        let (mut stream, _) = l2.accept().expect("accept");
        let _ = read_full_request(&mut stream);
        stream
            .write_all(
                b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Length: 99\r\n\r\n{}",
            )
            .expect("write conflicting");
        hold_socket_open(stream, Duration::from_secs(4));
    });
    let started = Instant::now();
    let r2 = request_service_connection(
        &test_endpoint(a2),
        "text-selection.actions",
        "1.0.0",
        Duration::from_secs(3),
        || true,
    );
    assert!(matches!(r2, Err(ProviderControlFailure::InvalidProtocol)));
    assert!(started.elapsed() < Duration::from_millis(800));
    drop(s2);
}

mod framing_property_tests {
    use super::*;
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(ProptestConfig {
            failure_persistence: None,
            cases: 128,
            ..ProptestConfig::default()
        })]

        #[test]
        fn content_length_incremental_parsing_completes_at_exact_boundary(
            body in prop::collection::vec(any::<u8>(), 0..256),
            extra in prop::collection::vec(any::<u8>(), 0..32),
            step in 1usize..29,
        ) {
            let mut wire = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n",
                body.len()
            )
            .into_bytes();
            let complete_len = wire.len() + body.len();
            wire.extend_from_slice(&body);
            wire.extend_from_slice(&extra);

            let mut fed = Vec::new();
            let mut completed: Option<ParsedHttpResponse> = None;
            for piece in wire.chunks(step) {
                fed.extend_from_slice(piece);
                match try_parse_http_response(&fed) {
                    HttpParseProgress::NeedMore { .. } => {
                        prop_assert!(fed.len() < complete_len);
                    }
                    HttpParseProgress::Complete(parsed) => {
                        prop_assert!(fed.len() >= complete_len);
                        completed = Some(parsed);
                        break;
                    }
                    HttpParseProgress::Invalid(reason) => {
                        return Err(TestCaseError::fail(format!("unexpected invalid: {reason}")));
                    }
                }
            }
            let parsed = completed.ok_or_else(|| TestCaseError::fail("must complete"))?;
            prop_assert_eq!(parsed.status_code, 200);
            prop_assert_eq!(parsed.body, body);
        }

        #[test]
        fn chunked_incremental_parsing_completes_at_exact_trailer_end(
            chunks in prop::collection::vec(prop::collection::vec(any::<u8>(), 1..48), 0..6),
            has_trailer in any::<bool>(),
            extra in prop::collection::vec(any::<u8>(), 0..24),
            step in 1usize..23,
        ) {
            let mut wire = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: keep-alive\r\n\r\n".to_vec();
            let mut expected = Vec::new();
            for (idx, part) in chunks.iter().enumerate() {
                if idx % 2 == 0 {
                    wire.extend_from_slice(format!("{:x};ext=ok\r\n", part.len()).as_bytes());
                } else {
                    wire.extend_from_slice(format!("{:X}\r\n", part.len()).as_bytes());
                }
                wire.extend_from_slice(part);
                wire.extend_from_slice(b"\r\n");
                expected.extend_from_slice(part);
            }
            wire.extend_from_slice(b"0\r\n");
            if has_trailer {
                wire.extend_from_slice(b"X-Trailer-A: 1\r\nX-Trailer-B: two\r\n");
            }
            wire.extend_from_slice(b"\r\n");
            let complete_len = wire.len();
            wire.extend_from_slice(&extra);

            let mut fed = Vec::new();
            let mut completed: Option<ParsedHttpResponse> = None;
            for piece in wire.chunks(step) {
                fed.extend_from_slice(piece);
                match try_parse_http_response(&fed) {
                    HttpParseProgress::NeedMore { .. } => {
                        prop_assert!(fed.len() < complete_len);
                    }
                    HttpParseProgress::Complete(parsed) => {
                        prop_assert!(fed.len() >= complete_len);
                        completed = Some(parsed);
                        break;
                    }
                    HttpParseProgress::Invalid(reason) => {
                        return Err(TestCaseError::fail(format!("unexpected invalid: {reason}")));
                    }
                }
            }
            let parsed = completed.ok_or_else(|| TestCaseError::fail("must complete"))?;
            prop_assert_eq!(parsed.status_code, 200);
            prop_assert_eq!(parsed.body, expected);
        }

        #[test]
        fn arbitrary_bytes_http_response_parser_never_panics(
            raw in prop::collection::vec(any::<u8>(), 0..512),
        ) {
            let _ = try_parse_http_response(&raw);
            let _ = finalize_response_on_eof(&raw);
        }
    }
}
