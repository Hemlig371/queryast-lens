mod server;
mod tools;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{State, Window};
use tokio::{sync::oneshot, task::JoinHandle};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
pub struct McpState {
    server: tokio::sync::Mutex<Option<RunningServer>>,
    bridge: Arc<Bridge>,
}

struct RunningServer {
    stop: CancellationToken,
    task: JoinHandle<()>,
}

#[derive(Default)]
struct Bridge {
    next_id: AtomicU64,
    pending: Mutex<HashMap<String, oneshot::Sender<Reply>>>,
}

struct Pending(Arc<Bridge>, String);

impl Drop for Pending {
    fn drop(&mut self) {
        self.0.pending.lock().unwrap().remove(&self.1);
    }
}

#[derive(Serialize, Clone)]
struct Event<'a> {
    id: &'a str,
    generation: &'a str,
    command: &'a tools::Command,
}

#[derive(Deserialize)]
#[serde(tag = "ok", content = "value")]
pub enum Reply {
    #[serde(rename = "success")]
    Success(Value),
    #[serde(rename = "error")]
    Error(String),
}

fn check_window(window: &Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("INVALID_WINDOW".into())
    }
}

#[tauri::command]
pub async fn mcp_start(
    window: Window,
    state: State<'_, McpState>,
    generation: String,
    token: String,
) -> Result<(), String> {
    check_window(&window)?;
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("INVALID_TOKEN".into());
    }
    let mut slot = state.server.lock().await;
    if slot
        .as_ref()
        .is_some_and(|server| !server.task.is_finished())
    {
        return Err("MCP_ALREADY_RUNNING".into());
    }
    let listener = tokio::net::TcpListener::bind(server::ADDRESS)
        .await
        .map_err(|error| format!("{}: {error}", server::ADDRESS))?;
    let stop = CancellationToken::new();
    let dispatch_stop = stop.clone();
    let bridge = state.bridge.clone();
    let dispatch: tools::Dispatch = Arc::new(move |command| {
        let bridge = bridge.clone();
        let window = window.clone();
        let generation = generation.clone();
        let stop = dispatch_stop.clone();
        Box::pin(async move {
            if stop.is_cancelled() {
                return Err("MCP_STOPPED".into());
            }
            let id = bridge.next_id.fetch_add(1, Ordering::Relaxed).to_string();
            let (send, receive) = oneshot::channel();
            bridge.pending.lock().unwrap().insert(id.clone(), send);
            let _pending = Pending(bridge, id.clone());
            window
                .emit(
                    "lens-mcp-command",
                    Event {
                        id: &id,
                        generation: &generation,
                        command: &command,
                    },
                )
                .map_err(|_| "EDITOR_UNAVAILABLE".to_owned())?;
            tokio::select! {
                _ = stop.cancelled() => Err("MCP_STOPPED".into()),
                result = tokio::time::timeout(Duration::from_secs(30), receive) => match result {
                    Ok(Ok(Reply::Success(value))) => Ok(value),
                    Ok(Ok(Reply::Error(error))) => Err(error),
                    _ => Err("EDITOR_RESPONSE_TIMEOUT".into()),
                }
            }
        })
    });
    let task = tokio::spawn(server::serve(listener, token, dispatch, stop.clone()));
    *slot = Some(RunningServer { stop, task });
    Ok(())
}

#[tauri::command]
pub async fn mcp_stop(window: Window, state: State<'_, McpState>) -> Result<(), String> {
    check_window(&window)?;
    let mut slot = state.server.lock().await;
    if let Some(server) = slot.take() {
        server.stop.cancel();
        let _ = server.task.await;
    }
    Ok(())
}

#[tauri::command]
pub fn mcp_reply(
    window: Window,
    state: State<'_, McpState>,
    id: String,
    reply: Reply,
) -> Result<(), String> {
    check_window(&window)?;
    if let Some(send) = state.bridge.pending.lock().unwrap().remove(&id) {
        let _ = send.send(reply);
    }
    Ok(())
}
