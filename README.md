# LOQ desktop assistant

A small floating screen helper (Electron, plain JavaScript). Snip part of your screen, chat about it, and let a CLI agent (Claude Code or agy) answer.

LOQ is Buddy's floating coding assistant. It keeps only the floating button, the chat panel, snips and the agent. Voice, the mic, computer control, reminders, music, the self-upgrade loop, health watchers and the other extras were removed.

## Setup

1. Install [Node.js](https://nodejs.org) (LTS).
2. From this folder:
   ```
   npm install
   npm start
   ```
3. A round button appears at the bottom right of your main display. `claude` or `agy` must already work in your terminal and be logged in.

Other scripts: `npm test` (unit tests), `npm run lint`, `npm run dist` (installer).

On Windows, run `npm run build:windows-path` with Rust installed to build the
helper that reads the system and user PATH. Build it before `npm run dist` to
include it in the installer. LOQ falls back to PowerShell if the helper is unavailable.

## Usage

- Click the button to show or hide the chat. Drag it anywhere.
- Right-click the button: Snip screen, New chat, Quit.
- Snip: press `Ctrl+Alt+S` or click Snip. Drag a rectangle, then describe what you need.
- Paste an image or drop files into the input box to attach them.
- Enter sends, Shift+Enter adds a newline. New clears the conversation.
- Settings live in `settings.json` in the app's userData folder. Defaults are in `src/settings.js`.
