use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentDef {
    pub label: String,
    pub command: String,
    pub format: String, // "claude-stream" | "codex-stream" | "text"
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub new_session_args: Vec<String>,
    #[serde(default)]
    pub resume_args: Vec<String>,
    #[serde(default)]
    pub continue_args: Vec<String>,
    #[serde(default)]
    pub install: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentListItem {
    pub id: String,
    pub label: String,
    pub group: String,
}

#[derive(Debug, Clone)]
pub struct ModelEntry {
    pub id: String,
    pub label: String,
    pub efforts: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum StreamEvent {
    Init { session_id: String },
    Text { text: String },
    Tool { text: String },
    Usage { tokens: u64 },
    Result { is_error: bool, text: String, session_id: Option<String> },
}

pub fn default_cli() -> BTreeMap<String, AgentDef> {
    let mut map = BTreeMap::new();
    map.insert(
        "claude".into(),
        AgentDef {
            label: "Claude Code (no prompts)".into(),
            command: "claude".into(),
            format: "claude-stream".into(),
            group: String::new(),
            args: vec![
                "-p".into(),
                "--dangerously-skip-permissions".into(),
                "--output-format".into(),
                "stream-json".into(),
                "--verbose".into(),
            ],
            new_session_args: vec!["--session-id".into(), "{id}".into()],
            resume_args: vec!["--resume".into(), "{id}".into()],
            continue_args: vec![],
            install: "npm install -g @anthropic-ai/claude-code".into(),
        },
    );
    map.insert(
        "agy".into(),
        AgentDef {
            label: "agy (no prompts)".into(),
            command: "agy".into(),
            format: "text".into(),
            group: String::new(),
            args: vec!["--dangerously-skip-permissions".into()],
            new_session_args: vec![],
            resume_args: vec![],
            continue_args: vec!["--continue".into()],
            install: "agy install".into(),
        },
    );
    map.insert(
        "codex".into(),
        AgentDef {
            label: "Codex (no prompts)".into(),
            command: "codex".into(),
            format: "codex-stream".into(),
            group: String::new(),
            args: vec![
                "--dangerously-bypass-approvals-and-sandbox".into(),
                "--skip-git-repo-check".into(),
                "--json".into(),
            ],
            new_session_args: vec![],
            resume_args: vec![],
            continue_args: vec![],
            install: "npm install -g @openai/codex".into(),
        },
    );
    map
}

pub fn merge_agents(user: Option<&Value>) -> BTreeMap<String, AgentDef> {
    let mut merged = default_cli();
    if let Some(Value::Object(obj)) = user {
        for (id, raw) in obj {
            let Some(def_obj) = raw.as_object() else {
                continue;
            };
            let mut cur = merged.get(id).cloned().unwrap_or_else(|| AgentDef {
                label: id.clone(),
                command: String::new(),
                format: "text".into(),
                group: String::new(),
                args: vec![],
                new_session_args: vec![],
                resume_args: vec![],
                continue_args: vec![],
                install: String::new(),
            });
            if let Some(s) = def_obj.get("label").and_then(|v| v.as_str()) {
                cur.label = s.to_string();
            }
            if let Some(s) = def_obj.get("command").and_then(|v| v.as_str()) {
                cur.command = s.to_string();
            }
            if let Some(s) = def_obj.get("format").and_then(|v| v.as_str()) {
                cur.format = if s == "claude-stream" || s == "codex-stream" {
                    s.to_string()
                } else {
                    "text".into()
                };
            }
            if let Some(s) = def_obj.get("install").and_then(|v| v.as_str()) {
                cur.install = s.to_string();
            }
            let read_list = |key: &str| -> Option<Vec<String>> {
                def_obj.get(key).and_then(|v| v.as_array()).map(|arr| {
                    arr.iter()
                        .map(|x| match x {
                            Value::String(s) => s.clone(),
                            other => other.to_string(),
                        })
                        .collect()
                })
            };
            if let Some(v) = read_list("args") {
                cur.args = v;
            }
            if let Some(v) = read_list("newSessionArgs") {
                cur.new_session_args = v;
            }
            if let Some(v) = read_list("resumeArgs") {
                cur.resume_args = v;
            }
            if let Some(v) = read_list("continueArgs") {
                cur.continue_args = v;
            }
            if cur.command.trim().is_empty() {
                merged.remove(id);
            } else {
                merged.insert(id.clone(), cur);
            }
        }
    }
    merged
}

pub fn parse_agy_models(output: &str) -> Vec<ModelEntry> {
    let mut stripper = AnsiStripper::new();
    let clean = stripper.strip(output);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for line in clean.lines() {
        let Some((id_raw, label_raw)) = line.split_once('\t') else {
            continue;
        };
        let id = id_raw.trim();
        let label = label_raw.trim();
        if id.is_empty() || !seen.insert(id.to_string()) {
            continue;
        }
        out.push(ModelEntry {
            id: id.to_string(),
            label: if label.is_empty() {
                id.to_string()
            } else {
                label.to_string()
            },
            efforts: vec![],
        });
    }
    out
}

pub fn parse_codex_models(json_text: &str) -> Vec<ModelEntry> {
    let Ok(val) = serde_json::from_str::<Value>(json_text) else {
        return vec![];
    };
    let Some(raw) = val.get("models").and_then(|v| v.as_array()) else {
        return vec![];
    };
    let mut visible: Vec<&Value> = raw
        .iter()
        .filter(|m| {
            let slug_ok = m
                .get("slug")
                .and_then(|s| s.as_str())
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
            let not_hidden = m
                .get("visibility")
                .and_then(|v| v.as_str())
                .map(|v| v != "hide")
                .unwrap_or(true);
            slug_ok && not_hidden
        })
        .collect();

    visible.sort_by_key(|m| m.get("priority").and_then(|p| p.as_i64()).unwrap_or(999));

    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for m in visible {
        let id = m["slug"].as_str().unwrap().trim().to_string();
        if !seen.insert(id.clone()) {
            continue;
        }
        let label = m
            .get("display_name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&id)
            .to_string();
        let mut efforts = Vec::new();
        if let Some(levels) = m
            .get("supported_reasoning_levels")
            .and_then(|v| v.as_array())
        {
            for e in ["low", "medium", "high"] {
                if levels
                    .iter()
                    .any(|lvl| lvl.get("effort").and_then(|x| x.as_str()) == Some(e))
                {
                    efforts.push(e.to_string());
                }
            }
        }
        out.push(ModelEntry { id, label, efforts });
    }
    out
}

pub fn build_detected_agents<F>(
    base: &BTreeMap<String, AgentDef>,
    has_agy: bool,
    has_codex: bool,
    has_claude: bool,
    agy_models: &[ModelEntry],
    codex_models: &[ModelEntry],
    command_exists: F,
) -> Vec<(String, AgentDef)>
where
    F: Fn(&str) -> bool,
{
    let mut out: Vec<(String, AgentDef)> = Vec::new();
    if has_agy {
        if let Some(agy) = base.get("agy") {
            if !agy_models.is_empty() {
                for m in agy_models {
                    let mut def = agy.clone();
                    def.label = m.label.clone();
                    def.group = "Antigravity CLI".into();
                    def.args.push("--model".into());
                    def.args.push(m.id.clone());
                    out.push((format!("agy:{}", m.id), def));
                }
            } else {
                let mut def = agy.clone();
                def.label = "Antigravity CLI (Default)".into();
                def.group = "Antigravity CLI".into();
                out.push(("agy".into(), def));
            }
        }
    }
    if has_codex {
        if let Some(codex) = base.get("codex") {
            if !codex_models.is_empty() {
                for m in codex_models {
                    let key = format!("codex:{}", m.id);
                    let mut model_def = codex.clone();
                    model_def.label = m.label.clone();
                    model_def.group = "Codex".into();
                    model_def.args.push("--model".into());
                    model_def.args.push(m.id.clone());
                    out.push((key.clone(), model_def.clone()));
                    for effort in &m.efforts {
                        let mut eff_def = model_def.clone();
                        let cap = capitalize(effort);
                        eff_def.label = format!("{} ({})", m.label, cap);
                        eff_def.args.push("-c".into());
                        eff_def
                            .args
                            .push(format!("model_reasoning_effort=\"{effort}\""));
                        out.push((format!("{key}:{effort}"), eff_def));
                    }
                }
            } else {
                let mut def = codex.clone();
                def.label = "Codex (Default)".into();
                def.group = "Codex".into();
                out.push(("codex".into(), def));
            }
        }
    }
    if has_claude {
        if let Some(claude) = base.get("claude") {
            for (id, label) in [
                ("sonnet", "Claude Sonnet"),
                ("opus", "Claude Opus"),
                ("haiku", "Claude Haiku"),
            ] {
                let mut def = claude.clone();
                def.label = label.into();
                def.group = "Claude Code".into();
                def.args.push("--model".into());
                def.args.push(id.into());
                out.push((format!("claude:{id}"), def));
            }
        }
    }
    for (id, def) in base {
        if id == "agy" || id == "codex" || id == "claude" {
            continue;
        }
        if command_exists(&def.command) {
            let mut custom = def.clone();
            custom.group = "Custom".into();
            out.push((id.clone(), custom));
        }
    }
    if out.is_empty() {
        return base.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
    }
    out
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        None => String::new(),
        Some(f) => f.to_uppercase().collect::<String>() + chars.as_str(),
    }
}

pub fn uses_session_ids(def: &AgentDef) -> bool {
    !def.new_session_args.is_empty() && !def.resume_args.is_empty()
}

pub fn fill_id(args: &[String], id: &str) -> Vec<String> {
    args.iter().map(|a| a.replace("{id}", id)).collect()
}

pub fn describe_tool(name: &str, input: Option<&Value>) -> String {
    let verb = match name {
        "Read" => "Reading".to_string(),
        "Edit" | "MultiEdit" | "NotebookEdit" => "Editing".to_string(),
        "Write" => "Writing".to_string(),
        "Bash" => "Running".to_string(),
        "Grep" => "Searching".to_string(),
        "Glob" => "Finding files".to_string(),
        "WebFetch" => "Browsing".to_string(),
        "WebSearch" => "Searching the web".to_string(),
        "Task" | "Agent" => "Delegating".to_string(),
        other => format!("Using {other}"),
    };
    let mut target = String::new();
    if let Some(obj) = input.and_then(|v| v.as_object()) {
        if let Some(fp) = obj.get("file_path").and_then(|v| v.as_str()) {
            let norm = fp.replace('\\', "/");
            if let Some(base) = Path::new(&norm).file_name().and_then(|n| n.to_str()) {
                target = base.to_string();
            }
        } else if let Some(cmd) = obj.get("command").and_then(|v| v.as_str()) {
            target = cmd.lines().next().unwrap_or("").chars().take(60).collect();
        } else if let Some(pat) = obj.get("pattern").and_then(|v| v.as_str()) {
            target = pat.chars().take(60).collect();
        }
    }
    if target.is_empty() {
        verb
    } else {
        format!("{verb} {target}")
    }
}

pub struct ClaudeStreamParser {
    buf: String,
}

impl ClaudeStreamParser {
    pub fn new() -> Self {
        Self { buf: String::new() }
    }

    fn line_events(line: &str) -> Vec<StreamEvent> {
        let s = line.trim();
        if s.is_empty() {
            return vec![];
        }
        let Ok(obj) = serde_json::from_str::<Value>(s) else {
            return vec![StreamEvent::Text {
                text: format!("{line}\n"),
            }];
        };
        let Some(ty) = obj.get("type").and_then(|v| v.as_str()) else {
            return vec![];
        };
        match ty {
            "system" if obj.get("subtype").and_then(|v| v.as_str()) == Some("init") => {
                let sid = obj
                    .get("session_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                vec![StreamEvent::Init { session_id: sid }]
            }
            "assistant" => {
                let mut out = Vec::new();
                if let Some(content) = obj
                    .get("message")
                    .and_then(|m| m.get("content"))
                    .and_then(|c| c.as_array())
                {
                    for b in content {
                        match b.get("type").and_then(|v| v.as_str()) {
                            Some("text") => {
                                if let Some(t) = b.get("text").and_then(|v| v.as_str()) {
                                    if !t.is_empty() {
                                        out.push(StreamEvent::Text {
                                            text: t.to_string(),
                                        });
                                    }
                                }
                            }
                            Some("tool_use") => {
                                let name = b.get("name").and_then(|v| v.as_str()).unwrap_or("tool");
                                out.push(StreamEvent::Tool {
                                    text: describe_tool(name, b.get("input")),
                                });
                            }
                            _ => {}
                        }
                    }
                }
                if obj.get("parent_tool_use_id").map(|v| v.is_null()).unwrap_or(true) {
                    if let Some(u) = obj.get("message").and_then(|m| m.get("usage")) {
                        let tokens = u.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0)
                            + u.get("cache_read_input_tokens")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0)
                            + u.get("cache_creation_input_tokens")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0);
                        out.push(StreamEvent::Usage { tokens });
                    }
                }
                out
            }
            "result" => {
                let is_err = obj.get("is_error").and_then(|v| v.as_bool()).unwrap_or(false)
                    || obj
                        .get("subtype")
                        .and_then(|v| v.as_str())
                        .map(|st| st != "success")
                        .unwrap_or(false);
                let text = obj
                    .get("result")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let session_id = obj
                    .get("session_id")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                vec![StreamEvent::Result {
                    is_error: is_err,
                    text,
                    session_id,
                }]
            }
            _ => vec![],
        }
    }

    pub fn feed(&mut self, chunk: &str) -> Vec<StreamEvent> {
        self.buf.push_str(chunk);
        let mut out = Vec::new();
        while let Some(pos) = self.buf.find('\n') {
            let line = self.buf[..pos].to_string();
            self.buf.drain(..=pos);
            out.extend(Self::line_events(&line));
        }
        out
    }

    pub fn flush(&mut self) -> Vec<StreamEvent> {
        let rest = std::mem::take(&mut self.buf);
        Self::line_events(&rest)
    }
}

pub struct CodexStreamParser {
    buf: String,
}

impl CodexStreamParser {
    pub fn new() -> Self {
        Self { buf: String::new() }
    }

    fn line_events(line: &str) -> Vec<StreamEvent> {
        let s = line.trim();
        if s.is_empty() {
            return vec![];
        }
        let Ok(obj) = serde_json::from_str::<Value>(s) else {
            return vec![];
        };
        let Some(ty) = obj.get("type").and_then(|v| v.as_str()) else {
            return vec![];
        };
        match ty {
            "thread.started" => {
                if let Some(tid) = obj.get("thread_id").and_then(|v| v.as_str()) {
                    return vec![StreamEvent::Init {
                        session_id: tid.to_string(),
                    }];
                }
                vec![]
            }
            "item.started" => {
                let Some(it) = obj.get("item") else {
                    return vec![];
                };
                match it.get("type").and_then(|v| v.as_str()) {
                    Some("command_execution") => {
                        let cmd: String = it
                            .get("command")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .lines()
                            .next()
                            .unwrap_or("")
                            .chars()
                            .take(60)
                            .collect();
                        vec![StreamEvent::Tool {
                            text: if cmd.is_empty() {
                                "Running command".into()
                            } else {
                                format!("Running {cmd}")
                            },
                        }]
                    }
                    Some("mcp_tool_call") => {
                        let name = it
                            .get("tool")
                            .or_else(|| it.get("server"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("tool");
                        vec![StreamEvent::Tool {
                            text: format!("Using {name}"),
                        }]
                    }
                    Some("web_search") => vec![StreamEvent::Tool {
                        text: "Searching the web".into(),
                    }],
                    Some("file_change") => vec![StreamEvent::Tool {
                        text: "Editing files".into(),
                    }],
                    _ => vec![],
                }
            }
            "item.completed" => {
                if let Some(it) = obj.get("item") {
                    if it.get("type").and_then(|v| v.as_str()) == Some("agent_message") {
                        if let Some(text) = it.get("text").and_then(|v| v.as_str()) {
                            if !text.is_empty() {
                                return vec![StreamEvent::Text {
                                    text: text.to_string(),
                                }];
                            }
                        }
                    }
                }
                vec![]
            }
            "turn.completed" => {
                if let Some(u) = obj.get("usage") {
                    let tokens = u.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0)
                        + u.get("cached_input_tokens")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(0);
                    return vec![StreamEvent::Usage { tokens }];
                }
                vec![]
            }
            "turn.failed" | "error" => {
                let msg = obj
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .or_else(|| obj.get("message"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                vec![StreamEvent::Result {
                    is_error: true,
                    text: msg,
                    session_id: None,
                }]
            }
            _ => vec![],
        }
    }

    pub fn feed(&mut self, chunk: &str) -> Vec<StreamEvent> {
        self.buf.push_str(chunk);
        let mut out = Vec::new();
        while let Some(pos) = self.buf.find('\n') {
            let line = self.buf[..pos].to_string();
            self.buf.drain(..=pos);
            out.extend(Self::line_events(&line));
        }
        out
    }

    pub fn flush(&mut self) -> Vec<StreamEvent> {
        let rest = std::mem::take(&mut self.buf);
        Self::line_events(&rest)
    }
}

static ANSI_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\x1B\[[0-?]*[ -/]*[@-~]|\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)").unwrap());
static ANSI_PARTIAL_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\x1B(?:\[[0-?]*[ -/]*|\][^\x07\x1B]*\x1B?)?$").unwrap());

pub struct AnsiStripper {
    pending: String,
}

impl AnsiStripper {
    pub fn new() -> Self {
        Self {
            pending: String::new(),
        }
    }

    pub fn strip(&mut self, chunk: &str) -> String {
        let mut s = std::mem::take(&mut self.pending);
        s.push_str(chunk);
        if let Some(m) = ANSI_PARTIAL_RE.find(&s) {
            self.pending = s[m.start()..].to_string();
            s.truncate(m.start());
        }
        ANSI_RE.replace_all(&s, "").into_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_agy_and_codex_models() {
        let agy = parse_agy_models("\x1b[32mgemini-4-neon-high\tGemini 4 Neon (High)\x1b[0m\n");
        assert_eq!(agy.len(), 1);
        assert_eq!(agy[0].id, "gemini-4-neon-high");
        assert_eq!(agy[0].label, "Gemini 4 Neon (High)");

        let codex = parse_codex_models(
            r#"{"models":[{"slug":"gpt-6","display_name":"GPT-6","priority":1,"supported_reasoning_levels":[{"effort":"low"},{"effort":"high"}]},{"slug":"hidden","visibility":"hide"}]}"#,
        );
        assert_eq!(codex.len(), 1);
        assert_eq!(codex[0].efforts, vec!["low", "high"]);
    }

    #[test]
    fn parses_claude_and_codex_streams() {
        let mut cp = ClaudeStreamParser::new();
        let evs = cp.feed("{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":\"s1\"}\n{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"Hello\"},{\"type\":\"tool_use\",\"name\":\"Read\",\"input\":{\"file_path\":\"C:\\\\a\\\\b.rs\"}}]}}\n");
        assert_eq!(evs.len(), 3);
        assert_eq!(evs[0], StreamEvent::Init { session_id: "s1".into() });
        assert_eq!(evs[1], StreamEvent::Text { text: "Hello".into() });
        assert_eq!(evs[2], StreamEvent::Tool { text: "Reading b.rs".into() });

        let mut xp = CodexStreamParser::new();
        let xevs = xp.feed("{\"type\":\"thread.started\",\"thread_id\":\"t1\"}\n{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"Done\"}}\n");
        assert_eq!(xevs[0], StreamEvent::Init { session_id: "t1".into() });
        assert_eq!(xevs[1], StreamEvent::Text { text: "Done".into() });
    }
}
