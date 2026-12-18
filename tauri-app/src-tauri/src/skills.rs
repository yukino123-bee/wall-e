use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillInfo {
    pub name: String,
    pub description: String,
    pub category: String,
    pub source: String,
    pub path: String,
}

static LOQ_CONTENT_SKILL_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\b(video[- ]?edit|amv|ffmpeg|capcut|twixtor|scenepack|vfx|color[- ]?grad|subtitle|caption|motion[- ]?tile|beat[- ]?sync|powerpoint|pptx|slide[- ]?deck|docx|image[- ]?edit|humanizer|stop[- ]?slop|copywriting|blog[- ]?post)\b").unwrap()
});

static KV_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^([a-zA-Z0-9_-]+)\s*:\s*(.*)$").unwrap());

pub fn parse_skill_frontmatter(text: &str) -> BTreeMap<String, String> {
    let s = text.trim_start_matches('\u{FEFF}');
    let mut out = BTreeMap::new();
    let Some(rest) = s
        .strip_prefix("---\r\n")
        .or_else(|| s.strip_prefix("---\n"))
    else {
        return out;
    };
    let Some(end_idx) = rest.find("\n---") else {
        return out;
    };
    let header = &rest[..end_idx];
    let mut current_key: Option<String> = None;
    for line in header.lines() {
        let line = line.trim_end_matches('\r');
        if let Some(ref k) = current_key {
            if (line.starts_with(' ') || line.starts_with('\t')) && !line.trim().is_empty() {
                let entry = out.entry(k.clone()).or_default();
                if !entry.is_empty() {
                    entry.push(' ');
                }
                entry.push_str(line.trim());
                continue;
            }
        }
        if let Some(caps) = KV_RE.captures(line) {
            let key = caps[1].to_lowercase();
            let mut val = caps[2].trim().to_string();
            if val == "|" || val == ">" {
                val.clear();
            }
            if (val.starts_with('"') && val.ends_with('"') && val.len() >= 2)
                || (val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2)
            {
                val = val[1..val.len() - 1].to_string();
            }
            out.insert(key.clone(), val);
            current_key = Some(key);
        } else {
            current_key = None;
        }
    }
    out
}

pub fn is_loq_content_skill(name: &str, description: &str, explicit: Option<&str>) -> bool {
    if let Some(cat) = explicit.map(|s| s.trim().to_lowercase()) {
        if matches!(
            cat.as_str(),
            "video" | "editor" | "slides" | "media" | "content"
        ) {
            return true;
        }
        if matches!(cat.as_str(), "chat" | "coding" | "dev") {
            return false;
        }
    }
    LOQ_CONTENT_SKILL_RE.is_match(&format!("{name} {description}"))
}

pub fn default_skill_roots(wall_e_dir: &Path, workdir: &Path) -> Vec<(PathBuf, &'static str)> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    vec![
        (wall_e_dir.join("skills"), "Dev"),
        (workdir.join(".claude").join("skills"), "Workspace"),
        (home.join(".claude").join("skills"), "Claude"),
        (
            home.join(".gemini").join("antigravity-cli").join("skills"),
            "Antigravity",
        ),
    ]
}

pub fn discover_skills(roots: &[(PathBuf, &str)]) -> Vec<SkillInfo> {
    let mut by_name: BTreeMap<String, SkillInfo> = BTreeMap::new();
    for (dir, source) in roots {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let skill_file = path.join("SKILL.md");
            let Ok(raw) = fs::read_to_string(&skill_file) else {
                continue;
            };
            let meta = parse_skill_frontmatter(&raw);
            let dir_name = entry.file_name().to_string_lossy().to_string();
            let name = meta
                .get("name")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or(dir_name);
            if name.is_empty() || by_name.contains_key(&name) {
                continue;
            }
            let description = meta
                .get("description")
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            let explicit = meta.get("category").map(String::as_str);
            if is_loq_content_skill(&name, &description, explicit) {
                continue;
            }
            by_name.insert(
                name.clone(),
                SkillInfo {
                    name,
                    description,
                    category: "coding".into(),
                    source: (*source).to_string(),
                    path: skill_file.to_string_lossy().to_string(),
                },
            );
        }
    }
    by_name.into_values().collect()
}

pub fn build_skill_prompt(skills: &[SkillInfo], enabled_names: &[String]) -> String {
    if enabled_names.is_empty() {
        return String::new();
    }
    let wanted: HashSet<&str> = enabled_names.iter().map(String::as_str).collect();
    let picked: Vec<&SkillInfo> = skills
        .iter()
        .filter(|s| wanted.contains(s.name.as_str()))
        .collect();
    if picked.is_empty() {
        return String::new();
    }
    let list = picked
        .iter()
        .map(|s| {
            if s.path.is_empty() {
                s.name.clone()
            } else {
                format!("{} ({})", s.name, s.path)
            }
        })
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "Focus on these skills for this: {list}. These are available guides, not a mandatory reading list. \
For casual conversation and simple questions, reply directly without reading skill files. \
For tasks, read only the SKILL.md guides relevant to the request, before applying them. \
Keep planning and verification proportional to the task; use deeper checks when complexity or risk warrants them."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_content_skills_and_builds_prompt() {
        assert!(is_loq_content_skill("video-edit", "ffmpeg cuts", None));
        assert!(!is_loq_content_skill("systematic-debugging", "root cause", None));

        let fm = parse_skill_frontmatter("---\nname: demo\ndescription: \"hello world\"\n---\nbody");
        assert_eq!(fm.get("name").unwrap(), "demo");
        assert_eq!(fm.get("description").unwrap(), "hello world");
    }
}
