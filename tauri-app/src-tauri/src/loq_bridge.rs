use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::{DateTime, Local};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::storage::Store;
use crate::windows;

const MAX_BODY_BYTES: usize = 256 * 1024;
const DEDUPE_WINDOW: Duration = Duration::from_secs(60);
const INBOX_POLL_INTERVAL: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorReport {
    pub event_type: String,
    pub source: String,
    pub kind: String,
    pub timestamp: String,
    pub task_id: String,
    pub workspace: String,
    pub agent_id: String,
    pub project_directory: String,
    pub loq_repo: String,
    pub prompt: String,
    pub error: String,
    pub exit_code: Option<i64>,
    pub log_file: String,
    pub log_tail: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionReport {
    pub event_type: String,
    pub source: String,
    pub task_id: String,
    pub workspace: String,
    pub agent_id: String,
    pub project_directory: String,
    pub output_files: Vec<String>,
    pub prompt: String,
    pub summary: String,
    pub finished_at: String,
    pub duration_sec: Option<f64>,
    pub log_file: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionNotice {
    pub title: String,
    pub headline: String,
    pub when: String,
    pub duration_label: String,
    pub primary_location: String,
    pub open_target: String,
    pub locations: Vec<String>,
    pub summary_preview: String,
    pub notification_body: String,
    pub brain_note: String,
}

struct BridgeState {
    store: Arc<Store>,
    app: AppHandle,
    seen: Mutex<HashMap<String, Instant>>,
    inbox_dir: PathBuf,
    port: u16,
}

pub fn start_loq_bridge(app: AppHandle, store: Arc<Store>) {
    let settings = store.get_settings();
    let port = std::env::var("WALLE_ERROR_BRIDGE_PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(settings.error_bridge_port);

    let inbox_dir = dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".loq")
        .join("walle_error_inbox");

    let state = Arc::new(BridgeState {
        store,
        app,
        seen: Mutex::new(HashMap::new()),
        inbox_dir,
        port,
    });

    // HTTP server task
    let http_state = state.clone();
    tauri::async_runtime::spawn(async move {
        let addr = format!("127.0.0.1:{}", http_state.port);
        let Ok(listener) = TcpListener::bind(&addr).await else {
            return;
        };
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                continue;
            };
            let st = http_state.clone();
            tokio::spawn(async move {
                handle_http_connection(stream, st).await;
            });
        }
    });

    // File inbox poller task
    let poll_state = state.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(750)).await;
        drain_inbox(&poll_state);
        let mut interval = tokio::time::interval(INBOX_POLL_INTERVAL);
        loop {
            interval.tick().await;
            drain_inbox(&poll_state);
        }
    });
}

async fn handle_http_connection(mut stream: TcpStream, state: Arc<BridgeState>) {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    let mut header_end = None;

    while buf.len() < MAX_BODY_BYTES + 16384 {
        let Ok(n) = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut tmp)).await
        else {
            return;
        };
        let Ok(n) = n else { return };
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
        if header_end.is_none() {
            if let Some(pos) = find_subsequence(&buf, b"\r\n\r\n") {
                header_end = Some(pos + 4);
                break;
            }
        }
    }

    let Some(body_start) = header_end else {
        return;
    };
    let header_str = String::from_utf8_lossy(&buf[..body_start]).into_owned();
    let mut lines = header_str.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_path = parts.next().unwrap_or("/");
    let url_path = raw_path.split('?').next().unwrap_or("/");

    let mut origin = String::new();
    let mut content_length: usize = 0;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let kl = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if kl == "origin" {
                origin = val.to_string();
            } else if kl == "content-length" {
                content_length = val.parse::<usize>().unwrap_or(0);
            }
        }
    }

    if content_length > MAX_BODY_BYTES {
        write_json_response(
            &mut stream,
            413,
            &origin,
            &json!({ "ok": false, "error": "Payload too large" }),
        )
        .await;
        return;
    }

    let mut body = buf[body_start..].to_vec();
    while body.len() < content_length {
        let Ok(Ok(n)) = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut tmp)).await
        else {
            break;
        };
        if n == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..n]);
        if body.len() > MAX_BODY_BYTES {
            write_json_response(
                &mut stream,
                413,
                &origin,
                &json!({ "ok": false, "error": "Payload too large" }),
            )
            .await;
            return;
        }
    }
    body.truncate(content_length);

    if method == "OPTIONS" {
        let cors = cors_header(&origin);
        let resp = format!(
            "HTTP/1.1 204 No Content\r\n{cors}Access-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, X-LOQ-Source\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        let _ = stream.write_all(resp.as_bytes()).await;
        return;
    }

    match (method, url_path) {
        ("GET", "/api/health") => {
            let s = state.store.get_settings();
            write_json_response(
                &mut stream,
                200,
                &origin,
                &json!({
                    "ok": true,
                    "service": "wall-e-loq-bridge",
                    "port": state.port,
                    "autoFixEnabled": s.loq_auto_fix,
                    "notifyEnabled": s.loq_notify_on_complete
                }),
            )
            .await;
        }
        ("POST", "/api/loq-error") => {
            let raw_text = String::from_utf8_lossy(&body);
            let parsed: Result<Value, _> = if raw_text.trim().is_empty() {
                Ok(json!({}))
            } else {
                serde_json::from_str(&raw_text)
            };
            match parsed {
                Ok(val) => {
                    let (code, payload) = ingest_error(&state, &val);
                    write_json_response(&mut stream, code, &origin, &payload).await;
                }
                Err(_) => {
                    write_json_response(
                        &mut stream,
                        400,
                        &origin,
                        &json!({ "ok": false, "error": "Invalid JSON payload" }),
                    )
                    .await;
                }
            }
        }
        ("POST", "/api/loq-complete") => {
            let raw_text = String::from_utf8_lossy(&body);
            let parsed: Result<Value, _> = if raw_text.trim().is_empty() {
                Ok(json!({}))
            } else {
                serde_json::from_str(&raw_text)
            };
            match parsed {
                Ok(val) => {
                    let (code, payload) = ingest_completion(&state, &val);
                    write_json_response(&mut stream, code, &origin, &payload).await;
                }
                Err(_) => {
                    write_json_response(
                        &mut stream,
                        400,
                        &origin,
                        &json!({ "ok": false, "error": "Invalid JSON payload" }),
                    )
                    .await;
                }
            }
        }
        _ => {
            write_json_response(
                &mut stream,
                404,
                &origin,
                &json!({ "ok": false, "error": "Not found" }),
            )
            .await;
        }
    }
}

fn is_allowed_origin(origin: &str) -> bool {
    if origin.is_empty() {
        return false;
    }
    origin == "tauri://localhost"
        || origin == "http://tauri.localhost"
        || origin.starts_with("http://127.0.0.1")
        || origin.starts_with("http://localhost")
        || origin.starts_with("https://127.0.0.1")
        || origin.starts_with("https://localhost")
}

fn cors_header(origin: &str) -> String {
    if is_allowed_origin(origin) {
        format!("Access-Control-Allow-Origin: {origin}\r\nVary: Origin\r\n")
    } else {
        String::new()
    }
}

async fn write_json_response(stream: &mut TcpStream, status: u16, origin: &str, payload: &Value) {
    let reason = match status {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        404 => "Not Found",
        413 => "Payload Too Large",
        _ => "OK",
    };
    let body = serde_json::to_string(payload).unwrap_or_else(|_| "{}".into());
    let cors = cors_header(origin);
    let resp = format!(
        "HTTP/1.1 {status} {reason}\r\n{cors}Access-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, X-LOQ-Source\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes()).await;
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn drain_inbox(state: &BridgeState) {
    let Ok(entries) = fs::read_dir(&state.inbox_dir) else {
        return;
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("json"))
        .collect();
    files.sort();
    files.truncate(15);

    for file in files {
        let raw_res = fs::read_to_string(&file);
        let _ = fs::remove_file(&file);
        let Ok(raw) = raw_res else { continue };
        let Ok(val) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let is_completion = val.get("event_type").and_then(|v| v.as_str()) == Some("completed")
            || val.get("eventType").and_then(|v| v.as_str()) == Some("completed");
        if is_completion {
            let _ = ingest_completion(state, &val);
        } else {
            let _ = ingest_error(state, &val);
        }
    }
}

fn check_and_record_seen(state: &BridgeState, fp: &str) -> bool {
    let mut seen = state.seen.lock().unwrap();
    let now = Instant::now();
    seen.retain(|_, ts| now.duration_since(*ts) <= DEDUPE_WINDOW);
    if seen.contains_key(fp) {
        return true;
    }
    seen.insert(fp.to_string(), now);
    false
}

fn ingest_error(state: &BridgeState, raw: &Value) -> (u16, Value) {
    if !state.store.get_settings().loq_auto_fix {
        return (200, json!({ "ok": false, "accepted": false, "reason": "disabled" }));
    }
    let Some(report) = normalize_report(raw) else {
        return (400, json!({ "ok": false, "accepted": false, "reason": "invalid_report" }));
    };
    let fp = sha1_hex(&format!(
        "error|{}|{}|{}|{}|{}",
        report.kind,
        report.task_id,
        report.workspace,
        report.agent_id,
        report.error.chars().take(300).collect::<String>()
    ));
    if check_and_record_seen(state, &fp) {
        return (
            202,
            json!({ "ok": true, "accepted": true, "deduplicated": true, "fingerprint": fp }),
        );
    }

    let summary = format_error_summary(&report);
    let prompt = format_error_prompt(&report);
    windows::show_chat(&state.app);
    let _ = state.app.emit(
        "chat:auto-message",
        json!({
            "summary": summary,
            "prompt": prompt,
            "report": report,
            "mode": "chat",
        }),
    );
    (
        202,
        json!({ "ok": true, "accepted": true, "deduplicated": false, "fingerprint": fp }),
    )
}

fn ingest_completion(state: &BridgeState, raw: &Value) -> (u16, Value) {
    if !state.store.get_settings().loq_notify_on_complete {
        return (200, json!({ "ok": false, "accepted": false, "reason": "disabled" }));
    }
    let Some(completion) = normalize_completion(raw) else {
        return (400, json!({ "ok": false, "accepted": false, "reason": "invalid_completion" }));
    };
    let first_loc = completion
        .output_files
        .first()
        .cloned()
        .unwrap_or_else(|| completion.project_directory.clone());
    let fp = sha1_hex(&format!(
        "completed|{}|{}|{}|{}",
        completion.task_id, completion.workspace, completion.finished_at, first_loc
    ));
    if check_and_record_seen(state, &fp) {
        return (
            202,
            json!({ "ok": true, "accepted": true, "deduplicated": true, "fingerprint": fp }),
        );
    }

    let notice = format_completion_notice(&completion);
    let _ = state
        .store
        .record_exchange("loq-notify", "chat", "", &notice.brain_note, 0);

    let _ = state
        .app
        .notification()
        .builder()
        .title(&notice.title)
        .body(&notice.notification_body)
        .show();

    windows::show_chat(&state.app);
    let _ = state.app.emit(
        "chat:loq-complete",
        json!({
            "completion": completion,
            "notice": notice,
        }),
    );

    (
        202,
        json!({ "ok": true, "accepted": true, "deduplicated": false, "fingerprint": fp }),
    )
}

fn trim_field(v: Option<&Value>, max_len: usize) -> String {
    let raw = match v {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    };
    if raw.chars().count() <= max_len {
        raw
    } else {
        let cut: String = raw.chars().take(max_len).collect();
        format!("{}... [truncated]", cut.trim_end())
    }
}

pub fn normalize_report(raw: &Value) -> Option<ErrorReport> {
    let obj = raw.as_object()?;
    let error = trim_field(obj.get("error").or_else(|| obj.get("message")), 3000);
    if error.is_empty() {
        return None;
    }
    let str_or = |keys: &[&str], default: &str, max_len: usize| {
        for k in keys {
            let s = trim_field(obj.get(*k), max_len);
            if !s.is_empty() {
                return s;
            }
        }
        default.to_string()
    };
    let exit_code = obj
        .get("exit_code")
        .or_else(|| obj.get("exitCode"))
        .and_then(|v| v.as_i64());

    Some(ErrorReport {
        event_type: "error".into(),
        source: str_or(&["source"], "loq", 40),
        kind: str_or(&["kind"], "unknown_error", 80),
        timestamp: str_or(&["timestamp"], &chrono::Utc::now().to_rfc3339(), 64),
        task_id: str_or(&["task_id", "taskId"], "", 120),
        workspace: str_or(&["workspace"], "", 40),
        agent_id: str_or(&["agent_id", "agentId"], "", 60),
        project_directory: str_or(&["project_directory", "projectDirectory"], "", 400),
        loq_repo: str_or(&["loq_repo", "loqRepo"], "", 400),
        prompt: str_or(&["prompt"], "", 1200),
        error,
        exit_code,
        log_file: str_or(&["log_file", "logFile"], "", 400),
        log_tail: str_or(&["log_tail", "logTail"], "", 3500),
        status: str_or(&["status"], "failed", 40),
    })
}

pub fn normalize_completion(raw: &Value) -> Option<CompletionReport> {
    let obj = raw.as_object()?;
    let summary = trim_field(obj.get("summary").or_else(|| obj.get("message")), 1500);
    let raw_outputs = obj
        .get("output_files")
        .or_else(|| obj.get("outputFiles"))
        .and_then(|v| v.as_array());
    let mut output_files = Vec::new();
    let mut seen = HashSet::new();
    if let Some(arr) = raw_outputs {
        for item in arr {
            let clean = trim_field(Some(item), 500);
            if !clean.is_empty() && seen.insert(clean.to_lowercase()) {
                output_files.push(clean);
            }
            if output_files.len() >= 10 {
                break;
            }
        }
    }
    let str_or = |keys: &[&str], default: &str, max_len: usize| {
        for k in keys {
            let s = trim_field(obj.get(*k), max_len);
            if !s.is_empty() {
                return s;
            }
        }
        default.to_string()
    };
    let project_directory = str_or(&["project_directory", "projectDirectory"], "", 400);
    if summary.is_empty() && output_files.is_empty() && project_directory.is_empty() {
        return None;
    }
    let duration_sec = obj
        .get("duration_sec")
        .or_else(|| obj.get("durationSec"))
        .and_then(|v| v.as_f64())
        .filter(|d| d.is_finite() && *d >= 0.0)
        .map(|d| (d * 10.0).round() / 10.0);

    Some(CompletionReport {
        event_type: "completed".into(),
        source: str_or(&["source"], "loq", 40),
        task_id: str_or(&["task_id", "taskId"], "", 120),
        workspace: str_or(&["workspace"], "work", 40),
        agent_id: str_or(&["agent_id", "agentId"], "", 60),
        project_directory,
        output_files,
        prompt: str_or(&["prompt"], "", 600),
        summary,
        finished_at: str_or(
            &["finished_at", "finishedAt", "timestamp"],
            &chrono::Utc::now().to_rfc3339(),
            64,
        ),
        duration_sec,
        log_file: str_or(&["log_file", "logFile"], "", 400),
    })
}

fn format_duration(seconds: Option<f64>) -> String {
    let Some(sec) = seconds else {
        return String::new();
    };
    let total = sec.round() as u64;
    if total < 60 {
        return format!("{total}s");
    }
    let mins = total / 60;
    let rem = total % 60;
    if mins < 60 {
        return if rem > 0 {
            format!("{mins}m {rem}s")
        } else {
            format!("{mins}m")
        };
    }
    let hrs = mins / 60;
    let rem_m = mins % 60;
    if rem_m > 0 {
        format!("{hrs}h {rem_m}m")
    } else {
        format!("{hrs}h")
    }
}

fn format_local_time(iso: &str) -> String {
    if let Ok(dt) = DateTime::parse_from_rfc3339(iso) {
        let local: DateTime<Local> = dt.with_timezone(&Local);
        return local.format("%b %-d, %-I:%M %p").to_string();
    }
    if iso.is_empty() {
        "just now".into()
    } else {
        iso.to_string()
    }
}

fn workspace_label(ws: &str) -> String {
    match ws.to_lowercase().as_str() {
        "video" => "Video".into(),
        "slides" => "PowerPoint".into(),
        "docs" => "Document".into(),
        "image" => "Image".into(),
        "research" => "Research".into(),
        "" => "Work".into(),
        _ => ws.to_string(),
    }
}

fn format_completion_notice(c: &CompletionReport) -> CompletionNotice {
    let ws = workspace_label(&c.workspace);
    let when = format_local_time(&c.finished_at);
    let duration_label = format_duration(c.duration_sec);
    let primary = c
        .output_files
        .first()
        .cloned()
        .filter(|s| !s.is_empty())
        .or_else(|| (!c.project_directory.is_empty()).then(|| c.project_directory.clone()))
        .unwrap_or_else(|| "LOQ Projects folder".into());
    let open_target = c
        .output_files
        .first()
        .cloned()
        .unwrap_or_else(|| c.project_directory.clone());
    let dur_part = if duration_label.is_empty() {
        String::new()
    } else {
        format!(" (took {duration_label})")
    };
    let headline = format!("LOQ finished your {ws} work at {when}{dur_part}!");
    let first_summary = c
        .summary
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim()
        .to_string();
    let summary_preview = trim_field(Some(&Value::String(first_summary)), 260);
    let locations: Vec<String> = if !c.output_files.is_empty() {
        c.output_files.iter().take(4).cloned().collect()
    } else if !c.project_directory.is_empty() {
        vec![c.project_directory.clone()]
    } else {
        vec![]
    };
    let notification_body = format!("Finished at {when}{dur_part}\nSaved at: {primary}");
    let locs_str = if locations.is_empty() {
        primary.clone()
    } else {
        locations.join(", ")
    };
    let mut brain_parts = vec![
        format!("LOQ finished a {ws} job at {when}{dur_part}."),
        format!("Saved at: {locs_str}."),
    ];
    if !summary_preview.is_empty() {
        brain_parts.push(format!("Summary: {summary_preview}"));
    }

    CompletionNotice {
        title: format!("LOQ Finished ({ws})"),
        headline,
        when,
        duration_label,
        primary_location: primary,
        open_target,
        locations,
        summary_preview,
        notification_body,
        brain_note: brain_parts.join(" "),
    }
}

fn format_error_summary(r: &ErrorReport) -> String {
    let first = r
        .error
        .lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or(&r.error);
    let mut tags = vec![r.kind.replace('_', " ")];
    if !r.workspace.is_empty() {
        tags.push(r.workspace.clone());
    }
    if !r.agent_id.is_empty() {
        tags.push(r.agent_id.clone());
    }
    let clean = trim_field(Some(&Value::String(first.to_string())), 220);
    format!("LOQ auto-reported an error ({}): {clean}", tags.join(" · "))
}

fn format_error_prompt(r: &ErrorReport) -> String {
    let repo = if r.loq_repo.is_empty() {
        r"C:\Users\cagat\Desktop\Project\LOQ"
    } else {
        &r.loq_repo
    };
    let mut lines = vec![
        "LOQ automatically sent this error report for you to diagnose and fix:".to_string(),
        format!("Kind: {}", r.kind),
    ];
    if !r.task_id.is_empty() {
        lines.push(format!("Task ID: {}", r.task_id));
    }
    if !r.workspace.is_empty() {
        lines.push(format!("Workspace: {}", r.workspace));
    }
    if !r.agent_id.is_empty() {
        lines.push(format!("Agent: {}", r.agent_id));
    }
    if let Some(code) = r.exit_code {
        lines.push(format!("Exit code: {code}"));
    }
    if !r.project_directory.is_empty() {
        lines.push(format!("Project folder: {}", r.project_directory));
    }
    if !r.log_file.is_empty() {
        lines.push(format!("Log file: {}", r.log_file));
    }
    lines.push(format!("LOQ repo: {repo}"));
    lines.push(format!("Error:\n{}", r.error));
    if !r.prompt.is_empty() {
        lines.push(format!("User prompt that triggered it:\n{}", r.prompt));
    }
    if !r.log_tail.is_empty() {
        lines.push(format!("Recent log tail:\n{}", r.log_tail));
    }
    lines.push("Please inspect the root cause in LOQ, fix any bug or configuration issue, run the relevant tests/build, restart LOQ if you changed LOQ code (only if no other LOQ work task is running), and reply briefly with what went wrong and what you fixed.".into());
    lines.join("\n\n")
}

fn sha1_hex(input: &str) -> String {
    let mut hasher = Sha1::new();
    hasher.update(input.as_bytes());
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_error_and_completion() {
        let rep = normalize_report(&json!({ "kind": "render_fail", "error": "boom" })).unwrap();
        assert_eq!(rep.kind, "render_fail");
        assert!(format_error_summary(&rep).contains("render fail"));

        let comp = normalize_completion(&json!({
            "workspace": "video",
            "output_files": ["C:\\out.mp4"],
            "duration_sec": 75.4
        }))
        .unwrap();
        let notice = format_completion_notice(&comp);
        assert_eq!(notice.duration_label, "1m 15s");
        assert_eq!(notice.title, "LOQ Finished (Video)");
    }
}
