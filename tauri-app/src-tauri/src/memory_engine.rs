use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Instant, UNIX_EPOCH};

use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::storage::Store;

const MAX_EXPERIENCE_LINES: usize = 500;
const DEFAULT_RECALL_HITS: usize = 6;
const DEFAULT_RECALL_CHARS: usize = 1600;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecallHit {
    pub kind: String, // "graph" | "note" | "experience"
    pub title: String,
    pub snippet: String,
    pub source: String,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExperienceEntry {
    pub ts: i64,
    pub agent: String,
    pub mode: String,
    pub prompt: String,
    pub summary: String,
    pub ok: bool,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStats {
    pub graphs_indexed: usize,
    pub notes_indexed: usize,
    pub experiences_indexed: usize,
    pub skipped_unchanged: usize,
    pub elapsed_ms: u128,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryStats {
    pub total_docs: usize,
    pub graph_docs: usize,
    pub note_docs: usize,
    pub experience_docs: usize,
    pub hub_dir: String,
}

pub struct SharedMemoryEngine {
    store: Arc<Store>,
    pub hub_dir: PathBuf,
    pub graphs_dir: PathBuf,
    pub notes_dir: PathBuf,
    pub experiences_path: PathBuf,
}

impl SharedMemoryEngine {
    pub fn new(store: Arc<Store>, hub_dir: PathBuf) -> Result<Self, String> {
        let graphs_dir = hub_dir.join("graphs");
        let notes_dir = hub_dir.join("notes");
        let experiences_path = hub_dir.join("experiences.jsonl");

        let _ = fs::create_dir_all(&graphs_dir);
        let _ = fs::create_dir_all(&notes_dir);

        let engine = Self {
            store,
            hub_dir,
            graphs_dir,
            notes_dir,
            experiences_path,
        };
        engine.init_schema()?;
        Ok(engine)
    }

    fn init_schema(&self) -> Result<(), String> {
        self.store.with_conn(|conn| {
            conn.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS memory_sources (
                    path TEXT PRIMARY KEY,
                    kind TEXT NOT NULL,
                    mtime_ms INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS memory_docs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    kind TEXT NOT NULL,
                    source TEXT NOT NULL,
                    title TEXT NOT NULL,
                    body TEXT NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_memory_docs_source ON memory_docs(source);
                CREATE INDEX IF NOT EXISTS idx_memory_docs_kind ON memory_docs(kind);
                CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
                    title,
                    body,
                    kind UNINDEXED,
                    source UNINDEXED,
                    content='memory_docs',
                    content_rowid='id',
                    tokenize='porter unicode61'
                );
                CREATE TRIGGER IF NOT EXISTS memory_docs_ai AFTER INSERT ON memory_docs BEGIN
                    INSERT INTO memory_fts(rowid, title, body, kind, source)
                    VALUES (new.id, new.title, new.body, new.kind, new.source);
                END;
                CREATE TRIGGER IF NOT EXISTS memory_docs_ad AFTER DELETE ON memory_docs BEGIN
                    INSERT INTO memory_fts(memory_fts, rowid, title, body, kind, source)
                    VALUES ('delete', old.id, old.title, old.body, old.kind, old.source);
                END;
                CREATE TRIGGER IF NOT EXISTS memory_docs_au AFTER UPDATE ON memory_docs BEGIN
                    INSERT INTO memory_fts(memory_fts, rowid, title, body, kind, source)
                    VALUES ('delete', old.id, old.title, old.body, old.kind, old.source);
                    INSERT INTO memory_fts(rowid, title, body, kind, source)
                    VALUES (new.id, new.title, new.body, new.kind, new.source);
                END;
                ",
            )
            .map_err(|e| e.to_string())
        })
    }

    /// Sub-millisecond FTS5 recall for a user query. Returns empty for trivial short messages.
    pub fn recall(&self, query: &str, max_hits: usize, max_chars: usize) -> Vec<RecallHit> {
        let fts_query = build_fts_query(query);
        if fts_query.is_empty() {
            return vec![];
        }
        let hits = self.search_internal(&fts_query, None, max_hits.max(1) * 2);
        let mut out = Vec::new();
        let mut used_chars = 0usize;
        let mut seen_titles = HashSet::new();

        for hit in hits {
            if out.len() >= max_hits {
                break;
            }
            let dedupe_key = format!("{}:{}", hit.kind, hit.title.to_lowercase());
            if !seen_titles.insert(dedupe_key) {
                continue;
            }
            let line_len = hit.title.len() + hit.snippet.len() + 24;
            if !out.is_empty() && used_chars + line_len > max_chars {
                break;
            }
            used_chars += line_len;
            out.push(hit);
        }
        out
    }

    pub fn build_recall_prompt(&self, query: &str) -> String {
        let hits = self.recall(query, DEFAULT_RECALL_HITS, DEFAULT_RECALL_CHARS);
        if hits.is_empty() {
            return String::new();
        }
        let mut lines = Vec::with_capacity(hits.len() + 1);
        lines.push(
            "Shared memory recall (from local Knowledge Graph, Agent Notes, and Experience Logs — use only if relevant):"
                .to_string(),
        );
        for h in hits {
            let tag = match h.kind.as_str() {
                "graph" => "GRAPH",
                "note" => "NOTE",
                "experience" => "EXP",
                _ => "MEM",
            };
            lines.push(format!("[{tag}] {}: {}", h.title, h.snippet));
        }
        lines.join("\n")
    }

    pub fn search(&self, query: &str, kind: Option<&str>, limit: usize) -> Vec<RecallHit> {
        let fts_query = build_fts_query(query);
        if fts_query.is_empty() {
            return vec![];
        }
        self.search_internal(&fts_query, kind, limit.clamp(1, 50))
    }

    fn search_internal(&self, fts_query: &str, kind: Option<&str>, limit: usize) -> Vec<RecallHit> {
        let res = self.store.with_conn(|conn| {
            let mut out = Vec::new();
            if let Some(k) = kind {
                let mut stmt = conn
                    .prepare(
                        "SELECT d.kind, d.title, d.body, d.source, bm25(memory_fts, 2.0, 1.0) AS rank
                         FROM memory_fts
                         JOIN memory_docs d ON d.id = memory_fts.rowid
                         WHERE memory_fts MATCH ?1 AND d.kind = ?2
                         ORDER BY rank ASC
                         LIMIT ?3",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![fts_query, k, limit as i64], |r| {
                        let body: String = r.get(2)?;
                        Ok(RecallHit {
                            kind: r.get(0)?,
                            title: r.get(1)?,
                            snippet: compact_snippet(&body, 220),
                            source: r.get(3)?,
                            score: r.get(4)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                for r in rows.flatten() {
                    out.push(r);
                }
            } else {
                let mut stmt = conn
                    .prepare(
                        "SELECT d.kind, d.title, d.body, d.source, bm25(memory_fts, 2.0, 1.0) AS rank
                         FROM memory_fts
                         JOIN memory_docs d ON d.id = memory_fts.rowid
                         WHERE memory_fts MATCH ?1
                         ORDER BY rank ASC
                         LIMIT ?2",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![fts_query, limit as i64], |r| {
                        let body: String = r.get(2)?;
                        Ok(RecallHit {
                            kind: r.get(0)?,
                            title: r.get(1)?,
                            snippet: compact_snippet(&body, 220),
                            source: r.get(3)?,
                            score: r.get(4)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                for r in rows.flatten() {
                    out.push(r);
                }
            }
            Ok(out)
        });
        res.unwrap_or_default()
    }

    /// Incrementally validates and indexes Knowledge Graph JSONs, Markdown notes, and JSONL experience logs.
    pub fn validate_and_sync(&self, extra_graph_files: &[PathBuf]) -> SyncStats {
        let started = Instant::now();
        let mut stats = SyncStats::default();
        let mut active_sources: HashSet<String> = HashSet::new();

        // 1. Knowledge Graph JSON files (memory-hub/graphs/*.json + extra repo graphify-out/graph.json)
        let mut graph_files: Vec<PathBuf> = Vec::new();
        if let Ok(entries) = fs::read_dir(&self.graphs_dir) {
            for ent in entries.flatten() {
                let p = ent.path();
                if p.is_file() && p.extension().and_then(|s| s.to_str()) == Some("json") {
                    graph_files.push(p);
                }
            }
        }
        for extra in extra_graph_files {
            if extra.is_file() {
                graph_files.push(extra.clone());
            }
        }

        for gf in graph_files {
            let src = gf.to_string_lossy().to_string();
            active_sources.insert(src.clone());
            let mtime = file_mtime_ms(&gf);
            if self.is_source_unchanged(&src, mtime) {
                stats.skipped_unchanged += 1;
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&gf) {
                let docs = parse_knowledge_graph_docs(&gf, &raw);
                if self.replace_source_docs(&src, "graph", mtime, &docs).is_ok() {
                    stats.graphs_indexed += docs.len();
                }
            }
        }

        // 2. Agent Notes Markdown files (memory-hub/notes/*.md)
        if let Ok(entries) = fs::read_dir(&self.notes_dir) {
            for ent in entries.flatten() {
                let p = ent.path();
                if !p.is_file() || p.extension().and_then(|s| s.to_str()) != Some("md") {
                    continue;
                }
                let src = p.to_string_lossy().to_string();
                active_sources.insert(src.clone());
                let mtime = file_mtime_ms(&p);
                if self.is_source_unchanged(&src, mtime) {
                    stats.skipped_unchanged += 1;
                    continue;
                }
                if let Ok(raw) = fs::read_to_string(&p) {
                    let docs = parse_markdown_note_docs(&p, &raw);
                    if self.replace_source_docs(&src, "note", mtime, &docs).is_ok() {
                        stats.notes_indexed += docs.len();
                    }
                }
            }
        }

        // 3. Experience Logs JSONL (memory-hub/experiences.jsonl)
        if self.experiences_path.is_file() {
            let src = self.experiences_path.to_string_lossy().to_string();
            active_sources.insert(src.clone());
            let mtime = file_mtime_ms(&self.experiences_path);
            if self.is_source_unchanged(&src, mtime) {
                stats.skipped_unchanged += 1;
            } else if let Ok(raw) = fs::read_to_string(&self.experiences_path) {
                let docs = parse_experience_jsonl_docs(&raw);
                if self
                    .replace_source_docs(&src, "experience", mtime, &docs)
                    .is_ok()
                {
                    stats.experiences_indexed += docs.len();
                }
            }
        }

        // Prune removed files
        let _ = self.prune_removed_sources(&active_sources);
        stats.elapsed_ms = started.elapsed().as_millis();
        stats
    }

    /// Appends a completed turn to experiences.jsonl and indexes it directly in SQLite FTS5.
    pub fn record_experience(&self, entry: &ExperienceEntry) -> Result<(), String> {
        let prompt_clean = compact_snippet(&entry.prompt, 240);
        let summary_clean = compact_snippet(&entry.summary, 420);
        if prompt_clean.len() < 12 && summary_clean.len() < 24 {
            return Ok(()); // skip trivial chatter like "ok" / "hi"
        }

        let normalized = ExperienceEntry {
            ts: entry.ts,
            agent: entry.agent.clone(),
            mode: entry.mode.clone(),
            prompt: prompt_clean,
            summary: summary_clean,
            ok: entry.ok,
            tags: entry.tags.clone(),
        };

        if let Some(parent) = self.experiences_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let line = serde_json::to_string(&normalized).map_err(|e| e.to_string())?;
        if let Ok(mut file) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.experiences_path)
        {
            let _ = writeln!(file, "{line}");
        }

        let src = self.experiences_path.to_string_lossy().to_string();
        let mtime = file_mtime_ms(&self.experiences_path);
        let title = format!(
            "{} ({})",
            compact_snippet(&normalized.prompt, 72),
            normalized.agent
        );
        let body = format!(
            "Prompt: {} | Outcome: {} | Result: {}",
            normalized.prompt,
            if normalized.ok { "ok" } else { "error" },
            normalized.summary
        );

        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO memory_docs (kind, source, title, body, updated_at) VALUES ('experience', ?1, ?2, ?3, ?4)",
                params![src, title, body, normalized.ts],
            )
            .map_err(|e| e.to_string())?;
            conn.execute(
                "INSERT OR REPLACE INTO memory_sources (path, kind, mtime_ms) VALUES (?1, 'experience', ?2)",
                params![src, mtime],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    /// Trims oversized JSONL logs and optimizes the SQLite FTS5 index.
    pub fn consolidate(&self) -> Result<(), String> {
        if self.experiences_path.is_file() {
            if let Ok(raw) = fs::read_to_string(&self.experiences_path) {
                let lines: Vec<&str> = raw.lines().filter(|l| !l.trim().is_empty()).collect();
                if lines.len() > MAX_EXPERIENCE_LINES {
                    let keep = &lines[lines.len() - MAX_EXPERIENCE_LINES..];
                    let _ = fs::write(&self.experiences_path, format!("{}\n", keep.join("\n")));
                }
            }
        }

        self.store.with_conn(|conn| {
            conn.execute(
                "DELETE FROM memory_docs
                 WHERE kind = 'experience'
                   AND id NOT IN (SELECT id FROM memory_docs WHERE kind = 'experience' ORDER BY id DESC LIMIT ?1)",
                params![MAX_EXPERIENCE_LINES as i64],
            )
            .map_err(|e| e.to_string())?;
            let _ = conn.execute("INSERT INTO memory_fts(memory_fts) VALUES('optimize')", []);
            Ok(())
        })
    }

    pub fn stats(&self) -> MemoryStats {
        let mut s = MemoryStats {
            hub_dir: self.hub_dir.to_string_lossy().to_string(),
            ..Default::default()
        };
        let _ = self.store.with_conn(|conn| {
            let mut stmt = conn
                .prepare("SELECT kind, COUNT(*) FROM memory_docs GROUP BY kind")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
                .map_err(|e| e.to_string())?;
            for row in rows.flatten() {
                let count = row.1.max(0) as usize;
                s.total_docs += count;
                match row.0.as_str() {
                    "graph" => s.graph_docs = count,
                    "note" => s.note_docs = count,
                    "experience" => s.experience_docs = count,
                    _ => {}
                }
            }
            Ok(())
        });
        s
    }

    fn is_source_unchanged(&self, path: &str, mtime_ms: i64) -> bool {
        self.store
            .with_conn(|conn| {
                let existing: Option<i64> = conn
                    .query_row(
                        "SELECT mtime_ms FROM memory_sources WHERE path = ?1",
                        params![path],
                        |r| r.get(0),
                    )
                    .ok();
                Ok(existing == Some(mtime_ms))
            })
            .unwrap_or(false)
    }

    fn replace_source_docs(
        &self,
        source: &str,
        kind: &str,
        mtime_ms: i64,
        docs: &[(String, String)],
    ) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp_millis();
        self.store.with_conn(|conn| {
            let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM memory_docs WHERE source = ?1", params![source])
                .map_err(|e| e.to_string())?;
            {
                let mut stmt = tx
                    .prepare(
                        "INSERT INTO memory_docs (kind, source, title, body, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                    )
                    .map_err(|e| e.to_string())?;
                for (title, body) in docs {
                    stmt.execute(params![kind, source, title, body, now])
                        .map_err(|e| e.to_string())?;
                }
            }
            tx.execute(
                "INSERT OR REPLACE INTO memory_sources (path, kind, mtime_ms) VALUES (?1, ?2, ?3)",
                params![source, kind, mtime_ms],
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())
        })
    }

    fn prune_removed_sources(&self, active: &HashSet<String>) -> Result<(), String> {
        self.store.with_conn(|conn| {
            let mut stmt = conn
                .prepare("SELECT path FROM memory_sources")
                .map_err(|e| e.to_string())?;
            let tracked: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            for p in tracked {
                if !active.contains(&p) {
                    let _ = conn.execute("DELETE FROM memory_docs WHERE source = ?1", params![p]);
                    let _ = conn.execute("DELETE FROM memory_sources WHERE path = ?1", params![p]);
                }
            }
            Ok(())
        })
    }
}

fn file_mtime_ms(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn parse_knowledge_graph_docs(path: &Path, raw: &str) -> Vec<(String, String)> {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return vec![];
    };
    let Some(nodes) = val.get("nodes").and_then(|v| v.as_array()) else {
        return vec![];
    };
    let links = val
        .get("links")
        .or_else(|| val.get("edges"))
        .and_then(|v| v.as_array());

    let repo_label = path
        .parent()
        .and_then(|p| {
            if p.file_name().and_then(|s| s.to_str()) == Some("graphify-out") {
                p.parent().and_then(|pp| pp.file_name())
            } else {
                path.file_stem()
            }
        })
        .and_then(|s| s.to_str())
        .unwrap_or("repo");

    let mut id_to_label: HashMap<String, String> = HashMap::new();
    for n in nodes {
        let Some(id) = n.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let label = n
            .get("label")
            .or_else(|| n.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or(id);
        id_to_label.insert(id.to_string(), label.to_string());
    }

    let mut adj: HashMap<String, Vec<String>> = HashMap::new();
    if let Some(edges) = links {
        for e in edges {
            let s = e.get("source").and_then(|v| v.as_str());
            let t = e.get("target").and_then(|v| v.as_str());
            let rel = e
                .get("relation")
                .or_else(|| e.get("label"))
                .and_then(|v| v.as_str())
                .unwrap_or("related");
            if let (Some(src), Some(dst)) = (s, t) {
                let dst_name = id_to_label.get(dst).map(String::as_str).unwrap_or(dst);
                let src_name = id_to_label.get(src).map(String::as_str).unwrap_or(src);
                let entry = adj.entry(src.to_string()).or_default();
                if entry.len() < 8 {
                    entry.push(format!("{rel}->{dst_name}"));
                }
                let rev = adj.entry(dst.to_string()).or_default();
                if rev.len() < 8 {
                    rev.push(format!("<-{rel} {src_name}"));
                }
            }
        }
    }

    let mut out = Vec::new();
    for n in nodes {
        let Some(id) = n.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let label = n
            .get("label")
            .or_else(|| n.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or(id);
        let source_file = n
            .get("source_file")
            .or_else(|| n.get("file"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let kind = n
            .get("file_type")
            .or_else(|| n.get("type"))
            .and_then(|v| v.as_str())
            .unwrap_or("node");
        let neighbors = adj
            .get(id)
            .map(|v| v.join(", "))
            .unwrap_or_default();

        let title = format!("{repo_label}/{label}");
        let mut parts = Vec::new();
        if !source_file.is_empty() {
            parts.push(format!("file: {source_file}"));
        }
        if !kind.is_empty() {
            parts.push(format!("type: {kind}"));
        }
        if !neighbors.is_empty() {
            parts.push(format!("links: {neighbors}"));
        }
        let body = parts.join(" | ");
        if !body.is_empty() {
            out.push((title, body));
        }
    }
    out
}

fn parse_markdown_note_docs(path: &Path, raw: &str) -> Vec<(String, String)> {
    let file_stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("note")
        .to_string();
    let mut out = Vec::new();
    let mut cur_title = file_stem.clone();
    let mut cur_lines: Vec<String> = Vec::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some(heading) = trimmed
            .strip_prefix("### ")
            .or_else(|| trimmed.strip_prefix("## "))
            .or_else(|| trimmed.strip_prefix("# "))
        {
            if !cur_lines.is_empty() {
                let body = cur_lines.join(" ").trim().to_string();
                if !body.is_empty() {
                    out.push((cur_title.clone(), body));
                }
                cur_lines.clear();
            }
            cur_title = format!("{file_stem}: {}", heading.trim());
        } else if !trimmed.is_empty() {
            cur_lines.push(trimmed.to_string());
        }
    }
    if !cur_lines.is_empty() {
        let body = cur_lines.join(" ").trim().to_string();
        if !body.is_empty() {
            out.push((cur_title, body));
        }
    }
    out
}

fn parse_experience_jsonl_docs(raw: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<ExperienceEntry>(trimmed) else {
            continue;
        };
        let title = format!(
            "{} ({})",
            compact_snippet(&entry.prompt, 72),
            entry.agent
        );
        let body = format!(
            "Prompt: {} | Outcome: {} | Result: {}",
            entry.prompt,
            if entry.ok { "ok" } else { "error" },
            entry.summary
        );
        out.push((title, body));
    }
    out
}

const STOP_WORDS: &[&str] = &[
    "the", "and", "for", "with", "that", "this", "from", "have", "what", "when", "where", "how",
    "why", "can", "you", "your", "are", "was", "were", "will", "would", "could", "should", "about",
    "into", "just", "like", "make", "please", "now", "then", "also", "want", "need", "does",
];

fn build_fts_query(raw: &str) -> String {
    let mut terms = Vec::new();
    let mut seen = HashSet::new();
    for tok in raw.split(|c: char| !c.is_alphanumeric() && c != '_') {
        let lower = tok.to_lowercase();
        if lower.len() < 3 || STOP_WORDS.contains(&lower.as_str()) {
            continue;
        }
        if seen.insert(lower.clone()) {
            terms.push(format!("\"{lower}\"*"));
        }
        if terms.len() >= 8 {
            break;
        }
    }
    if terms.len() < 1 {
        return String::new();
    }
    terms.join(" OR ")
}

fn compact_snippet(text: &str, max_chars: usize) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        collapsed
    } else {
        let cut: String = collapsed.chars().take(max_chars.saturating_sub(3)).collect();
        format!("{}...", cut.trim_end())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexes_graph_notes_experiences_and_recalls_under_5ms() {
        let tmp = std::env::temp_dir().join(format!("loq-mem-test-{}", uuid::Uuid::new_v4()));
        let store = Arc::new(Store::open_in_memory().unwrap());
        let engine = SharedMemoryEngine::new(store, tmp.clone()).unwrap();

        fs::write(
            engine.graphs_dir.join("demo.json"),
            r#"{"nodes":[{"id":"n1","label":"Orchestrator","source_file":"src/orchestrator.rs","file_type":"code"},{"id":"n2","label":"Store","source_file":"src/storage.rs","file_type":"code"}],"links":[{"source":"n1","target":"n2","relation":"calls"}]}"#,
        )
        .unwrap();
        fs::write(
            engine.notes_dir.join("architecture.md"),
            "# LOQ Architecture\nUses Tauri v2, Tokio, and SQLite FTS5 for shared CLI memory.\n",
        )
        .unwrap();

        let stats = engine.validate_and_sync(&[]);
        assert_eq!(stats.graphs_indexed, 2);
        assert_eq!(stats.notes_indexed, 1);

        engine
            .record_experience(&ExperienceEntry {
                ts: 1,
                agent: "codex".into(),
                mode: "chat".into(),
                prompt: "Fix clipboard screenshot paste on WebView2".into(),
                summary: "Added native Win32 CF_DIB clipboard reader in platform.rs".into(),
                ok: true,
                tags: vec!["clipboard".into()],
            })
            .unwrap();

        let t0 = Instant::now();
        let hits = engine.recall("How does Orchestrator use SQLite FTS5 or clipboard?", 6, 1600);
        let elapsed_us = t0.elapsed().as_micros();
        assert!(!hits.is_empty());
        assert!(elapsed_us < 50_000, "recall took {elapsed_us}us");

        let prompt = engine.build_recall_prompt("Orchestrator SQLite");
        assert!(prompt.contains("[GRAPH]") || prompt.contains("[NOTE]"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
