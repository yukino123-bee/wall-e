mod agents;
mod loq_bridge;
mod memory_engine;
mod orchestrator;
mod platform;
mod skills;
mod snip;
mod storage;
mod windows;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use memory_engine::{MemoryStats, RecallHit, SharedMemoryEngine, SyncStats};
use orchestrator::{AgentsUpdatedPayload, Orchestrator, SendPayload};
use snip::{SelectionRect, SnipManager};
use storage::Store;
use windows::ToggleDragState;

struct HotkeyState(AtomicBool);

#[tauri::command]
fn get_info(orch: State<'_, Arc<Orchestrator>>, hk: State<'_, HotkeyState>) -> Value {
    orchestrator::build_app_info(&orch, hk.0.load(Ordering::SeqCst))
}

#[tauri::command]
async fn refresh_agents(
    app: AppHandle,
    orch: State<'_, Arc<Orchestrator>>,
) -> Result<AgentsUpdatedPayload, String> {
    let agents = orch.refresh_agents().await;
    let selected = orch.pick_valid_agent(Some(&agents));
    let payload = AgentsUpdatedPayload {
        agents,
        selected,
        detecting: false,
    };
    let _ = app.emit("agents:updated", payload.clone());
    Ok(payload)
}

#[tauri::command]
fn select_agent(
    orch: State<'_, Arc<Orchestrator>>,
    id: String,
    confirmed: Option<bool>,
    dont_ask_again: Option<bool>,
) -> Value {
    let current = orch.pick_valid_agent(None);
    if !orch.agent_list().iter().any(|a| a.id == id) {
        return json!({ "ok": false, "id": current });
    }
    if confirmed.unwrap_or(false) {
        let _ = orch.confirm_agent_permission(&id, dont_ask_again.unwrap_or(false));
    } else if orch.needs_permission_confirm(&id) {
        let label = orch
            .get_agent(&id)
            .map(|d| {
                let raw = if !d.group.is_empty() { d.group } else { d.label };
                raw.trim_end_matches(" (no prompts)").to_string()
            })
            .unwrap_or_else(|| id.clone());
        return json!({
            "ok": false,
            "needsConfirm": true,
            "id": current,
            "pendingId": id,
            "agentLabel": label,
        });
    }
    match orch.set_selected_agent(&id) {
        Ok(sel) => json!({ "ok": true, "id": sel }),
        Err(_) => json!({ "ok": false, "id": current }),
    }
}

#[tauri::command]
fn set_skills(orch: State<'_, Arc<Orchestrator>>, names: Vec<String>) -> Vec<String> {
    orchestrator::sanitize_skills(&orch, names).unwrap_or_default()
}

#[tauri::command]
fn chat_send(
    app: AppHandle,
    orch: State<'_, Arc<Orchestrator>>,
    payload: SendPayload,
) -> Result<Value, String> {
    let text = payload.text.unwrap_or_default().trim().to_string();
    let images: Vec<String> = payload
        .images
        .unwrap_or_default()
        .into_iter()
        .filter(|s| s.starts_with("data:image/png;base64,"))
        .collect();
    if text.is_empty() && images.is_empty() {
        return Ok(json!({ "ok": true }));
    }
    let agent_id = orch.pick_valid_agent(None);
    if orch.needs_permission_confirm(&agent_id) {
        let label = orch
            .get_agent(&agent_id)
            .map(|d| {
                let raw = if !d.group.is_empty() { d.group } else { d.label };
                raw.trim_end_matches(" (no prompts)").to_string()
            })
            .unwrap_or_else(|| agent_id.clone());
        return Ok(json!({
            "ok": false,
            "needsConfirm": true,
            "pendingId": agent_id,
            "agentLabel": label
        }));
    }
    let mode = match payload.mode.as_deref() {
        Some("run") => "run".to_string(),
        Some("research") => "research".to_string(),
        _ => "chat".to_string(),
    };

    let orch_arc = orch.inner().clone();
    tauri::async_runtime::spawn(async move {
        let _ = orch_arc.run_chat_turn(app, text, images, mode).await;
    });
    Ok(json!({ "ok": true }))
}

#[tauri::command]
fn confirm_cli_permission(
    orch: State<'_, Arc<Orchestrator>>,
    id: String,
    dont_ask_again: bool,
) -> Result<bool, String> {
    orch.confirm_agent_permission(&id, dont_ask_again)?;
    Ok(true)
}

#[tauri::command]
fn chat_stop(orch: State<'_, Arc<Orchestrator>>) {
    orch.kill_cli(true);
}

#[tauri::command]
fn chat_new(app: AppHandle, orch: State<'_, Arc<Orchestrator>>) {
    orch.reset_chat();
    let _ = app.emit("toggle:working", false);
    let _ = app.emit("chat:reset", ());
}

#[tauri::command]
fn chat_close(app: AppHandle) {
    if let Some(chat) = app.get_webview_window("chat") {
        let _ = chat.hide();
    }
}

#[tauri::command]
fn chat_show(app: AppHandle) {
    windows::show_chat(&app);
}

#[tauri::command]
fn toggle_drag_start(app: AppHandle, x: f64, y: f64) {
    windows::toggle_drag_start(&app, x, y);
}

#[tauri::command]
fn toggle_drag_move(app: AppHandle, x: f64, y: f64) {
    windows::toggle_drag_move(&app, x, y);
}

#[tauri::command]
fn toggle_drag_end(app: AppHandle) {
    windows::toggle_drag_end(&app);
}

#[tauri::command]
fn toggle_click(app: AppHandle) {
    windows::toggle_chat(&app);
}

#[tauri::command]
fn toggle_menu(app: AppHandle) -> Result<(), String> {
    windows::show_toggle_menu(&app)
}

#[tauri::command]
fn start_snip(app: AppHandle, snip: State<'_, SnipManager>) {
    snip.start_snip(app);
}

#[tauri::command]
fn snip_get_image(snip: State<'_, SnipManager>) -> Option<String> {
    snip.current_data_url()
}

#[tauri::command]
fn snip_ready(app: AppHandle, snip: State<'_, SnipManager>) {
    snip.snip_ready(&app);
}

#[tauri::command]
fn snip_done(app: AppHandle, snip: State<'_, SnipManager>, rect: SelectionRect) {
    snip.finish_snip(&app, rect);
}

#[tauri::command]
fn snip_cancel(app: AppHandle, snip: State<'_, SnipManager>) {
    snip.end_snip(&app, None);
}

#[tauri::command]
fn read_clipboard_image() -> Option<String> {
    snip::read_clipboard_png_data_url()
}

#[tauri::command]
fn reveal_path(target_path: String) -> Value {
    match platform::reveal_path(&target_path) {
        Ok(()) => json!({ "ok": true }),
        Err(err) => json!({ "ok": false, "error": err }),
    }
}

#[tauri::command]
fn memory_search(
    mem: State<'_, Arc<SharedMemoryEngine>>,
    query: String,
    kind: Option<String>,
    limit: Option<usize>,
) -> Vec<RecallHit> {
    mem.search(&query, kind.as_deref(), limit.unwrap_or(8))
}

#[tauri::command]
fn memory_stats(mem: State<'_, Arc<SharedMemoryEngine>>) -> MemoryStats {
    mem.stats()
}

#[tauri::command]
async fn memory_sync(
    mem: State<'_, Arc<SharedMemoryEngine>>,
    orch: State<'_, Arc<Orchestrator>>,
) -> Result<SyncStats, String> {
    let engine = mem.inner().clone();
    let extra = default_repo_graph_files(&orch.wall_e_dir);
    tokio::task::spawn_blocking(move || {
        let stats = engine.validate_and_sync(&extra);
        let _ = engine.consolidate();
        stats
    })
    .await
    .map_err(|e| e.to_string())
}

fn default_repo_graph_files(wall_e_dir: &PathBuf) -> Vec<PathBuf> {
    let mut files = vec![wall_e_dir.join("graphify-out").join("graph.json")];
    if let Some(home) = dirs::home_dir() {
        let project_root = home.join("Desktop").join("Project");
        if let Ok(entries) = std::fs::read_dir(&project_root) {
            for ent in entries.flatten() {
                let g = ent.path().join("graphify-out").join("graph.json");
                if g.is_file() {
                    files.push(g);
                }
            }
        }
    }
    files
}

pub fn run() {
    let user_data_dir = platform::user_data_dir();
    let wall_e_dir = platform::wall_e_root_dir();
    let workdir = platform::default_workdir();
    let db_path = user_data_dir.join("loq.db");

    let store = Arc::new(Store::open(&db_path).expect("failed to open SQLite store"));
    let _ = store.import_legacy_json_if_needed(&wall_e_dir, &user_data_dir);
    let _ = store.sync_workdir(&workdir);

    let memory_engine = Arc::new(
        SharedMemoryEngine::new(store.clone(), wall_e_dir.join("memory-hub"))
            .expect("failed to initialize shared memory engine"),
    );

    let orch = Arc::new(Orchestrator::new(
        store.clone(),
        memory_engine.clone(),
        workdir,
        wall_e_dir.clone(),
        user_data_dir,
    ));
    orch.purge_snips(false);

    let startup_args: Vec<String> = std::env::args().collect();

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if argv.iter().any(|a| a == "--snip") {
                app.state::<SnipManager>().start_snip(app.clone());
            } else {
                windows::show_chat(app);
            }
        }))
        .manage(orch.clone())
        .manage(memory_engine.clone())
        .manage(SnipManager::new())
        .manage(ToggleDragState::default())
        .manage(HotkeyState(AtomicBool::new(false)))
        .on_menu_event(|app, event| {
            windows::handle_menu_event(app, event.id().as_ref());
        })
        .setup(move |app| {
            let handle = app.handle().clone();

            windows::create_toggle_window(&handle)?;
            windows::create_chat_window(&handle)?;
            windows::show_chat(&handle);

            // Background shared memory sync & consolidation (zero startup latency impact)
            let bg_mem = memory_engine.clone();
            let bg_wall_e = wall_e_dir.clone();
            tauri::async_runtime::spawn(async move {
                let extra = default_repo_graph_files(&bg_wall_e);
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = bg_mem.validate_and_sync(&extra);
                    let _ = bg_mem.consolidate();
                })
                .await;
            });

            // Register global snip shortcut
            let hk_str = store.get_settings().hotkey;
            let hk_handle = handle.clone();
            let reg = handle
                .global_shortcut()
                .on_shortcut(hk_str.as_str(), move |_app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        hk_handle.state::<SnipManager>().start_snip(hk_handle.clone());
                    }
                });
            if reg.is_ok() {
                handle.state::<HotkeyState>().0.store(true, Ordering::SeqCst);
            }

            // Start async agent & model detection in background
            let detect_handle = handle.clone();
            let detect_orch = orch.clone();
            tauri::async_runtime::spawn(async move {
                let agents = detect_orch.refresh_agents().await;
                let selected = detect_orch.pick_valid_agent(Some(&agents));
                let _ = detect_handle.emit(
                    "agents:updated",
                    AgentsUpdatedPayload {
                        agents,
                        selected,
                        detecting: false,
                    },
                );
            });

            // Start LOQ localhost HTTP + file-inbox bridge
            loq_bridge::start_loq_bridge(handle.clone(), store.clone());

            if startup_args.iter().any(|a| a == "--snip") {
                handle.state::<SnipManager>().start_snip(handle.clone());
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_info,
            refresh_agents,
            select_agent,
            set_skills,
            chat_send,
            confirm_cli_permission,
            chat_stop,
            chat_new,
            chat_close,
            chat_show,
            toggle_drag_start,
            toggle_drag_move,
            toggle_drag_end,
            toggle_click,
            toggle_menu,
            start_snip,
            snip_get_image,
            snip_ready,
            snip_done,
            snip_cancel,
            read_clipboard_image,
            reveal_path,
            memory_search,
            memory_stats,
            memory_sync,
        ])
        .run(tauri::generate_context!())
        .expect("error while running LOQ");
}
