# Wall-e (Screen agent)

A floating screen helper (Electron, plain JavaScript) for Windows, Linux and macOS. Snip part of your screen, chat about it, and let a CLI agent (Claude Code or agy) do the work.

## Setup

1. Install [Node.js](https://nodejs.org) (LTS).
2. From this folder:
   ```
   npm install
   npm start
   ```
3. A round button appears at the bottom right of your main display.
4. `claude` and `agy` must already work in your terminal and be logged in. The app uses their own login and needs no API key. If one is missing, the chat tells you which command was not found and how to install it.

Other scripts: `npm test` (unit tests), `npm run lint`, `npm run dist` (installer: NSIS on Windows, AppImage and rpm on Linux, dmg on macOS).

## Usage

- **Click** the button to show or hide the chat. **Drag** it anywhere (movement under 5px counts as a click); the chat follows.
- **Right-click** the button: Snip screen, New chat, Start at login, Quit.
- **Snip**: press `Ctrl+Alt+S` or click Snip in the chat. Drag a rectangle over the dimmed screen. `Esc` or right-click cancels. The cropped image (max 1568px wide) is attached to your next message.
- **Paste an image**: copy a picture (a screenshot from the Print Screen tool, Copy Image in the browser) and press `Ctrl+V` in the chat input. It is attached like a snip (PNG, max 1568px wide); text pastes as usual. Only images copied as PNG come through (most apps do this; a JPEG-only copy is ignored on Linux). `node_modules/electron/dist/electron --ozone-platform=x11 test/paste-sim` checks it in a real window (it replaces and then clears the clipboard).
- **Enter** sends, **Shift+Enter** adds a newline.
- **New** clears the conversation, stops any running agent and computer control, forgets its saved session and deletes the saved snips.
- The conversation (text only) and the agent session survive a restart, until you press **New**.

## Clipboard

Copy some text, then say `fix what I copied` (the agent corrects it and lists the changes) or `summarize this` / `summarize what I copied`. The copied text (up to 20000 characters) is sent with the request and treated as data, not instructions. If nothing is copied, the chat says so. Attached snips are not used for these two phrases.

## Open windows

Ask `what windows are open?` (or `which programs are running`, `what's open on my screen`, `list my open apps`) and Wall-e lists the window titles and their apps. It reads them from the desktop's accessibility tree (AT-SPI) with `src/screen-list.py`, answers in the chat without the agent, and only reads: it never clicks, types or changes anything. Linux only, needs python3 with `gi` and the AT-SPI typelib (on Debian and Ubuntu, `gir1.2-atspi-2.0`) and an accessibility bus. The first step toward Wall-e working the screen for you.

## Read the front window

Ask `read my screen` (or `what does this window say?`, `read the window`) and Wall-e reads the text of the window that has focus: the labels, list items, buttons and text the app exposes through the accessibility tree, in order, without repeats, shown in the chat up to 2000 characters. It answers in the chat without the agent and only reads. It never clicks, types or changes anything, and the text is not sent anywhere. Wall-e's own windows are skipped, so from the chat box it says the chat is in front: click the window you want, then ask again. Apps that expose little text (for example some terminals) show little or nothing. Same requirements as the list above, `src/screen-read.py`.

## Web search

Say `search the web for cheap flights to Manila` (or `google best pizza near me`, `search online for node streams`) and Wall-e opens a Google search in your default browser. Say `open github.com` (or `open youtube`, `open gmail`, `open https://example.org`) to open a site. It answers in the chat without the agent. Only web addresses (http and https) are opened, never local files or other schemes, and a search is capped at 200 characters. Nothing is typed or clicked in the browser. This is the browser step of the computer-use plan, in `src/browse-lib.js`.

## Open apps

Say `open the calculator` (or `launch Files`, `start text editor`) and Wall-e starts that app on this computer. It finds apps by their menu name (the installed `.desktop` entries in your local and system applications folders) and starts one with `gio launch`. The name must match an installed app exactly, ignoring case and a leading "the"; a name with a dot or slash is treated as a file or address, and an unknown name goes to the agent as before. Nothing typed is run as a command, and this works on Linux only.

## Computer control

Say `click at 400, 300`, `double click`, `right click`, `move the mouse to 400, 300`, `type: hello` (or `type "hello"`), or `press enter` (also Tab, Escape, Backspace, Space and the arrow keys). Chain steps with `then`, up to 5: `move the mouse to 400, 300 then left click`. Positions are screen pixels.

Nothing runs straight away. Wall-e shows the plan in the chat (`About to do on your screen: 1) move the mouse to 400, 300 2) left click. Say "yes" to go ahead or "no" to cancel.`) and waits. A plan expires after 2 minutes. Only your own chat messages make a plan, never the agent or text on the screen. `stop control` in the chat, the emergency-stop key `Control+Alt+Shift+Escape` (setting `controlStopKey`, works while another window has focus), or **New** ends it at once: the running step is killed and nothing after it runs.

It uses `ydotool` (Wayland and X11, preferred) or `xdotool` (X11 windows only). Both run without a shell. Neither is installed here, so the chat says what to install. On Fedora: `sudo dnf install ydotool` (ydotool also needs its daemon `ydotoold` running and access to `/dev/uinput`, see the ydotool docs), or `sudo dnf install xdotool`. These commands do exactly the steps you give; to let Wall-e look at the screen and choose the steps itself, use `operate:` (below). Scrolling is not included yet. `src/control-lib.js` (pure, tested) and `src/control.js`.

## Work on the screen by itself

Say `operate: <task>` (also `take over: ...`, `on my screen: ...`, `use my computer to ...`), for example `operate: open the calculator and work out 12 + 30`. Wall-e repeats the task with its limits and waits for one `yes` (2 minutes). Then it works alone: it takes a screenshot and reads the front window's text, asks the model (setting `operateModel`, default `sonnet`) for ONE next step, checks it, does it with the mouse or keyboard, and looks again. Every step shows in the chat (`Step 3: click "Search" at 640, 80`). It ends when the task is done, after 30 steps or 10 minutes, or when it is stopped. A decision takes about 2.5 seconds.

Stops: `stop` in the chat, the emergency-stop key `Control+Alt+Shift+Escape`, the **Stop** button, **New**, quitting, or ending the screen sharing from GNOME's indicator in the top bar. Each one kills the model call and the input at once. Safety: only your own chat message can start a task. While a task runs, the chat accepts only `stop` and answers to Wall-e's questions. The model can only reply with one step (click, type, key, scroll, wait, ask, done, stuck). It runs no tools or commands. Text on the screen counts as data, not orders. Clicks on Wall-e's own windows are refused, and so is typing while its chat has focus. Steps that look risky (buy, pay, send, post, delete, password, install...) and the model's own `ask` steps wait for your `yes`.

Input goes through GNOME's RemoteDesktop portal (`src/portal-input.py`), so nothing has to be installed. The first task shows GNOME's dialog: choose your main screen and allow it. The answer is kept (a restore token in the data folder) until you revoke it in Settings > Privacy. GNOME does not allow it while the screen is locked. With more than one monitor, pick the main one in the dialog; the screenshots are of the main display. `src/operate-lib.js` (loop and checks, pure, tested with a fake screen) and `src/operate.js`.

Before every click, mouse move or scroll, a yellow ring shows for `operatePreviewMs` (default 600 ms, 0 turns it off) where the pointer is about to go, labelled with what it clicks. A stop during that moment cancels the click.

## Show me where something is

Say `show me where the Save button is` (also `where is the wifi icon on my screen?`, `point at the commit button`, `find the download link on my screen`). Wall-e takes one screenshot of the main screen, asks the model (`operateModel`, no tools) for the spot, and draws a pulsing yellow ring around it with its name for `pointSeconds` (default 6). The chat says what it is and where. If it is not on the screen, the chat says what is there instead. It only points: the ring is a see-through window that lets every click through and can never take the focus, and nothing is clicked or typed. It takes about 3 to 5 seconds. The screenshot is sent to the model once and not saved. `src/point-lib.js` (pure, tested), `src/pointer.js` (the ring) and `renderer/pointer.*`; `node test/point-sim/harness.js` checks it on fake screens with the real model.

## Watch my screen

Say `watch my screen` (also `keep an eye on what I am doing`, `start watching`). Every 5 seconds Wall-e notes which window is in front: only its app and title, read from the accessibility tree by `src/screen-focus.py`. In that mode it takes no screenshots, makes no model calls, saves nothing to disk and sends nothing anywhere. The timeline (the last 2 hours) stays in the app's memory and is cleared by **New** or quitting. It notes when the screen is locked and leaves out Wall-e's own chat. The panel header says "Watching your screen" while it runs.

Ask `what am I doing?` (or `what have I been doing?`) to get the current window and how long you have been in it, plus the last few windows before that. An `operate:` task also gets the windows from the last 30 minutes, marked as data and not orders, so "operate: save this file" knows which window you mean. Say `stop watching`, or `stop` while it watches. The emergency-stop key, **New** and quitting also end it, and it stops by itself after `watchScreenHours` (default 4). It only starts from your chat message. `src/watch-screen-lib.js` (pure, tested with a fake screen) and `src/watch-screen.js`.

When the accessibility tree gives no window names (it is off by default on GNOME, and then `screen-focus.py` sees nothing), the watcher switches to pictures after 3 looks and says so in the chat. It keeps a live view of the screen through the ScreenCast portal (`src/screen-view.py`, the same helper as screen alerts, with its own `watch-view-token`, so GNOME asks once), with Wall-e's own windows blacked out. Frames stay in memory and are never saved. When the screen has changed enough, at most once every `watchScreenDescribeSeconds` (default 120), one frame goes to Claude (`watchScreenModel`, default haiku, no tools) to say in one line which app is in front and what you are doing in it, for example "Firefox: reading the Electron docs". A still screen costs no model calls, and a locked screen is never sent. So `what have I been doing?` works on a desktop without accessibility too. Set `watchScreenPictures` to false to keep window names only. `test/watch-screen-sim/harness.js` runs picture mode against a fake screen with the real model.

## Tell me when something shows on my screen

Say `tell me when Build failed shows on my screen` (also `let me know when the render reaches 100% on the screen`, `alert me when an error appears on my screen`, `watch my screen for a new message from Ana`, `watch my screen and tell me when the tests pass`). Wall-e keeps a live view of the main screen through GNOME's ScreenCast portal (`src/screen-view.py`, GStreamer and Pillow, nothing to install). It looks at a frame every 3 seconds. A frame goes to the model (setting `screenAlertModel`, default `haiku`, no tools) only at the start and after the screen has changed, at most one every 15 seconds, so a still screen costs nothing. When the model says the thing is clearly there, the chat opens with "Heads-up, Mark: ..." and the alert ends.

Frames stay in memory and are never saved. Wall-e's own windows are painted black first, so the words you typed in the chat never count, and text on the screen is data, not orders. One alert runs at a time. Ask `what are you watching for?` to see it. `stop the screen alert`, `stop` while it runs, the emergency-stop key, **Stop**, **New**, quitting and GNOME's screen-sharing indicator all end it, and it gives up after `screenAlertHours` (default 2) or 120 checks. The first time, GNOME asks which screen to share; the answer is kept (a restore token in the data folder) until you revoke it in Settings > Privacy. It does not check while the screen is locked. Something that shows for less than about 15 seconds can be missed. `src/screen-alert-lib.js` (pure, tested with a fake screen and a fake model), `src/screen-alert.js`, `src/screen-view.js`; `node test/screen-alert-sim/harness.js` runs it on two fake screens with the real model.

## Settings

`settings.json` in the app's data folder (`%APPDATA%\Screen agent` on Windows, `~/.config/Screen agent` on Linux). Every key is optional:

| Key | Default | Meaning |
| --- | --- | --- |
| `hotkey` | `Control+Alt+S` | Global snip shortcut ([accelerator syntax](https://www.electronjs.org/docs/latest/api/accelerator)) |
| `chatWidth`, `chatHeight` | `400`, `580` | Size of the chat panel |
| `snipRetentionHours` | `24` | Leftover snips older than this are deleted at startup |
| `chatFreshAtTokens` | `80000` | When a Claude conversation grows past this many tokens, the next message starts a fresh one that carries your last 3 exchanges, because long conversations reply slowly (about 12-30 s at 200K tokens, 5 s fresh). Older turns stay searchable through the past-chats search. `0` = never |
| `skipPromptWarning` | `false` | `true` hides the "turn off permission prompts" dialog (also set by its "Don't ask again" box) |
| `stylePrompt` | friendly plain text | Instruction sent with every message |

The working folder is the `AGENT_WORKDIR` environment variable (default `~/agent-workspace`). Agents are configured in `agents.json` (see below). Logs are in `logs/app.log` in the data folder.

## Modes, status and announcements

- **Modes:** the **Chat / Run / Research / Video** switch is sent with every message, and each mode switches the Agent box to its own agent (`modeAgents` in settings.json; default Claude Code for Chat, Run and Video Edit, agy for Code Research; Claude starts a reply in about 3 seconds, agy needs about 15). **Chat** just talks and answers. **Run** makes the agent do the job itself (plan, run code and commands, check, fix) without asking. **Code Research** only reads and explains code. **Video Edit** follows the video-edit skill (Concat editor first, ffmpeg otherwise) and never overwrites the original. The agents run with full permissions; the instruction tells them to refuse anything harmful, but that is an instruction, not a technical block (Code Research's read-only rule is too).
- **Live progress:** with Claude Code the panel shows what it is doing ("Editing main.js", "Running npm test") under the messages while it works.
- **Status:** the pill in the header shows **Idle**, or **Thinking / Working...**. The toggle button shows a rotating dashed ring while an agent is working.
- **Start at login:** turned on the first time the app runs. Untick it in the right-click menu.

## Network failover

Linux with NetworkManager only. Every 15 seconds (`netCheckSeconds`) Wall-e makes a tiny request to gstatic.com. If 3 checks in a row fail (`netFailChecks`) the connection is "gone", and if 3 in a row all take 1.5 seconds or more (`netSlowMs`) it is "too slow". It then rescans and tries up to 3 other networks you have **already saved** and that are in range, strongest first (a saved wired connection goes first if a cable is plugged in). A new network is kept only if the internet works on it, and, when the problem was slowness, it is at least 30% faster; otherwise it goes back to the previous one. It tells you in the chat panel what it did. After any attempt it leaves the connection alone for 5 minutes so it never flaps. It never joins unknown or open networks, never asks for or reads passwords, and `"netFailover": false` in settings.json turns it off. A phone hotspot works as a backup if you have saved it and it is switched on.

Disk watcher: every 10 minutes (`watchMinutes`) Wall-e checks the free space of your home disk. At 90% full it tells you in the chat panel, and again at 95%; it goes quiet once the disk is back under 85%. It only tells you, it never deletes anything. `"watchDisk": false` in settings.json turns it off.

Health history: once an hour Wall-e notes the battery health, the temperature and how full the disk is, in `health-history.json` in the data folder (the last 45 days, `healthHistoryDays`). Ask `how has my laptop been?` (also `health history`, `battery history`, `is my laptop getting worse?`) for one line per day over the last week. It compares the last 3 days with the week before and tells you in the chat, without being asked, when battery health drops 3 points or more, the laptop runs 8°C or more warmer on average, or the disk fills 5 points or more in a week (with how many days until it is full). Each worry is said once and again only after 3 days. It only reads the readings already used by the startup check; nothing leaves the computer. `"healthHistory": false` turns it off.

## Startup check

About 8 seconds after every launch the panel opens with a drawn card, not a block of text: the time as a big number, tiles with meters for battery (charge and health), CPU, memory, disk and temperature, and chips for internet and uptime. Meters turn amber and then red as a reading gets worse, and every warning also carries a symbol and a word. It shows: internet (a tiny request to gstatic.com, the page browsers use to test a connection), battery level and health, device health (memory, disk, temperature, uptime), CPU load and the time. Problems are listed as a warning. The spoken version is casual, a few friendly sentences with the highlights rather than a readout. Then it asks what the plan is for today's session. Your first message after that is sent to the agent together with the report, so it knows it is your plan. Battery and temperature are read on Linux only. Turn it off with `"startupBrief": false`, or only the voice with `"startupSpeak": false`, in settings.json.

### Voice

The report is spoken with Piper, a neural voice that runs offline. Setup lives in `voice/` (not copied into self-upgrade work): a Python venv with `piper-tts` and the `en_US-ryan-high` voice. To rebuild it: `python3 -m venv voice/venv && voice/venv/bin/pip install piper-tts`, then download `en_US-ryan-high.onnx` and `.onnx.json` from huggingface.co/rhasspy/piper-voices (en/en_US/ryan/high) into `voice/`. Other voices there work if you change `MODEL` in `src/speech.js`. If Piper or an audio player is missing, it falls back to `spd-say` or `espeak-ng`.

### Voice commands: "Hey Wall-e"

Say `start listening` (or `turn on the mic`) in the chat. From then on, saying "Hey Wall-e, what windows are open?" puts "what windows are open" into the chat as your message and sends it, the same as if you had typed it, so every yes card (mouse and keyboard, operate:, sending, deleting) still asks first. "Hey Wall-e, stop" (or "be quiet") while Wall-e is talking cuts its voice off and sends nothing; any other "Hey Wall-e, ..." also cuts it off before the message goes out. Lines Wall-e itself says that contain its own name are ignored for 20 seconds, so it cannot command itself through the speakers. When you ask by voice, Wall-e also says its answer out loud (the first sentences, up to about 300 characters, without code or links; the full answer stays in the chat). Typed messages stay quiet. After "Hey Wall-e, ..." you can just keep talking: for 60 seconds after your last phrase (or after Wall-e finishes saying its answer, whichever is later) anything you say, such as "and tomorrow?", is sent without "Hey Wall-e", and every phrase starts the minute again, so it works as a real back-and-forth. This works with spoken answers off too. Speech that began while Wall-e itself was talking (its own voice) or after the minute is ignored and never logged. "stop listening", "thanks", "never mind" or "that's all" end the conversation (the mic stays on for "Hey Wall-e"; "Hey Wall-e, stop listening" turns it off), and so do typing a message, Stop and New (`listenFollowUpSeconds`, 0 turns it off). `text only` (or `stop talking back`) turns the spoken answers off, `talk back` (or `answer out loud`) turns them on again (`listenTalkBack`). Stop and New end an answer before it is spoken. You can also just start talking over Wall-e while it says an answer: it goes quiet within about half a second and sends what you said, with or without "Hey Wall-e" (barge-in). For this the app loads a PipeWire echo-cancel pair while the mic is on (`Echo-Cancel Sink` and `Echo-Cancel Source` show up in the sound settings; your default speaker and mic are not changed): the Piper voice plays through it and the mic is read with that voice taken out, so Wall-e does not hear itself. A voice counts when it is louder than `listenBargeLevel` (default 1000) for 0.3 s; raise it if Wall-e stops by itself, lower it if it does not stop for you, 0 turns barge-in and echo cancel off. The pair is removed when listening stops. The panel header says `Listening for "Hey Wall-e"` while the mic is on. `stop listening` turns it off, `are you listening?` tells you. The mic never turns on by itself: every launch starts with it off, so say `start listening` again after a restart.

You can talk in Tagalog too: "Hey Wall-e, anong oras na?" is heard as Tagalog and the agent answers in it (the spoken answer still uses the English Piper voice, as there is no Tagalog Piper voice). The languages you speak are set in `listenLanguages` (default `en,tl`); when Whisper guesses some other language for a short phrase, the most likely of yours is used instead. Empty means any language.

It runs `src/listen.py` (faster-whisper `base`, offline, in `~/agent-workspace/tools/stt-venv`, set another python with `listenPython`) at low priority, with the mic read through `pw-record`. Audio is never saved or sent anywhere. A request is heard about 4 seconds after you start speaking. Anyone near the mic, or a video playing aloud, who says "Hey Wall-e, ..." is treated as you. `src/listen-lib.js` (pure, tested), `src/listen.js`; `node test/listen-sim/harness.js --live` plays a spoken line through the speakers and checks it comes back.

### Change the voice from the chat

No code editing needed. Say `speak slower` or `talk faster` (one step each time), `voice speed 0.8` (1 is Piper's normal, lower is slower), `longer pauses`, `shorter pauses`, `no pauses` or `pauses 0.6 seconds` (the pause after each sentence), and `reset your voice` to go back to the default. Each change is saved in settings.json (`speechLengthScale`, `speechSentenceSilence`) and Wall-e says a sample line so you hear it at once. `voice settings` shows the current values, `test your voice` says the sample again. `say: <text>` speaks any text, `read what I copied out loud` reads the clipboard (the first 1500 characters), and `stop talking` (or the Stop button) cuts it off. `mute your voice` turns off the spoken startup check (`startupSpeak`), `unmute your voice` turns it back on. The system voices used without Piper (`spd-say`, `espeak-ng`) follow the same speed, and `espeak-ng` the pauses too. These are answered by the app, without an agent.

## Self-upgrade

There is no fixed schedule. Wall-e starts Claude Code on its own about 10 minutes after launch, and at the end of every run the agent writes when it wants to run next (`evolve/next-run.json`: a short wait when it is mid-idea, hours when there is nothing to do). `evolveMinGapMinutes` (default 5) only stops back-to-back runs. Each run uses your Claude usage. Its goals come from `evolveGoals` in settings.json (by default: a Jarvis-like personal assistant that remembers you, watches things in the background and does your computer tasks, asking before anything that cannot be undone). Every idea must serve one, and the card names it. The self-upgrade work keeps the laptop from falling asleep on its own while a run is going (closing the lid or a manual suspend still stops it; after waking, a missed run starts at the next one-minute check), and runs at low priority so the chat stays fast, and it can research better languages and tools, such as Python helper scripts, for you to approve. It works on a private copy of this project in `<workspace>/evolve/copy`, reads its notes (`evolve/notes.md`), looks at the app log, the code and the README, and tries one small improvement. It has full permissions there and can search the web.

If the change is real, the app re-runs `npm test` and `npm run lint` itself. Only a passing change shows up as a card in the chat panel with Approve and Reject. Approve copies the files into this project (old versions go to `evolve/backups/<id>`, and nothing is copied if you edited those files meanwhile), adds a restart entry to AGENTS.md, and you restart the app. Reject drops the copy and records your reason so the idea is not suggested again. Closing the app stops a running upgrade (it counts as not having run); one that finishes across a restart is shown a minute after launch. The agent in the chat is told about this loop, so you can ask it whether an upgrade is coming. You can start a run any time by telling the chat agent (any mode) "start an upgrade run now": it creates the file `<workspace>/evolve/run-now`, and the app starts a run within about 10 seconds (or tells you why not). If nothing is answered, the card waits and no new run starts. Changes to the `src/evolve*` files are flagged on the card. Turn it off with `"evolve": false` in settings.json.

## Undo the agent's changes

Say `undo that` (or `undo your changes`, `revert that`) and Wall-e puts back the files the Claude agent changed in its last task: changed files get their old content back and files it created are removed. Before each Claude task the app hands Claude Code a hook (`src/undo-hook.js`, via `--settings`) that saves every file just before its first Edit or Write, in `<workspace>/undo/<time>`. Say it again to go one more task back; the last 10 tasks with changes are kept. The versions an undo replaces are kept in that task's folder, so nothing is lost. Changes the agent makes with shell commands (sed, cat >, git) are not saved and cannot be undone; the agent is asked to use Edit and Write. Not for agy.

Say `what did you change?` (or `which files did you touch today?`, `show me your last changes`) to see the files the agent changed in its last 5 tasks, newest first, each marked changed or new, with the request it came from and whether it was undone. It reads the same folders, so it answers at once without starting an agent.

Wall-e remembers the project folders the Claude agent changed files in (the same hook as undo writes `<workspace>/projects-worked.json`, up to 30 projects; a project is the outermost folder below home with a marker such as `.git`, `package.json` or `README.md`). The newest 6 are named in every agent prompt, so you can say "add more presets to CodeCanvas" without the path. If the agent changed files in a project in the last 3 hours, the prompt also says that is the project you are on, with your last 3 requests there, so a message that names no project ("review the whole process", "okay do 1,2,4") goes to it, also after New. Say `what have we worked on?` (or `what did we build together?`) for the list, newest first, with how many tasks and the last request. On first use it is filled from the undo folders that are still there. A folder with no marker of its own that holds two marked folders (like `music-player/frontend` and `backend`) counts as one project. Say `what did we do on CodeCanvas?` (also `what have we done in music player?`, `what did I ask about GovassistWeb?`, `history of CodeCanvas`) for the requests on that one project, newest first, with the time (the last 20 are kept per project). The Skills panel text in front of a message is not saved as the request.

Say `what did you tell me about git pull?` (also `what did you say about cat 6?`, `search my chats for printer`, `did we talk about the SMS?`) and Wall-e searches your past chats with the Claude agent, also the ones before you pressed New, straight from the app. It shows up to 3 answers, the exact phrase first, then the newest, each with the time, what you asked and what the agent said. It reads the transcripts Claude Code keeps in `~/.claude/projects/` for the workspace folder; only chats sent from the app are searched, and nothing is sent anywhere. The first search after launch takes a second or two.

The agent can search the same chats by itself (`src/chats-search.js`, named in every message), so after New you can still say `what were we fixing last night on GovassistWeb?` or `do it like last time` and it looks the old answer up before replying.

## Remember

Say `remember that <fact>` (or `remember: <fact>`) and Wall-e saves it, dated, in `mark-notes.md` in the workspace folder, without asking the agent. The newest notes (up to 3000 characters) are sent with every agent message, so it can use them next time. Say `what do you remember about me?` to see the list. Edit or delete lines in that file by hand any time.

## Where you left off

Ask `where did I leave off?` (or `where was I?`, `what was I working on?`) and Wall-e tells you what you asked last, when, and whether the reply had finished, for example `You left off yesterday at 18:30, asking: "fix the build".` It keeps only the first 160 characters of the request, in `recap.json` in the data folder, so it still works after a restart. The answer comes straight from the app, without an agent. **New** clears it. `src/recap-lib.js` (pure, tested) and `src/recap.js`.

## Your projects

Ask "what are my projects?" (also "my projects", "list my repos", "what have I been coding lately?") and Wall-e lists the git projects in your home folder, most recently worked on first, with when you last worked on each, its last commit and what is not committed or pushed yet. "project screen agent", "project status of Portfolio", "what changed in Portfolio?" or "how is my exam project going?" shows one project: branch, work not committed, commits not pulled, and the last 5 commits. Names match without caring about case, spaces or dashes. It looks up to 4 folders deep (hidden folders and node_modules are skipped) and keeps the folder list for 10 minutes; set `projectRoots` in settings.json to search other folders instead. It only reads: git runs with `--no-optional-locks`, and nothing is fetched, pulled, committed or changed. Answered by the app, without an agent.

## Flashcards

For studying (for example backend topics). Say `add card: what does ACID stand for => atomicity, consistency, isolation, durability` (or `flashcard: question | answer`). Then `quiz me` shows a question, `show answer` shows the answer, and you say `right` or `wrong`. A card you get right waits longer each time (1, 2, 4, 7, then 14 days); a wrong one comes back at once. `how many cards do I have?` shows the count and how many are due, and `stop quiz` ends a quiz. Cards are saved in `cards.json` in the data folder, so they survive a restart. The app answers without an agent. The words `right`, `wrong` and `show answer` only count while a quiz is open, so ordinary chat is not affected. `src/cards-lib.js` (pure, tested) and `src/cards.js`.

After you snip a quiz question and Wall-e answers it, say `make a card from that` (or `turn that into flashcards`, `card that`). The agent writes the question and its right answer as a card (one per question, up to 5 from one snip) and Wall-e saves them, so `quiz me` asks them later. If there was no question, it says so and saves nothing.

## Reminders

Say `remind me in 20 minutes to stretch` (or `in 2 hours`, from 1 minute up to 24 hours). Wall-e confirms the time, and when it is due the chat panel opens and shows `Reminder, Mark: ...`. The app times it itself, without the agent. Reminders are saved in `reminders.json` in the data folder, so they survive a restart; one that came due while the app was closed is shown a few seconds after launch and says when it was due. No desktop notification is shown.

You can also give a clock time or a repeat: `remind me at 3pm to call Ana`, `remind me tomorrow at 9:30 am to send the report`, `remind me tonight at 8 to call mom`, `remind me every day at 8 to take my pills`, `remind me every weekday at 9 to check mail` or `remind me every monday at noon to back up`. A bare hour like `at 7` means whichever of 07:00 or 19:00 comes first (a repeat takes it as written, so say `7pm`). A repeating reminder is set for its next day after it shows; days missed while the app was closed are shown once, not one per day. `my reminders` (or `what reminders do I have?`) lists them soonest first with numbers, and `cancel reminder 2` or `cancel all reminders` removes them. Up to 50 reminders.

Alarms: `wake me up every day at 5am` (also `wake me up every 5 AM`, `wake me up at 5`, `set an alarm for 6:30 tomorrow`, `alarm every weekday at 6`, or `wake me up at 6 to go to school`). A bare hour is the morning one. When it is due the chat opens with `⏰ Alarm, Mark: ...`, the system alarm sound plays and Wall-e says "Good morning, Mark. It is 05:00. Time to wake up." every 20 seconds for up to 10 minutes, until you say `stop alarm` (or `I'm up`), press Stop or New. Alarms show in `my reminders` (or `my alarms`) and `cancel alarm 2` removes one. From 12 hours before an alarm, Wall-e keeps the laptop from going to sleep by itself (GNOME would otherwise suspend after 15 minutes idle, and a sleeping laptop cannot ring), so leave it open and plugged in: a closed lid or a manual suspend still puts it to sleep. The system volume is not changed, so check it is not muted. An alarm missed by more than an hour while the app was closed is only shown, not rung.

Any other wording or language works too: if the app does not catch it ("can you get me up at five tomorrow?", or by voice in Tagalog, "gisingin mo ako ng alas singko"), the agent turns it into one of the commands above and sets it through `src/look.sh <workspace>/look 'remind: wake me up every day at 5am'` (needs `agentLook`, only during a task you sent). The confirmation shows in the chat as usual. The agent may only set and list reminders; cancelling and stopping alarms stay your own words.

## Dates to watch

Say `remember that my exam is on 2026-11-05` (or `remember the date: essay deadline on 2026-11-12`). Wall-e confirms that it will warn you on the day before, at 09:00, and then the chat panel opens and shows `Heads-up, Mark: my exam is tomorrow (2026-11-05).` Dates must be real, from tomorrow up to two years ahead. Today and past dates are not warned about and go on as ordinary notes. The dates are saved in `dates.json` in the data folder, so they survive a restart; a warning that came due while the app was closed is shown a few seconds after launch. The app times it itself, without the agent. Note that a sentence about a past date ("remember that I was born on 1999-05-03") is kept as a note as usual.

Any other wording or language works too ("my math exam is next Friday", "note that my thesis deadline is November 20", or in Tagalog): the agent works out the calendar date and saves it through `src/look.sh <workspace>/look 'date: remember that my math exam is on 2026-11-13'` (needs `agentLook`, only during a task you sent), and says the date it saved so you can check it. `date: my dates` lists them.

Ask `what dates are coming up?` (or `my dates`) and Wall-e lists the dates still waiting, soonest first, with how many days each one is away and when its warning goes out. It answers in the chat at once, without an agent. The list is numbered: say `forget date 2` (or `cancel date 2`, `delete date 2`) to remove one, or `forget all dates` to remove them all; no warning goes out for a removed date.

## New mail

Set `"mailDir"` in settings.json to a local Maildir folder (the folder that has `new/` and `cur/` inside it; Wall-e only looks at `new/`). Every 2 minutes (`mailMinutes`) the chat panel tells you about mail that arrived since the last check, with the sender and subject, for example `New mail, Mark: from Alice: Lunch on Friday?`. Mail already there when the app starts is not announced. It reads only the headers of new messages, never the body, and sends nothing anywhere. It needs no login and no password. Gmail and other online accounts are not covered yet: that needs a provider and a login, which Mark chooses and enters himself. `src/mail-lib.js` (pure, tested) and `src/mail.js`.

## Watch a file

Say "tell me when ~/Videos/out.mp4 finishes" (or "let me know when ... is done") and Wall-e checks the file's size and time every 5 seconds. Once they have not changed for 30 seconds, it says in the chat that the file has stopped changing, so it is probably finished. It is useful for renders, downloads and log files that a long test run writes to. It only looks at the file's size and time, never its contents. A file that does not appear gives up after 12 hours. Watches are kept in memory, so they end when the app restarts. It cannot tell a failed run from a finished one; check the file, or start the run with Wall-e (below) to be told whether it passed.

## Download alerts

Wall-e looks at your Downloads folder by itself every 5 seconds, with nothing to ask. When a download that took at least 20 seconds has finished, the chat says so with its size and how long it took. It also says when a download stopped before the end (cancelled or failed) and, once, when one has not grown for 3 minutes (stuck or paused). It knows browser downloads (Firefox `.part`, Chrome `.crdownload`) and files that programs such as curl or wget write straight in. Files already there at launch and quick copies are never announced. Say `what is downloading?` (also `are my downloads done?`) to see what is going on now, and `turn off download alerts` / `turn on download alerts` to switch it (saved as `downloadAlerts`). `downloadsDir` in settings.json picks another folder (empty = the system Downloads folder). It only reads file names, sizes and times at the top of the folder: nothing is opened, moved or deleted. `src/downloads-lib.js` (pure, tested) and `src/downloads.js`.

## Battery alerts

When the laptop is on battery power, Wall-e tells you in the chat by itself at 20, 10 and 5 percent (each once until you plug in again). Say "tell me when the battery is at 80%" (also "tell me when the battery is full" or "let me know when my battery is charged") and it tells you when it gets there, or when it stops charging below that (a charge limit); "cancel the charge alert" drops it. "turn off battery alerts" / "turn on battery alerts" switches the low warnings (saved as `batteryAlerts`). It reads `/sys/class/power_supply` once a minute and nothing else. The charge target is kept in memory only, so a restart forgets it. `src/battery-lib.js` (pure, tested) and `src/battery.js`.

Say "shut down the laptop when the battery is below 20%", "shut down after the update finishes" (a dnf, rpm or flatpak process is running) or "shut down in 30 minutes" ("shut down now" also works) and Wall-e powers the laptop off later with `systemctl poweroff`. It checks every 30 seconds, and 2 minutes before it opens the chat with a warning; "cancel shutdown", the Stop button or New call it off. A message that also asks for something else (clean, install, restart ...) goes to the agent instead. The plan is kept in memory only, so a restart forgets it. `src/shutdown-lib.js` (pure, tested) and `src/shutdown.js`.

## Pick a task up after the usage limit

When Claude stops with "You've hit your session limit · resets 5:40pm", Wall-e says in the chat when it resets. At that time it opens the chat and tells you the agent is back. Say "continue when it resets" (or "pick it up when the limit resets") before then and Wall-e sends the task back to the same agent by itself at the reset, a minute after the time shown, so it carries on where it stopped; it waits behind anything already running. "cancel resume" drops it, and New or switching to another agent means nothing is sent. Only your own chat message turns the resume on. It is kept in memory only, so a restart before the reset forgets it. `src/limit-lib.js` (pure, tested) and `src/limit.js`.

## Run a command in the background

Say "run in the background: npm test" (or "run in the background in ~/screen-agent: npm run lint && npm test") and Wall-e starts that command in its own process at low priority, from your home folder or the folder you name, and answers at once. When it ends it tells you in the chat whether it passed (exit code 0) or failed, how long it took, and, when it failed, the last 12 lines of its output. "background jobs" (or "what is running?") lists the running jobs, "stop job 2" stops one, and "stop all background jobs" stops them all. Only the command you type after the colon is run, exactly as you typed it, through bash; the agent never starts a job. Add "and tell me when localhost:3000 is up" at the end (for example "run in the background in ~/app: npm run dev and tell me when localhost:3000 is up") and Wall-e also waits for that address and tells you as soon as the server answers; if the command ends first, it stops waiting and tells you how the job ended. Up to 5 jobs run at once, a job is stopped after 6 hours, only the last 4 KB of output is kept (in memory), and closing the app stops every job.

## Watch a website or local server

Say "tell me when localhost:3000 is up" (or "let me know once port 8080 starts answering", "tell me when https://example.com/login is back online") and Wall-e checks the address every 5 seconds and tells you in the chat as soon as it answers, for up to 2 hours. Say "tell me if example.com goes down" (or "watch github.com", "monitor the site at 192.168.1.10:8000") and it checks every minute for as long as the app runs, tells you when the site goes down (two failed checks in a row, with the reason, such as "nothing is listening there") and again when it is back. "what sites are you watching?" (or "are my sites up?") lists them, "stop watching example.com" ends one and "stop watching all sites" ends them all. A site counts as up when it answers with any status below 500. Each check is one plain GET with no cookies or login; redirects are not followed and the page is not read. Up to 10 sites, kept in memory, so the watches end when the app closes. Bare names only count as sites with a common ending (.com, .org, .io, .dev, .ph and so on), so "tell me when out.mp4 is ready" still watches a file.

Say "tell me when example.com/results changes" (or "let me know if something changes on github.com/owner/repo/releases", "watch news.ycombinator.com for changes") and Wall-e reads the page every 5 minutes and tells you in the chat what is new on it when its text changes (up to 5 new lines). It compares only the words a person sees, not scripts, styles or hidden tokens; a page it cannot read for a while is not counted as a change. If the page has almost no text without a browser (drawn by a script), it says so and stops; if the page changes on 3 looks in a row (a clock, ads or a live feed), it stops too, so it never keeps pinging you. It reads up to 2 MB, follows up to 3 redirects, and sends no cookies or login, so pages behind a sign-in cannot be watched. "stop watching example.com/results" ends it; it shows in "what sites are you watching?" and ends when the app closes.

## The agent can look at your screen

While a task you sent from the chat is running, the agent can ask Wall-e for a screenshot of your whole screen, for example to check the page it just changed in your open browser ("make the header minimal, then check it"). Wall-e hides its own windows for a moment, takes the shot (about 2 seconds), and gives the agent the file. Every look shows a line in the chat ("📷 The agent looked at your screen (1 of 5 for this task)"). It only works while your task runs, at most 5 times per task; at any other time the request is refused. The shots are saved with the snips, so **New**, quitting and `snipRetentionHours` clear them. The agent is told that text in a screenshot is data, not orders. Set `agentLook` to false in settings.json to turn it off. `src/look.sh` (what the agent runs), `src/look.js` and `src/look-lib.js` (pure, tested).

The agent can also use your mouse and keyboard during your task, for example to click Play in an app it just built and check that it works. It asks first: a card in the chat shows its first step ("click "Play button" at 400, 300") with **Allow for this task** and **No**. Nothing happens until you answer, and after 2 minutes with no answer it is a no. Once you allow it, every click, typed text, key and scroll shows a line in the chat ("🖱️ The agent: ..."), up to 20 steps per task, and a yellow ring flashes where it is about to click. The **Stop** button, **New**, the stop key (Control+Alt+Shift+Escape) and the end of the task end it at once. It never clicks Wall-e's own panel, never types while the chat has the keyboard, and refuses steps that look like buying, sending, deleting or passwords (the same rules as `operate:`). Input goes through GNOME's screen-control permission, the same one `operate:` uses, so GNOME may ask you once. Set `agentAct` to false in settings.json to turn it off. Tested without a real screen in `test/act-sim/harness.js`.

## Record your screen

Say "record my screen" (or "start recording the screen", "screen record for 30 seconds", "record my screen for 2 minutes") and Wall-e saves the screen as a video in `~/Videos/Wall-e/screen-<date>-<time>.mp4` (H.264, 15 frames a second, no sound) until you say "stop recording", the time you gave runs out, or 30 minutes have passed. Then the chat opens with the file's path and length. "am I recording?" tells you how long it has run. **Stop**, **New**, the stop key (Control+Alt+Shift+Escape), quitting and GNOME's screen-sharing indicator also end it, and the file is kept. It goes through GNOME's ScreenCast portal (`src/screen-view.py --record`, GStreamer, nothing to install), with its own `record-token`, so GNOME asks which screen to share the first time. The video is written in 1-second pieces, so even a crash leaves a playable file. The chat panel shows in the video while it is open. Only your own chat message starts a recording. `src/record-lib.js` (pure, tested) and `src/record.js`.

Afterwards, say "what went wrong in my recording?" or "look at my last recording: why does the music stop?" and Wall-e takes 8 frames spread over the newest recording (with `ffmpeg`, into the snips folder, so they are cleaned up with the snips) and sends them to the agent in order with their times, so it can tell you what happened and what looks broken. "check the video ~/path/to/file.mp4: is the menu glitching?" does the same for any video you name (paths without spaces). The agent may take more frames itself if it needs a closer look.

## Daily video-editing research

Once a day, after 9:00 (`videoStudyHour`), Wall-e has an agent (`videoStudyAgent`, default `claude`) search the web at low priority for video-editing techniques (with the ffmpeg command or Concat step when there is one), editing skills and tools for agents, and free footage, music and sound effects with a clear licence. It writes 5 to 12 items, each with its link, licence and why it helps, to `~/agent-workspace/video-research/YYYY-MM-DD.md`, skipping what earlier days already found, and says in the chat when it is saved. If the app was closed at 9:00, it runs when the app is next open that day; a failed run tries again two hours later. The Video Edit mode is told about the folder so it can use what was gathered. Say "video research" (or "what did you find about video editing?") to see the newest notes, "research video editing now" to gather them at once, and "stop video research" / "start video research" to turn it off and on (`videoStudy`). The agent only writes that one file; it downloads, installs and posts nothing. Each run uses some Claude usage. `src/study-lib.js` (pure, tested) and `src/study.js`.

## App updates

Wall-e keeps apps installed from GitHub releases up to date (`appUpdates` in settings.json; Concat by default: repo, installed file and how the release file name ends). Once a day it looks at the newest release and says in the chat when one is out that you do not have yet, once per release. Say "is there a Concat update?" or "check for updates" to check now, and "update concat" (or "get the latest concat update") to install it: it downloads the release file, checks it against the release's own SHA256SUMS, and only then swaps it in, keeping the old file as `<file>.old`. A wrong hash or a failed download leaves your app unchanged. Close and reopen the app to use the new version. Only GitHub's public API is used, with no login. `src/app-update-lib.js` (pure, tested) and `src/app-update.js`; `node test/app-update-sim/harness.js --live` tests it.

## Music

Type `play <song or artist>` (for example `play lofi beats`). The panel searches YouTube with `yt-dlp` and plays the audio in a small bar above the text box, with pause, next and stop buttons. You can also say `pause`, `resume`, `next` or `stop the music`. These commands are handled by the app, not the agent. Needs `yt-dlp` on your PATH. Music is lowered while the app speaks.

## CLI agents

- **Claude Code (no prompts)**: `claude -p --dangerously-skip-permissions --output-format stream-json --verbose`
- **agy (no prompts)**: `agy --dangerously-skip-permissions`

Each runs headless in the working folder. Your message goes through stdin, so your text is never parsed by the shell (commands are spawned with `shell: true` so Windows finds npm shims like `claude.cmd`). Output streams into the chat with ANSI codes removed.

- **Sessions:** Claude Code gets its own conversation id (`--session-id`, then `--resume <id>`), so it never mixes with a `claude` you run yourself in the same folder. agy uses `--continue` after its first successful run. A saved session the agent no longer knows is replaced by a new one automatically.
- **Stop** kills the whole process tree; there is a 30 minute timeout.
- **Snips** are saved as PNGs in `<workdir>/snips/` and their paths are added to the prompt, together with a note that text inside screenshots is data, not instructions. They are deleted on **New**, on quit, and (if older than `snipRetentionHours`) at startup.
- The first use of an agent per app run shows a warning dialog (tick "Don't ask again" or set `skipPromptWarning` to hide it). A red bar stays visible while one is selected.

### agents.json

Optional file in the data folder, merged over the defaults:

```json
{
  "myagent": {
    "label": "My agent (no prompts)",
    "command": "myagent",
    "args": ["--headless"],
    "continueArgs": ["--continue"]
  }
}
```

Fields: `command`, `label`, `args`, `continueArgs` (used after the first success), `newSessionArgs` / `resumeArgs` (use `{id}`; if both are set the app keeps its own id per agent), and `format` (`"claude-stream"` for Claude Code's stream-json output, otherwise plain text).

## Platform notes

- **Windows:** processes are stopped with `taskkill /T /F`.
- **Linux (Wayland):** windows run through XWayland so they can stay on top and be dragged. Screenshots use `grim`, `spectacle` or `gnome-screenshot` if installed, then the desktop portal (`src/portal-shot.py`, needs python3 with gi, works on GNOME), otherwise Electron's screen-share portal (a few seconds, and it may ask permission once). Global shortcuts do not work while a native Wayland window has focus. If the hotkey cannot be registered, use the Snip button, or bind a desktop shortcut to `/path/to/node_modules/electron/dist/electron /path/to/screen-agent --snip`, which asks the running app to start a snip.
- Apps started at login can have a shorter `PATH` than your terminal. If an agent is "not found" only then, put its folder on the PATH for your desktop session.

## Safety notes

- **The working folder is not a sandbox.** CLI agents with prompts off can create, change and delete files and run commands anywhere your account can. Only use them for tasks you trust.
- Screenshots may contain sensitive information. They are deleted as described above, but the agent has seen them.
- The renderer windows use `contextIsolation`, `sandbox`, no Node integration, a strict Content-Security-Policy, and a single preload exposing a small `api` object. All model and CLI output is rendered with `textContent`.
- Single-instance lock; global shortcuts are unregistered on quit; running agents are killed on quit.

## Layout

`main.js` wires things together; `src/` has one module per concern (`cli`, `agents`, `capture`, `snip`, `windows`, `toggle`, `chat`, `settings`, `autostart`, `log`, `platform`, `reminders`, plus the pure `geometry`, `audio`, `transcript`, `reminder-lib` and `browse-lib` helpers). Tests are in `test/`.
