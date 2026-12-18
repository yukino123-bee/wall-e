# LOQ Desktop Architecture
LOQ runs as a native Tauri v2 + Rust + React + TypeScript desktop app built in `C:\Users\cagat\Desktop\Buddy\wall-e\tauri-app`.
The release binary lives at `C:\Users\cagat\Desktop\Buddy\wall-e\tauri-app\src-tauri\target\release\loq-desktop.exe`.

## Core Rust Modules
- `src/orchestrator.rs`: Tokio async Master Orchestrator routing between Codex CLI, Claude Code CLI, and Antigravity CLI with streaming parsers, timeout/stall watchdogs, and session management.
- `src/storage.rs`: SQLite WAL database at `%APPDATA%\Wall-e 2\loq.db` storing settings, sessions, universal brain turns, and identity memory.
- `src/memory_engine.rs`: Shared Memory Engine indexing Knowledge Graph JSON (`memory-hub/graphs/*.json`), Markdown Agent Notes (`memory-hub/notes/*.md`), and JSONL Experience Logs (`memory-hub/experiences.jsonl`) into SQLite FTS5 for sub-2ms recall across all 3 CLIs.
- `src/platform.rs`: Native Win32 Registry PATH lookup, GDI monitor screen capture, Win32 topmost pinning, and Win32 clipboard image decoding (`PNG`, `CF_DIB`, `CF_DIBV5`).
- `src/snip.rs`: Native screen snipping overlay, cropping, resizing to max 1568px, and clipboard image decoding.
- `src/loq_bridge.rs`: Tokio localhost HTTP server on `127.0.0.1:47821` plus `~/.loq/walle_error_inbox` poller for error auto-fix and completion notifications.

## Headless Content Engine (`loq-tool`)
The old LOQ desktop UI was removed. Content creation engines (Video with FFmpeg/NVENC/Remotion/shaders, PowerPoint, Document, Image, Research, 57 skills) live in `C:\Users\cagat\Desktop\Project\LOQ` and are invoked headlessly via `loq-tool`:
- `loq-tool run --workspace <video|slides|docs|image|research> --prompt "..." [--background]`
- `loq-tool status [--task-id <id>]`
- `loq-tool health` and `loq-tool skills [--workspace <ws>]`
- Direct engine calls: `loq-tool video-render`, `video-beats`, `video-qa`, `slides-export`, `docs-export`, `image-export`, `image-remove-bg`, `research-search`, `delegate`.
