use super::tools::{Dispatch, LensTools};
use http_body_util::{combinators::BoxBody, BodyExt, Full, Limited};
use hyper::{
    body::{Bytes, Incoming},
    header,
    server::conn::http1,
    service::service_fn,
    Request, Response, StatusCode,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use rmcp::transport::streamable_http_server::{
    session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
};
use std::{convert::Infallible, sync::Arc, time::Duration};
use subtle::ConstantTimeEq;
use tokio::{net::TcpListener, task::JoinSet};
use tokio_util::sync::CancellationToken;

pub const ADDRESS: &str = "127.0.0.1:48292";
const MAX_REQUEST: usize = 4 * 1024 * 1024;
const MAX_CONNECTIONS: usize = 32;
type Body = BoxBody<Bytes, Infallible>;
type Service = StreamableHttpService<LensTools, LocalSessionManager>;

fn reject(status: StatusCode, message: &'static str) -> Response<Body> {
    let mut response = Response::new(Full::new(Bytes::from_static(message.as_bytes())).boxed());
    *response.status_mut() = status;
    if status == StatusCode::UNAUTHORIZED {
        response.headers_mut().insert(
            header::WWW_AUTHENTICATE,
            header::HeaderValue::from_static("Bearer"),
        );
    }
    response
}

async fn route(request: Request<Incoming>, service: Service, bearer: Arc<str>) -> Response<Body> {
    let headers = request.headers();
    let host = headers.get(header::HOST);
    if request.uri().authority().is_some()
        || headers.get_all(header::HOST).iter().count() != 1
        || host.and_then(|value| value.to_str().ok()) != Some(ADDRESS)
    {
        return reject(StatusCode::FORBIDDEN, "Invalid Host");
    }
    if headers.get_all(header::ORIGIN).iter().count() > 1
        || headers
            .get(header::ORIGIN)
            .is_some_and(|origin| origin != "http://127.0.0.1:48292")
    {
        return reject(StatusCode::FORBIDDEN, "Invalid Origin");
    }
    if headers.get_all(header::AUTHORIZATION).iter().count() != 1
        || !headers
            .get(header::AUTHORIZATION)
            .is_some_and(|value| value.as_bytes().ct_eq(bearer.as_bytes()).into())
    {
        return reject(StatusCode::UNAUTHORIZED, "Bearer authorization required");
    }
    if request.uri().path() != "/mcp" {
        return reject(StatusCode::NOT_FOUND, "Not Found");
    }
    let (mut parts, body) = request.into_parts();
    parts.headers.remove(header::AUTHORIZATION);
    let bytes = match tokio::time::timeout(
        Duration::from_secs(10),
        Limited::new(body, MAX_REQUEST).collect(),
    )
    .await
    {
        Ok(Ok(body)) => body.to_bytes(),
        Ok(Err(err)) if err.is::<http_body_util::LengthLimitError>() => {
            return reject(StatusCode::PAYLOAD_TOO_LARGE, "MCP message exceeds 4 MiB");
        }
        Ok(Err(_)) => return reject(StatusCode::BAD_REQUEST, "Invalid MCP message body"),
        Err(_) => return reject(StatusCode::REQUEST_TIMEOUT, "MCP message body timeout"),
    };
    service
        .handle(Request::from_parts(parts, Full::new(bytes)))
        .await
}

pub async fn serve(
    listener: TcpListener,
    token: String,
    dispatch: Dispatch,
    stop: CancellationToken,
) {
    let bearer: Arc<str> = format!("Bearer {token}").into();
    let token: Arc<str> = token.into();
    // Stateless Streamable HTTP allows Jan to retain its endpoint and credentials across restarts.
    let service = Service::new(
        move || Ok(LensTools::new(dispatch.clone(), token.clone())),
        Arc::default(),
        StreamableHttpServerConfig {
            stateful_mode: false,
            sse_keep_alive: None,
        },
    );
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            biased;
            _ = stop.cancelled() => break,
            _ = connections.join_next(), if !connections.is_empty() => {},
            accepted = listener.accept(), if connections.len() < MAX_CONNECTIONS => {
                let Ok((stream, _)) = accepted else { break };
                let service = service.clone();
                let bearer = bearer.clone();
                connections.spawn(async move {
                    let _ = http1::Builder::new()
                        .timer(TokioTimer::new())
                        .header_read_timeout(Duration::from_secs(10))
                        .keep_alive(false)
                        .serve_connection(TokioIo::new(stream), service_fn(move |request| {
                            let service = service.clone();
                            let bearer = bearer.clone();
                            async move { Ok::<_, Infallible>(route(request, service, bearer).await) }
                        }))
                        .await;
                });
            }
        }
    }
    drop(listener);
    connections.shutdown().await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpStream,
    };

    const TOKEN: &str = "transport-test-token";

    async fn request(
        addr: &str,
        host: &str,
        token: Option<&str>,
        origin: Option<&str>,
        message: Value,
    ) -> String {
        let body = message.to_string();
        let mut stream = TcpStream::connect(addr).await.unwrap();
        let auth = token.map_or(String::new(), |token| {
            format!("Authorization: Bearer {token}\r\n")
        });
        let origin = origin.map_or(String::new(), |origin| format!("Origin: {origin}\r\n"));
        let request = format!(
            "POST /mcp HTTP/1.1\r\nHost: {host}\r\n{auth}{origin}Accept: application/json, text/event-stream\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(request.as_bytes()).await;
        let mut response = Vec::new();
        let _ = stream.read_to_end(&mut response).await;
        String::from_utf8(response).unwrap()
    }

    fn rpc(method: &str, params: Value) -> Value {
        json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
    }

    fn result(response: &str) -> Value {
        let body = response.split_once("\r\n\r\n").unwrap().1;
        let value = body
            .lines()
            .find_map(|line| line.strip_prefix("data: "))
            .unwrap_or(body);
        serde_json::from_str::<Value>(value).unwrap()["result"].clone()
    }

    #[tokio::test]
    async fn streamable_http_lifecycle_security_and_tools() {
        let dispatch: Dispatch = Arc::new(|command| {
            Box::pin(async move {
                let encoded = serde_json::to_value(command).unwrap();
                if encoded["args"]["query_id"] == "error" {
                    return Err("QUERY_NOT_FOUND".into());
                }
                if encoded["args"]["query_id"] == "echo" {
                    return Ok(json!({ "payload": TOKEN }));
                }
                if encoded["args"]["query_id"] == "large" {
                    return Ok(json!({ "payload": "x".repeat(super::super::tools::MAX_RESPONSE) }));
                }
                Ok(json!({ "dispatched": encoded["tool"] }))
            })
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        assert!(listener.local_addr().unwrap().ip().is_loopback());
        assert!(TcpListener::bind(&addr).await.is_err());
        let stop = CancellationToken::new();
        let task = tokio::spawn(serve(
            listener,
            TOKEN.to_owned(),
            dispatch.clone(),
            stop.clone(),
        ));

        let init = rpc(
            "initialize",
            json!({
                "protocolVersion":"2025-06-18", "capabilities":{}, "clientInfo":{"name":"protocol-test", "version":"1"}
            }),
        );
        for token in [None, Some("wrong")] {
            assert!(request(&addr, ADDRESS, token, None, init.clone())
                .await
                .starts_with("HTTP/1.1 401"));
        }
        assert!(
            request(&addr, "example.com", Some(TOKEN), None, init.clone())
                .await
                .starts_with("HTTP/1.1 403")
        );
        assert!(request(
            &addr,
            ADDRESS,
            Some(TOKEN),
            Some("https://example.com"),
            init.clone()
        )
        .await
        .starts_with("HTTP/1.1 403"));

        let connect = |message| request(&addr, ADDRESS, Some(TOKEN), None, message);
        assert!(result(&connect(init.clone()).await)["capabilities"]["tools"].is_object());
        let initialized = json!({"jsonrpc": "2.0", "method": "notifications/initialized"});
        assert!(connect(initialized).await.starts_with("HTTP/1.1 202"));
        let listed = result(&connect(rpc("tools/list", json!({}))).await);
        let tools = listed["tools"].as_array().unwrap();
        let execute = tools.iter().find(|tool| tool["name"] == "execute_selection").unwrap();
        assert!(execute["inputSchema"]["required"].as_array().unwrap().contains(&json!("sql")));
        assert!(!execute["inputSchema"]["required"].as_array().unwrap().contains(&json!("range")));
        let calls = [
            ("get_active_tab", json!({})),
            (
                "edit_tab",
                json!({"operation":"replace_range", "text":"a", "from":0, "to":1}),
            ),
            ("get_schema", json!({})),
            ("execute_selection", json!({"range":{"from":0,"to":1},"sql":"a"})),
            ("get_query_result", json!({})),
            ("wait_for_query", json!({"query_id":"1"})),
            ("cancel_query", json!({"query_id":"1"})),
        ];
        assert_eq!(tools.len(), calls.len());
        for (name, arguments) in calls {
            let descriptor = tools.iter().find(|tool| tool["name"] == name).unwrap();
            assert_eq!(descriptor["inputSchema"]["type"], "object");
            let reply = connect(rpc(
                "tools/call",
                json!({"name":name, "arguments":arguments}),
            ))
            .await;
            assert_eq!(
                result(&reply)["structuredContent"]["dispatched"],
                name,
                "{reply}"
            );
        }
        for (id, message) in [
            ("error", "QUERY_NOT_FOUND"),
            ("large", "RESPONSE_TOO_LARGE"),
            ("echo", "RESPONSE_CONTAINS_RESERVED_TOKEN"),
        ] {
            let reply = connect(rpc(
                "tools/call",
                json!({"name":"get_query_result","arguments":{"query_id":id}}),
            ))
            .await;
            assert!(!reply.contains(TOKEN));
            assert_eq!(result(&reply)["isError"], true);
            assert_eq!(result(&reply)["content"][0]["text"], message);
        }
        let oversized = connect(rpc(
            "tools/call",
            json!({
                "name":"edit_tab", "arguments":{"operation":"append","text":"x".repeat(MAX_REQUEST)}
            }),
        ))
        .await;
        assert!(oversized.starts_with("HTTP/1.1 413"), "{oversized}");

        stop.cancel();
        task.await.unwrap();
        assert!(TcpStream::connect(&addr).await.is_err());

        for _ in 0..2 {
            let listener = TcpListener::bind(&addr).await.unwrap();
            let stop = CancellationToken::new();
            let task = tokio::spawn(serve(
                listener,
                TOKEN.to_owned(),
                dispatch.clone(),
                stop.clone(),
            ));
            assert!(result(&connect(init.clone()).await)["capabilities"]["tools"].is_object());
            stop.cancel();
            task.await.unwrap();
            assert!(TcpStream::connect(&addr).await.is_err());
        }
    }
}
