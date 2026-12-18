use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const DEFAULT_STYLE_PROMPT: &str = "Reply like a friendly human in plain, natural conversation. Do not use markdown: no asterisks, no bold or italics, no headings, no tables. Keep it short. Add an emoji now and then to show a reaction (for example 😊 👍 😮 😅), but no more than one or two. Commands and code may go in backticks.";

const MAX_TURNS: usize = 100;
const MAX_TURN_CHARS: usize = 3000;
const DEFAULT_CONTEXT_TURNS: usize = 20;
const DEFAULT_CONTEXT_CHARS: usize = 12000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub hotkey: String,
    pub chat_width: f64,
    pub chat_height: f64,
    pub mode_agents: HashMap<String, String>,
    pub snip_retention_hours: u64,
    pub chat_fresh_at_tokens: u64,
    pub skip_prompt_warning: bool,
    pub selected_agent: String,
    pub enabled_skills: Vec<String>,
    pub loq_auto_fix: bool,
    pub loq_notify_on_complete: bool,
    pub error_bridge_port: u16,
    pub style_prompt: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        let mut mode_agents = HashMap::new();
        mode_agents.insert("chat".into(), "claude".into());
        mode_agents.insert("research".into(), "agy".into());
        mode_agents.insert("run".into(), "claude".into());
        Self {
            hotkey: "Control+Alt+S".into(),
            chat_width: 420.0,
            chat_height: 620.0,
            mode_agents,
            snip_retention_hours: 24,
            chat_fresh_at_tokens: 80_000,
            skip_prompt_warning: false,
            selected_agent: "agy:gemini-4-neon-medium".into(),
            enabled_skills: Vec::new(),
            loq_auto_fix: true,
            loq_notify_on_complete: true,
            error_bridge_port: 47821,
            style_prompt: DEFAULT_STYLE_PROMPT.into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SessionRecord {
    pub id: String,
    pub started: bool,
    pub turns: u64,
    pub tokens: u64,
    pub mode: String,
    pub skills_key: String,
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct BrainTurn {
    pub seq: i64,
    pub ts: i64,
    pub role: String,
    pub agent: String,
    pub mode: String,
    pub text: String,
    pub images: i64,
}

pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    pub fn open(db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
        let store = Self {
            conn: Mutex::new(conn),
        };
        store.init_schema()?;
        Ok(store)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        let store = Self {
            conn: Mutex::new(conn),
        };
        store.init_schema()?;
        Ok(store)
    }

    pub fn with_conn<T, F>(&self, f: F) -> Result<T, String>
    where
        F: FnOnce(&Connection) -> Result<T, String>,
    {
        let conn = self.conn.lock().unwrap();
        f(&conn)
    }

    fn init_schema(&self) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA busy_timeout = 5000;
            CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS memory_identity (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                name TEXT NOT NULL,
                role TEXT NOT NULL,
                home_base TEXT NOT NULL,
                style TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS memory_notes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                note TEXT UNIQUE NOT NULL
            );
            CREATE TABLE IF NOT EXISTS brain_turns (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                ts INTEGER NOT NULL,
                role TEXT NOT NULL,
                agent TEXT NOT NULL,
                mode TEXT NOT NULL,
                text TEXT NOT NULL,
                images INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS brain_facts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                fact TEXT UNIQUE NOT NULL
            );
            CREATE TABLE IF NOT EXISTS brain_cursors (
                agent TEXT PRIMARY KEY,
                seq INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                agent_id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                started INTEGER NOT NULL DEFAULT 0,
                turns INTEGER NOT NULL DEFAULT 0,
                tokens INTEGER NOT NULL DEFAULT 0,
                mode TEXT NOT NULL DEFAULT 'chat',
                skills_key TEXT NOT NULL DEFAULT ''
            );
            ",
        )
        .map_err(|e| e.to_string())?;

        // Seed default identity if absent
        conn.execute(
            "INSERT OR IGNORE INTO memory_identity (id, name, role, home_base, style) VALUES (1, 'LOQ', 'buddy', 'C:\\Users\\cagat\\Desktop', 'casual, friendly, natural conversation partner')",
            [],
        )
        .map_err(|e| e.to_string())?;

        Ok(())
    }

    pub fn import_legacy_json_if_needed(
        &self,
        wall_e_dir: &Path,
        user_data_dir: &Path,
    ) -> Result<(), String> {
        {
            let conn = self.conn.lock().unwrap();
            let done: Option<String> = conn
                .query_row(
                    "SELECT value FROM meta WHERE key = 'legacy_imported_v1'",
                    [],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if done.is_some() {
                return Ok(());
            }
        }

        // 1. settings.json
        let settings_path = user_data_dir.join("settings.json");
        if let Ok(raw) = fs::read_to_string(&settings_path) {
            if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) {
                let conn = self.conn.lock().unwrap();
                for (k, v) in map {
                    let json = serde_json::to_string(&v).unwrap_or_default();
                    let _ = conn.execute(
                        "INSERT OR IGNORE INTO settings (key, value_json) VALUES (?1, ?2)",
                        params![k, json],
                    );
                }
            }
        }

        // 2. memory.json
        let memory_path = wall_e_dir.join("memory.json");
        if let Ok(raw) = fs::read_to_string(&memory_path) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                let conn = self.conn.lock().unwrap();
                if let Some(id_obj) = val.get("identity").and_then(|v| v.as_object()) {
                    let name = id_obj.get("name").and_then(|v| v.as_str()).unwrap_or("LOQ");
                    let role = id_obj.get("role").and_then(|v| v.as_str()).unwrap_or("buddy");
                    let home = id_obj
                        .get("homeBase")
                        .and_then(|v| v.as_str())
                        .unwrap_or(r"C:\Users\cagat\Desktop");
                    let style = id_obj
                        .get("style")
                        .and_then(|v| v.as_str())
                        .unwrap_or("casual, friendly, natural conversation partner");
                    let _ = conn.execute(
                        "UPDATE memory_identity SET name = ?1, role = ?2, home_base = ?3, style = ?4 WHERE id = 1",
                        params![name, role, home, style],
                    );
                }
                if let Some(notes) = val.get("notes").and_then(|v| v.as_array()) {
                    for n in notes {
                        if let Some(s) = n.as_str() {
                            if !s.trim().is_empty() {
                                let _ = conn.execute(
                                    "INSERT OR IGNORE INTO memory_notes (note) VALUES (?1)",
                                    params![s.trim()],
                                );
                            }
                        }
                    }
                }
            }
        }

        // 3. brain.json
        let brain_path = wall_e_dir.join("brain.json");
        if let Ok(raw) = fs::read_to_string(&brain_path) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                let conn = self.conn.lock().unwrap();
                if let Some(facts) = val.get("facts").and_then(|v| v.as_array()) {
                    for f in facts {
                        if let Some(s) = f.as_str() {
                            if !s.trim().is_empty() {
                                let _ = conn.execute(
                                    "INSERT OR IGNORE INTO brain_facts (fact) VALUES (?1)",
                                    params![s.trim()],
                                );
                            }
                        }
                    }
                }
                if let Some(turns) = val.get("turns").and_then(|v| v.as_array()) {
                    for t in turns {
                        let seq = t.get("seq").and_then(|v| v.as_i64()).unwrap_or(0);
                        let ts = t.get("ts").and_then(|v| v.as_i64()).unwrap_or(0);
                        let role = t.get("role").and_then(|v| v.as_str()).unwrap_or("user");
                        let agent = t.get("agent").and_then(|v| v.as_str()).unwrap_or("unknown");
                        let mode = t.get("mode").and_then(|v| v.as_str()).unwrap_or("chat");
                        let text = t.get("text").and_then(|v| v.as_str()).unwrap_or("");
                        let images = t.get("images").and_then(|v| v.as_i64()).unwrap_or(0);
                        if !text.is_empty() && seq > 0 {
                            let _ = conn.execute(
                                "INSERT OR IGNORE INTO brain_turns (seq, ts, role, agent, mode, text, images) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                                params![seq, ts, role, agent, mode, text, images],
                            );
                        }
                    }
                }
                if let Some(cursors) = val.get("agentCursor").and_then(|v| v.as_object()) {
                    for (agent, seq_v) in cursors {
                        if let Some(seq) = seq_v.as_i64() {
                            let _ = conn.execute(
                                "INSERT OR REPLACE INTO brain_cursors (agent, seq) VALUES (?1, ?2)",
                                params![agent, seq],
                            );
                        }
                    }
                }
            }
        }

        // 4. sessions.json
        let sessions_path = user_data_dir.join("sessions.json");
        if let Ok(raw) = fs::read_to_string(&sessions_path) {
            if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) {
                let conn = self.conn.lock().unwrap();
                for (agent_id, v) in map {
                    let session_id = v.get("id").and_then(|x| x.as_str()).unwrap_or("");
                    let started = v.get("started").and_then(|x| x.as_bool()).unwrap_or(false) as i64;
                    let turns = v.get("turns").and_then(|x| x.as_i64()).unwrap_or(0);
                    let tokens = v.get("tokens").and_then(|x| x.as_i64()).unwrap_or(0);
                    let mode = v.get("mode").and_then(|x| x.as_str()).unwrap_or("chat");
                    let skills_key = v.get("skillsKey").and_then(|x| x.as_str()).unwrap_or("");
                    let _ = conn.execute(
                        "INSERT OR IGNORE INTO sessions (agent_id, session_id, started, turns, tokens, mode, skills_key) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                        params![agent_id, session_id, started, turns, tokens, mode, skills_key],
                    );
                }
            }
        }

        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES ('legacy_imported_v1', '1')",
            [],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_settings(&self) -> AppSettings {
        let mut s = AppSettings::default();
        let conn = self.conn.lock().unwrap();
        let Ok(mut stmt) = conn.prepare("SELECT key, value_json FROM settings") else {
            return s;
        };
        let Ok(rows) = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        }) else {
            return s;
        };
        for row in rows.flatten() {
            let (k, raw) = row;
            let Ok(v) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            match k.as_str() {
                "hotkey" => {
                    if let Some(val) = v.as_str() {
                        s.hotkey = val.to_string();
                    }
                }
                "chatWidth" => {
                    if let Some(val) = v.as_f64() {
                        s.chat_width = val;
                    }
                }
                "chatHeight" => {
                    if let Some(val) = v.as_f64() {
                        s.chat_height = val;
                    }
                }
                "modeAgents" => {
                    if let Ok(map) = serde_json::from_value::<HashMap<String, String>>(v) {
                        for (mk, mv) in map {
                            s.mode_agents.insert(mk, mv);
                        }
                    }
                }
                "snipRetentionHours" => {
                    if let Some(val) = v.as_u64() {
                        s.snip_retention_hours = val;
                    }
                }
                "chatFreshAtTokens" => {
                    if let Some(val) = v.as_u64() {
                        s.chat_fresh_at_tokens = val;
                    }
                }
                "skipPromptWarning" => {
                    if let Some(val) = v.as_bool() {
                        s.skip_prompt_warning = val;
                    }
                }
                "selectedAgent" => {
                    if let Some(val) = v.as_str() {
                        s.selected_agent = val.to_string();
                    }
                }
                "enabledSkills" => {
                    if let Ok(list) = serde_json::from_value::<Vec<String>>(v) {
                        s.enabled_skills = list;
                    }
                }
                "loqAutoFix" => {
                    if let Some(val) = v.as_bool() {
                        s.loq_auto_fix = val;
                    }
                }
                "loqNotifyOnComplete" => {
                    if let Some(val) = v.as_bool() {
                        s.loq_notify_on_complete = val;
                    }
                }
                "errorBridgePort" => {
                    if let Some(val) = v.as_u64() {
                        s.error_bridge_port = val as u16;
                    }
                }
                "stylePrompt" => {
                    if let Some(val) = v.as_str() {
                        s.style_prompt = val.to_string();
                    }
                }
                _ => {}
            }
        }
        s
    }

    pub fn set_setting(&self, key: &str, value: &Value) -> Result<(), String> {
        let json = serde_json::to_string(value).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value_json) VALUES (?1, ?2)",
            params![key, json],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_memory_prompt(&self) -> String {
        let conn = self.conn.lock().unwrap();
        let (name, role): (String, String) = conn
            .query_row(
                "SELECT name, role FROM memory_identity WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or_else(|_| ("LOQ".into(), "buddy".into()));

        let mut notes = Vec::new();
        if let Ok(mut stmt) = conn.prepare("SELECT note FROM memory_notes ORDER BY id ASC") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for r in rows.flatten() {
                    notes.push(r);
                }
            }
        }
        if notes.is_empty() {
            format!("Memory: Your name is {name}, the user's {role}.")
        } else {
            format!(
                "Memory: Your name is {name}, the user's {role}. {}",
                notes.join(" ")
            )
        }
    }

    pub fn record_exchange(
        &self,
        agent: &str,
        mode: &str,
        user_text: &str,
        assistant_text: &str,
        image_count: usize,
    ) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp_millis();
        let u_raw = if !user_text.trim().is_empty() {
            user_text.to_string()
        } else if image_count > 0 {
            format!("[Sent {image_count} screenshot(s)]")
        } else {
            String::new()
        };
        let u_text = trim_text(&u_raw, MAX_TURN_CHARS);
        let a_text = trim_text(assistant_text, MAX_TURN_CHARS);

        let conn = self.conn.lock().unwrap();
        let mut last_seq: Option<i64> = None;

        if !u_text.is_empty() {
            conn.execute(
                "INSERT INTO brain_turns (ts, role, agent, mode, text, images) VALUES (?1, 'user', ?2, ?3, ?4, ?5)",
                params![now, agent, mode, u_text, image_count as i64],
            )
            .map_err(|e| e.to_string())?;
            last_seq = Some(conn.last_insert_rowid());
        }
        if !a_text.is_empty() {
            conn.execute(
                "INSERT INTO brain_turns (ts, role, agent, mode, text, images) VALUES (?1, 'assistant', ?2, ?3, ?4, 0)",
                params![chrono::Utc::now().timestamp_millis(), agent, mode, a_text],
            )
            .map_err(|e| e.to_string())?;
            last_seq = Some(conn.last_insert_rowid());
        }

        // Trim oldest beyond MAX_TURNS
        conn.execute(
            "DELETE FROM brain_turns WHERE seq NOT IN (SELECT seq FROM brain_turns ORDER BY seq DESC LIMIT ?1)",
            params![MAX_TURNS as i64],
        )
        .map_err(|e| e.to_string())?;

        if let Some(seq) = last_seq {
            if !agent.is_empty() {
                conn.execute(
                    "INSERT OR REPLACE INTO brain_cursors (agent, seq) VALUES (?1, ?2)",
                    params![agent, seq],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    pub fn clear_active_conversation(&self) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM brain_turns", [])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM brain_cursors", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Track the active CLI working directory. If it changes, reset CLI session bindings
    /// (preserving conversation brain history) so the next turn starts cleanly in the new folder.
    pub fn sync_workdir(&self, workdir: &Path) -> Result<bool, String> {
        let current = workdir.to_string_lossy().to_string();
        let conn = self.conn.lock().unwrap();
        let prev: Option<String> = conn
            .query_row("SELECT value FROM meta WHERE key = 'last_workdir'", [], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())?;
        if prev.as_deref() == Some(current.as_str()) {
            return Ok(false);
        }
        conn.execute("DELETE FROM sessions", [])
            .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_workdir', ?1)",
            params![current],
        )
        .map_err(|e| e.to_string())?;
        Ok(true)
    }

    pub fn build_context_prompt(&self, agent_id: &str, is_fresh_session: bool) -> String {
        let conn = self.conn.lock().unwrap();
        let mut sections = Vec::new();

        let mut facts = Vec::new();
        if let Ok(mut stmt) = conn.prepare("SELECT fact FROM brain_facts ORDER BY id ASC") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for f in rows.flatten() {
                    facts.push(format!("- {f}"));
                }
            }
        }
        if !facts.is_empty() {
            sections.push(format!("Long-term remembered facts:\n{}", facts.join("\n")));
        }

        let seen_seq: i64 = conn
            .query_row(
                "SELECT seq FROM brain_cursors WHERE agent = ?1",
                params![agent_id],
                |r| r.get(0),
            )
            .unwrap_or(0);

        let mut turns: Vec<BrainTurn> = Vec::new();
        let query = if is_fresh_session || seen_seq == 0 {
            "SELECT seq, ts, role, agent, mode, text, images FROM brain_turns ORDER BY seq DESC LIMIT ?1"
        } else {
            "SELECT seq, ts, role, agent, mode, text, images FROM brain_turns WHERE seq > ?2 ORDER BY seq DESC LIMIT ?1"
        };

        let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<BrainTurn> {
            Ok(BrainTurn {
                seq: r.get(0)?,
                ts: r.get(1)?,
                role: r.get(2)?,
                agent: r.get(3)?,
                mode: r.get(4)?,
                text: r.get(5)?,
                images: r.get(6)?,
            })
        };

        if let Ok(mut stmt) = conn.prepare(query) {
            if is_fresh_session || seen_seq == 0 {
                if let Ok(rows) = stmt.query_map(params![DEFAULT_CONTEXT_TURNS as i64], map_row) {
                    for t in rows.flatten() {
                        turns.push(t);
                    }
                }
            } else if let Ok(rows) =
                stmt.query_map(params![DEFAULT_CONTEXT_TURNS as i64, seen_seq], map_row)
            {
                for t in rows.flatten() {
                    turns.push(t);
                }
            }
        }

        // turns is newest-first; collect within char budget then reverse to chronological
        if !turns.is_empty() {
            let mut lines = Vec::new();
            let mut total_chars = 0usize;
            for t in turns {
                let speaker = if t.role == "user" {
                    "User".to_string()
                } else {
                    format!(
                        "LOQ (via {})",
                        if t.agent.is_empty() { "agent" } else { &t.agent }
                    )
                };
                let img_note = if t.role == "user" && t.images > 0 {
                    format!(" [attached {} screenshot(s)]", t.images)
                } else {
                    String::new()
                };
                let line = format!("{speaker}{img_note}: {}", t.text);
                if !lines.is_empty() && total_chars + line.len() + 1 > DEFAULT_CONTEXT_CHARS {
                    break;
                }
                total_chars += line.len() + 1;
                lines.push(line);
            }
            lines.reverse();
            if !lines.is_empty() {
                sections.push(format!(
                    "Shared conversation memory (universal brain across all CLIs/agents — continue seamlessly from this context without repeating it):\n{}",
                    lines.join("\n")
                ));
            }
        }

        sections.join("\n\n")
    }

    pub fn get_session(&self, agent_id: &str) -> Option<SessionRecord> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT session_id, started, turns, tokens, mode, skills_key FROM sessions WHERE agent_id = ?1",
            params![agent_id],
            |r| {
                Ok(SessionRecord {
                    id: r.get(0)?,
                    started: r.get::<_, i64>(1)? != 0,
                    turns: r.get::<_, i64>(2)? as u64,
                    tokens: r.get::<_, i64>(3)? as u64,
                    mode: r.get(4)?,
                    skills_key: r.get(5)?,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn upsert_session(&self, agent_id: &str, rec: &SessionRecord) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO sessions (agent_id, session_id, started, turns, tokens, mode, skills_key) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                agent_id,
                rec.id,
                rec.started as i64,
                rec.turns as i64,
                rec.tokens as i64,
                rec.mode,
                rec.skills_key
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_session(&self, agent_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM sessions WHERE agent_id = ?1", params![agent_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_sessions(&self) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM sessions", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

fn trim_text(text: &str, max_len: usize) -> String {
    let s = text.trim();
    if s.is_empty() {
        return String::new();
    }
    if s.chars().count() <= max_len {
        return s.to_string();
    }
    let truncated: String = s.chars().take(max_len.saturating_sub(3)).collect();
    format!("{}...", truncated.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_and_brain_roundtrip() {
        let store = Store::open_in_memory().unwrap();
        store
            .set_setting("selectedAgent", &Value::String("codex:gpt-6".into()))
            .unwrap();
        assert_eq!(store.get_settings().selected_agent, "codex:gpt-6");

        store
            .record_exchange("codex:gpt-6", "chat", "hello", "hi buddy!", 0)
            .unwrap();
        let ctx_other = store.build_context_prompt("agy:neon", false);
        assert!(ctx_other.contains("User: hello"));
        assert!(ctx_other.contains("LOQ (via codex:gpt-6): hi buddy!"));

        let ctx_same = store.build_context_prompt("codex:gpt-6", false);
        assert!(ctx_same.is_empty());

        let ctx_fresh = store.build_context_prompt("codex:gpt-6", true);
        assert!(ctx_fresh.contains("User: hello"));

        store.clear_active_conversation().unwrap();
        assert!(store.build_context_prompt("agy:neon", true).is_empty());
    }

    #[test]
    fn session_crud() {
        let store = Store::open_in_memory().unwrap();
        assert!(store.get_session("claude:sonnet").is_none());
        let rec = SessionRecord {
            id: "sess-123".into(),
            started: true,
            turns: 3,
            tokens: 12000,
            mode: "chat".into(),
            skills_key: "on-demand-v1:".into(),
        };
        store.upsert_session("claude:sonnet", &rec).unwrap();
        let loaded = store.get_session("claude:sonnet").unwrap();
        assert_eq!(loaded.id, "sess-123");
        assert_eq!(loaded.tokens, 12000);
        store.clear_sessions().unwrap();
        assert!(store.get_session("claude:sonnet").is_none());
    }

    #[test]
    fn sync_workdir_clears_sessions_only_on_change() {
        let store = Store::open_in_memory().unwrap();
        let rec = SessionRecord {
            id: "sess-1".into(),
            started: true,
            turns: 1,
            tokens: 100,
            mode: "chat".into(),
            skills_key: String::new(),
        };
        store.upsert_session("agy:neon", &rec).unwrap();
        assert!(store.sync_workdir(Path::new(r"C:\Users\cagat\Desktop")).unwrap());
        assert!(store.get_session("agy:neon").is_none());

        store.upsert_session("agy:neon", &rec).unwrap();
        assert!(!store.sync_workdir(Path::new(r"C:\Users\cagat\Desktop")).unwrap());
        assert!(store.get_session("agy:neon").is_some());
    }
}
