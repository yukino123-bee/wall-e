'use strict';
// Chat IPC: sending messages to the selected agent, stopping, resetting.
const { ipcMain, clipboard, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const cli = require('./cli');
const log = require('./log');
const { showChat } = require('./windows');
const settings = require('./settings');
const startup = require('./startup');
const memory = require('./memory');
const memoryLib = require('./memory-lib');
const clipLib = require('./clipboard-lib');
const reminders = require('./reminders');
const dates = require('./dates');
const dateLib = require('./date-lib');
const undoLib = require('./undo-lib');
const skillLib = require('./skills-lib');
const quota = require('./quota');
const workedLib = require('./worked-lib');
const chatsLib = require('./chats-lib');
const healthHistory = require('./health-history');
const healthHistoryLib = require('./health-history-lib');
const reminderLib = require('./reminder-lib');
const watchFile = require('./watch-file');
const watchLib = require('./watch-file-lib');
const jobs = require('./jobs');
const jobsLib = require('./jobs-lib');
const site = require('./site');
const downloads = require('./downloads');
const downloadsLib = require('./downloads-lib');
const battery = require('./battery');
const batteryLib = require('./battery-lib');
const shutdown = require('./shutdown');
const shutdownLib = require('./shutdown-lib');
const limit = require('./limit');
const limitLib = require('./limit-lib');
const look = require('./look');
const record = require('./record');
const recordLib = require('./record-lib');
const study = require('./study');
const studyLib = require('./study-lib');
const siteLib = require('./site-lib');
const appUpdate = require('./app-update');
const appUpdateLib = require('./app-update-lib');
const browseLib = require('./browse-lib');
const appLib = require('./app-lib');
const apps = require('./apps');
const recap = require('./recap');
const projects = require('./projects');
const projectsLib = require('./projects-lib');
const recapLib = require('./recap-lib');
const cards = require('./cards');
const cardLib = require('./cards-lib');
const control = require('./control');
const operate = require('./operate');
const operateLib = require('./operate-lib');
const pointLib = require('./point-lib');
const watchScreen = require('./watch-screen');
const watchScreenLib = require('./watch-screen-lib');
const screenAlert = require('./screen-alert');
const screenAlertLib = require('./screen-alert-lib');
const controlLib = require('./control-lib');
const screens = require('./screens');
const screenLib = require('./screen-lib');
const speech = require('./speech');
const voiceLib = require('./voice-lib');
const listen = require('./listen');
const listenLib = require('./listen-lib');
const { state, emit, fromWindow } = require('./state');

let busy = false;
let selectedAgent = 'claude';

function setToggleWorking(on) {
  const w = state.toggleWin;
  if (w && !w.isDestroyed()) w.webContents.send('toggle:working', on);
}

function newChat() {
  busy = false;
  setToggleWorking(false);
  cli.resetChat();
  control.stop();
  operate.stop();
  look.stopAct();
  watchScreen.stop(true); // New also forgets what it saw
  screenAlert.stop();
  record.stop(); // the file is kept
  limit.stop(); // the conversation to continue is gone
  reminders.stopAlarm();
  shutdown.cancel();
  recap.clear();
  listen.cancelTurn();
  cli.purgeSnips(true); // the conversation is gone, so are the screenshots
  if (state.chatWin && !state.chatWin.isDestroyed()) state.chatWin.webContents.send('chat:reset');
}

function sayNow(line) {
  speech.stop(); // one voice at a time
  speech.speak(line);
}

// Carries out a voice command and returns the line for the chat.
function voiceReply(cmd) {
  if (cmd.type === 'hush') return speech.stop() ? 'Okay, quiet.' : 'I was not saying anything.';
  if (cmd.type === 'say') { sayNow(voiceLib.cut(cmd.text)); return 'Saying it now. "stop talking" cuts me off.'; }
  if (cmd.type === 'say-clipboard') {
    const clip = clipboard.readText().trim();
    if (!clip) return 'Nothing is copied right now. Copy some text and ask again.';
    sayNow(voiceLib.cut(clip));
    return clip.length > voiceLib.MAX_SAY ? `Reading the first ${voiceLib.MAX_SAY} characters of what you copied.` : 'Reading what you copied.';
  }
  if (cmd.type === 'mute') {
    settings.update({ startupSpeak: !cmd.on });
    if (cmd.on) speech.stop();
    log.info('voice: startup speech', cmd.on ? 'muted' : 'on');
    return cmd.on ? 'Muted. I will not speak at startup. "say: ..." still works when you ask.'
      : 'My voice is back on for the startup check.';
  }
  if (cmd.type === 'test') { sayNow(voiceLib.SAMPLE); return voiceLib.describe(speech.current(), settings.get('startupSpeak')); }
  if (cmd.type === 'status') return voiceLib.describe(speech.current(), settings.get('startupSpeak'));
  const v = voiceLib.apply(speech.current(), cmd);
  settings.update({ speechLengthScale: v.lengthScale, speechSentenceSilence: v.silence });
  log.info('voice: set length scale', v.lengthScale, 'silence', v.silence);
  sayNow(voiceLib.SAMPLE);
  return 'Done. ' + voiceLib.describe(v, settings.get('startupSpeak'));
}

// Skills Mark can pick in the chat: every folder with a SKILL.md in ~/.claude/skills or in this app's skills folder.
function skillNames() {
  const dirs = [path.join(os.homedir(), '.claude', 'skills'), path.join(__dirname, '..', 'skills')];
  const names = new Set();
  for (const dir of dirs) {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (fs.existsSync(path.join(dir, name, 'SKILL.md'))) names.add(name);
      }
    } catch { /* folder missing: no skills from it */ }
  }
  return [...names].sort();
}

function register() {
  ipcMain.handle('app:info', (e) => {
    if (!fromWindow(e, state.chatWin)) return null;
    return {
      workdir: cli.WORKDIR, agents: cli.agentList(), selected: selectedAgent,
      hotkey: state.hotkeyOk ? settings.get('hotkey') : '', modeAgents: settings.get('modeAgents'),
      skillGroups: skillLib.groupSkills(skillLib.withListed(skillNames())),
    };
  });

  ipcMain.handle('quota:get', (e) => (fromWindow(e, state.chatWin) ? quota.summary() : null));

  ipcMain.handle('agent:select', async (e, id) => {
    if (!fromWindow(e, state.chatWin)) return { ok: false, id: selectedAgent };
    if (!cli.agentList().some((a) => a.id === id)) return { ok: false, id: selectedAgent };
    if (!(await cli.confirmCli(id))) return { ok: false, id: selectedAgent };
    selectedAgent = id;
    return { ok: true, id };
  });

  ipcMain.on('chat:close', (e) => { if (fromWindow(e, state.chatWin)) state.chatWin.hide(); });
  ipcMain.on('chat:new', (e) => { if (fromWindow(e, state.chatWin)) newChat(); });
  ipcMain.on('chat:stop', (e) => {
    if (!fromWindow(e, state.chatWin)) return;
    cli.killCli(true);
    reminders.stopAlarm();
    speech.stop();
    listen.cancelTurn();
    const text = operate.stop();
    if (text) emit({ type: 'text', text });
    if (look.stopAct()) emit({ type: 'text', text: 'Stopped the agent\'s mouse and keyboard.' });
    if (screenAlert.stop()) emit({ type: 'text', text: 'Stopped the screen alert.' });
    record.stop();
    if (shutdown.cancel()) emit({ type: 'text', text: 'Called off the shutdown.' });
  });
  ipcMain.on('chat:show', (e) => { if (fromWindow(e, state.chatWin)) showChat(); });

  ipcMain.handle('chat:send', async (e, payload) => {
    if (!fromWindow(e, state.chatWin) || busy || !payload) return;
    const text = String(payload.text || '').trim();
    const images = (Array.isArray(payload.images) ? payload.images : [])
      .filter((s) => typeof s === 'string' && s.startsWith('data:image/png;base64,'));
    if (!text && !images.length) return;
    const mode = cli.MODES.includes(payload.mode) ? payload.mode : 'chat';
    listen.beginTurn(payload.voice === true); // said aloud ("Hey Wall-e, ..."): the answer is spoken too

    // "operate: <task>" works on the screen by itself after one "yes". While it runs, only "stop" and answers to its
    // questions count; everything else is held off, so nothing typed into the chat (by Mark or by the loop) can steer it.
    const st = operate.status();
    const opCmd = text && !images.length ? operateLib.parseCommand(text, st) : (st.running ? { type: 'busy' } : null);
    if (opCmd) {
      emit({ type: 'text', text: operate.handle(opCmd) });
      emit({ type: 'done' });
      return;
    }

    // After the agent stopped on its usage limit: "continue when it resets" sends the task on by itself at the reset.
    const limCmd = text && !images.length ? limitLib.parseCommand(text, limit.isWaiting()) : null;
    if (limCmd) {
      emit({ type: 'text', text: limit.handle(limCmd) });
      emit({ type: 'done' });
      return;
    }

    // "run in the background: npm test" runs Mark's command and says in the chat whether it passed or failed.
    // "background jobs" lists them, "stop job 2" stops one. Only Mark's own message starts a job, never the agent.
    const jobCmd = text && !images.length ? jobsLib.parseCommand(text) : null;
    if (jobCmd) {
      emit({ type: 'text', text: jobs.handle(jobCmd) });
      emit({ type: 'done' });
      return;
    }

    // "record my screen (for 30 seconds)" saves a video in ~/Videos/Wall-e; "stop recording" ends it.
    const recCmd = text && !images.length ? recordLib.parseCommand(text) : null;
    if (recCmd) {
      emit({ type: 'text', text: record.handle(recCmd) });
      emit({ type: 'done' });
      return;
    }

    // "video research" shows the newest daily video-editing notes; "research video editing now" gathers them at once.
    const studyCmd = text && !images.length ? studyLib.parseCommand(text) : null;
    if (studyCmd) {
      emit({ type: 'text', text: study.handle(studyCmd) });
      emit({ type: 'done' });
      return;
    }

    // "is there a Concat update?" checks GitHub; "update concat" downloads the newest release, checks its hash, swaps it in.
    const updCmd = text && !images.length ? appUpdateLib.parseCommand(text, appUpdate.list()) : null;
    if (updCmd) {
      emit({ type: 'text', text: appUpdate.handle(updCmd) });
      emit({ type: 'done' });
      return;
    }

    // "show me where the Save button is" draws a ring on the screen around it. It only points; nothing is clicked.
    const ptCmd = text && !images.length ? pointLib.parseCommand(text) : null;
    if (ptCmd) {
      if (ptCmd.type === 'bad') emit({ type: 'text', text: ptCmd.reason });
      else {
        emit({ type: 'text', text: `Looking for ${ptCmd.what}...` });
        emit({ type: 'text', text: await operate.locate(ptCmd.what) });
      }
      emit({ type: 'done' });
      return;
    }

    // "tell me when Build failed shows on my screen" keeps a live view and says so when it appears. It goes before
    // "watch my screen", which would otherwise take "stop" and "watch my screen and tell me when ...".
    const saCmd = text && !images.length ? screenAlertLib.parseCommand(text, screenAlert.status()) : null;
    if (saCmd) {
      emit({ type: 'text', text: screenAlert.handle(saCmd) });
      if (saCmd.type === 'stop' && watchScreen.stop()) emit({ type: 'text', text: 'Stopped watching your screen.' });
      emit({ type: 'done' });
      return;
    }

    // "watch my screen" notes which window is in front every few seconds (memory only); "what am I doing?" answers
    // from it and "stop watching" (or "stop" while it watches) ends it. Answered without an agent.
    const wsCmd = text && !images.length ? watchScreenLib.parseCommand(text, watchScreen.status()) : null;
    if (wsCmd) {
      // Seeing is a real look at the screen (one picture to the model); the window timeline is added when it is watching.
      const wantsLook = wsCmd.type === 'ask' || wsCmd.type === 'look' || wsCmd.look === true;
      if (wsCmd.type === 'stop' || wsCmd.type === 'start') emit({ type: 'text', text: watchScreen.handle(wsCmd) });
      if (wantsLook) {
        const timeline = wsCmd.type === 'ask' && watchScreen.status().watching ? `\n\n${watchScreen.handle({ type: 'ask' })}` : '';
        emit({ type: 'text', text: 'Looking at your screen...' });
        emit({ type: 'text', text: (await operate.describe()) + timeline });
      }
      emit({ type: 'done' });
      return;
    }

    // Voice: "speak slower", "longer pauses", "voice speed 0.9", "mute your voice", "say: ...", "read what I copied
    // out loud", "stop talking". Saved in settings.json and answered by the app, without an agent.
    const voiceCmd = text && !images.length ? voiceLib.parseCommand(text) : null;
    if (voiceCmd) {
      emit({ type: 'text', text: voiceReply(voiceCmd) });
      emit({ type: 'done' });
      return;
    }

    // "start listening" turns the mic on: each "Hey Wall-e, <words>" comes back here as Mark's message. "stop listening".
    const listenCmd = text && !images.length ? listenLib.parseCommand(text) : null;
    if (listenCmd) {
      emit({ type: 'text', text: listen.handle(listenCmd) });
      emit({ type: 'done' });
      return;
    }

    // "remember that my exam is on 2026-11-05" is warned about by the app the day before. It goes first, because
    // "remember that ..." would otherwise be kept as a plain note.
    const dateCmd = text && !images.length ? dateLib.parseCommand(text) : null;
    if (dateCmd) {
      if (dateCmd.type === 'set') {
        dates.add(dateCmd.text, dateCmd.date);
        log.info('dates: warning set');
        emit({ type: 'text', text: dateLib.confirm(dateCmd.date, dateCmd.text) });
      } else {
        emit({ type: 'text', text: dateCmd.reason });
      }
      emit({ type: 'done' });
      return;
    }
    // "how has my laptop been?" lists the last days of battery, temperature and disk, answered by the app.
    if (text && !images.length && healthHistoryLib.parseCommand(text)) {
      emit({ type: 'text', text: healthHistory.listing() });
      emit({ type: 'done' });
      return;
    }
    // "undo that" puts back the files the agent changed in its last task (saved by a hook, src/undo-lib.js).
    if (text && !images.length && undoLib.parseCommand(text)) {
      const reply = undoLib.undoLast(path.join(cli.WORKDIR, 'undo'));
      log.info('undo: ' + reply.split(':')[0]);
      emit({ type: 'text', text: reply });
      emit({ type: 'done' });
      return;
    }
    // "what did you change?" lists the files the agent changed in its last tasks (same folders as undo).
    if (text && !images.length && undoLib.parseChangesCommand(text)) {
      emit({ type: 'text', text: undoLib.listChanges(path.join(cli.WORKDIR, 'undo')) });
      emit({ type: 'done' });
      return;
    }
    // "what have we worked on?" lists the project folders the agent changed files in (src/worked-lib.js).
    if (text && !images.length && workedLib.parseCommand(text)) {
      emit({ type: 'text', text: workedLib.listing(workedLib.load(path.join(cli.WORKDIR, 'projects-worked.json'), path.join(cli.WORKDIR, 'undo'))) });
      emit({ type: 'done' });
      return;
    }
    // "what did we do on CodeCanvas?" lists the requests on that one project; an unknown name goes on as usual.
    const workedHist = text && !images.length ? workedLib.history(workedLib.load(path.join(cli.WORKDIR, 'projects-worked.json'), path.join(cli.WORKDIR, 'undo')), text) : null;
    if (workedHist) {
      emit({ type: 'text', text: workedHist });
      emit({ type: 'done' });
      return;
    }
    // "what did you tell me about git pull?" searches the past chat transcripts, also the ones before New.
    const chatsQuery = text && !images.length ? chatsLib.parseCommand(text) : null;
    if (chatsQuery) {
      const hits = chatsLib.search(chatsLib.transcriptDir(cli.WORKDIR), chatsQuery);
      log.info(`chats: search, ${hits.length} found`);
      emit({ type: 'text', text: chatsLib.reply(chatsQuery, hits) });
      emit({ type: 'done' });
      return;
    }
    // "forget date 2" or "cancel all dates" removes saved dates, by the numbers in the listing.
    const forgetCmd = text && !images.length ? dateLib.parseForgetCommand(text) : null;
    if (forgetCmd) {
      const r = dateLib.forget(dates.list(), forgetCmd, Date.now());
      if (r.remove.length) { dates.remove(r.remove); log.info(`dates: ${r.remove.length} forgotten`); }
      emit({ type: 'text', text: r.reply });
      emit({ type: 'done' });
      return;
    }
    // "what dates are coming up?" lists the saved dates, answered by the app without an agent.
    if (text && !images.length && dateLib.parseListCommand(text)) {
      emit({ type: 'text', text: dateLib.listing(dates.list(), Date.now()) });
      emit({ type: 'done' });
      return;
    }

    // "remember that ..." is kept in a notes file by the app itself, so it answers at once without an agent.
    const memCmd = text && !images.length ? memoryLib.parseCommand(text) : null;
    if (memCmd) {
      try {
        if (memCmd.type === 'add') {
          memory.add(cli.WORKDIR, memCmd.note, Date.now());
          log.info('memory: note saved');
          emit({ type: 'text', text: 'Got it, I will remember that.' });
        } else {
          emit({ type: 'text', text: memoryLib.listing(memory.read(cli.WORKDIR)) });
        }
      } catch (err) {
        log.error('memory: could not save note:', err.message);
        emit({ type: 'error', message: 'I could not save that: ' + err.message });
      }
      emit({ type: 'done' });
      return;
    }

    // "remind me in 20 minutes to ...", "remind me at 3pm to ...", "remind me every day at 8 to ...", "my reminders" and
    // "cancel reminder 2" are handled by the app itself; a reminder shows in the chat when it is due.
    const remCmd = text && !images.length ? reminderLib.parseCommand(text) : null;
    if (remCmd) {
      emit({ type: 'text', text: reminders.handle(remCmd) });
      emit({ type: 'done' });
      return;
    }

    // "shut down the laptop when the battery is below 20%", "... after the update finishes", "... in 30 minutes",
    // "cancel shutdown": the app warns 2 minutes before and powers off. Before the battery watcher.
    const offCmd = text && !images.length ? shutdownLib.parseCommand(text) : null;
    if (offCmd) {
      emit({ type: 'text', text: shutdown.handle(offCmd) });
      emit({ type: 'done' });
      return;
    }

    // "tell me when the battery is at 80%", "turn off battery alerts": the battery watcher. Before the site and file
    // watchers, which look for "tell me when ..." too.
    const battCmd = text && !images.length ? batteryLib.parseCommand(text) : null;
    if (battCmd) {
      emit({ type: 'text', text: battery.handle(battCmd) });
      emit({ type: 'done' });
      return;
    }

    // "turn off download alerts", "what is downloading?": the Downloads folder watcher. Before the site and file
    // watchers so "watch my downloads" is not taken as a site or a file.
    const dlCmd = text && !images.length ? downloadsLib.parseCommand(text) : null;
    if (dlCmd) {
      emit({ type: 'text', text: downloads.handle(dlCmd) });
      emit({ type: 'done' });
      return;
    }

    // "tell me when localhost:3000 is up" or "tell me if example.com goes down" checks the address and says so in the
    // chat. It goes before the file watcher, which would take "tell me when example.com is ready" as a file name.
    const siteCmd = text && !images.length ? siteLib.parseCommand(text) : null;
    if (siteCmd) {
      emit({ type: 'text', text: site.handle(siteCmd) });
      emit({ type: 'done' });
      return;
    }

    // "tell me when <file> finishes" watches the file's size and time, and says in the chat once it stops changing.
    const watchCmd = text && !images.length ? watchLib.parseCommand(text) : null;
    if (watchCmd) {
      const p = watchFile.add(watchCmd.path);
      emit({ type: 'text', text: watchLib.confirm(p) });
      emit({ type: 'done' });
      return;
    }

    // "what windows are open?" reads the window titles only (read-only, no agent, nothing clicked or typed).
    const screenCmd = text && !images.length ? screenLib.parseCommand(text) : null;
    if (screenCmd) {
      const result = await screens.openWindows();
      emit({ type: 'text', text: result.ok ? screenLib.listing(result.windows) : result.reason });
      emit({ type: 'done' });
      return;
    }

    // "read my screen" reads the text of the window in front (read-only, no agent, nothing clicked or typed).
    const readCmd = text && !images.length ? screenLib.parseReadCommand(text) : null;
    if (readCmd) {
      const result = await screens.frontText();
      emit({ type: 'text', text: result.ok ? result.text : result.reason });
      emit({ type: 'done' });
      return;
    }

    // "where did I leave off?" is answered from the saved record of the last request, without an agent.
    if (text && !images.length && recapLib.parseCommand(text)) {
      emit({ type: 'text', text: recapLib.listing(recap.get(), Date.now()) });
      emit({ type: 'done' });
      return;
    }

    // "what are my projects?" lists Mark's git projects, newest work first; "project <name>" shows one. Read-only git,
    // answered without an agent.
    const projCmd = text && !images.length ? projectsLib.parseCommand(text, projects.names()) : null;
    if (projCmd) {
      let reply;
      try {
        if (projCmd.type === 'list') reply = await projects.listing();
        else if (projCmd.type === 'detail') reply = await projects.detail(projCmd.name);
        else reply = projectsLib.unknown(projCmd.query, projects.names());
      } catch (err) {
        log.error('projects:', err.message);
        reply = 'I could not read your projects: ' + err.message;
      }
      emit({ type: 'text', text: reply });
      emit({ type: 'done' });
      return;
    }

    // Flashcards for study: "add card: question => answer", "quiz me", then "show answer" and "right" or "wrong".
    // Answered here, without an agent.
    // "make a card from that" goes to the agent below, which writes the card from the last question.
    const cardCmd = text && !images.length ? cardLib.parseCommand(text, cards.inQuiz()) : null;
    const cardsFromLast = cardCmd && cardCmd.type === 'fromLast';
    if (cardCmd && !cardsFromLast) {
      const now = Date.now();
      if (cardCmd.type === 'bad') emit({ type: 'text', text: cardCmd.reason });
      if (cardCmd.type === 'add') {
        cards.add(cardCmd.front, cardCmd.back);
        emit({ type: 'text', text: 'Card saved. Say "quiz me" when you want to be asked.' });
      }
      if (cardCmd.type === 'list') emit({ type: 'text', text: cardLib.listing(cards.all(), now) });
      if (cardCmd.type === 'stop') {
        cards.endQuiz();
        emit({ type: 'text', text: 'Quiz stopped.' });
      }
      if (cardCmd.type === 'quiz') {
        const card = cards.nextCard(now);
        emit({ type: 'text', text: card ? cardLib.question(card) : cardLib.nothingDue(cards.all(), now) });
      }
      if (cardCmd.type === 'reveal') {
        const card = cards.reveal();
        emit({ type: 'text', text: card ? cardLib.answer(card) : 'No question is open. Say "quiz me" to start.' });
      }
      if (cardCmd.type === 'grade') {
        cards.grade(cardCmd.ok, now);
        const next = cards.nextCard(now);
        const praise = cardCmd.ok ? 'Well done.' : 'Okay, it will come back soon.';
        emit({ type: 'text', text: `${praise}\n${next ? cardLib.question(next) : cardLib.nothingDue(cards.all(), now)}` });
      }
      emit({ type: 'done' });
      return;
    }

    // "click at 400, 300", "type: hello", "press enter" are shown as a plan first and run only after "yes". "stop control"
    // ends them. Only Mark's own chat messages count, never the agent or text on the screen. Answered without an agent.
    const ctrlCmd = text && !images.length ? controlLib.parseCommand(text, control.hasPending()) : null;
    if (ctrlCmd) {
      emit({ type: 'text', text: await control.handle(ctrlCmd) });
      emit({ type: 'done' });
      return;
    }

    // "search the web for ..." and "open github.com" open the default browser (web addresses only, no agent).
    const browseCmd = text && !images.length ? browseLib.parseCommand(text) : null;
    if (browseCmd) {
      const url = browseCmd.type === 'search' ? browseLib.searchUrl(browseCmd.query) : browseCmd.url;
      try {
        await shell.openExternal(url);
        log.info('browse:', browseCmd.type, 'opened');
        emit({ type: 'text', text: browseLib.confirm(browseCmd.type === 'search' ? browseCmd : { type: 'open', url }) });
      } catch (err) {
        log.error('browse: could not open the browser:', err.message);
        emit({ type: 'error', message: 'I could not open the browser: ' + err.message });
      }
      emit({ type: 'done' });
      return;
    }

    // "open the calculator" starts an installed app found by its menu name. Anything else, or an unknown name, goes to the agent.
    const appCmd = text && !images.length ? appLib.parseCommand(text) : null;
    const app = appCmd ? appLib.findApp(apps.list(), appCmd.name) : null;
    if (app) {
      try {
        await apps.launch(app);
        log.info('app: opened', app.name);
        emit({ type: 'text', text: appLib.confirm(app) });
      } catch (err) {
        log.error('app: could not open', app.name + ':', err.message);
        emit({ type: 'error', message: 'I could not open ' + app.name + ': ' + err.message });
      }
      emit({ type: 'done' });
      return;
    }

    // "what went wrong in my recording?" sends frames of the newest recording (or a named video) to the agent.
    const revCmd = text && !images.length ? recordLib.parseReview(text) : null;
    let message = text;
    if (revCmd) {
      busy = true; // ffmpeg takes a few seconds; hold other sends off meanwhile
      const r = await record.review(revCmd, cli.SNIP_DIR, cli.SNIP_NOTICE).finally(() => { busy = false; });
      if (r.error) {
        emit({ type: 'text', text: r.error });
        emit({ type: 'done' });
        return;
      }
      emit({ type: 'text', text: 'Looking at the video...' });
      message = r.message;
    }

    // "fix what I copied" and "summarize this" send the clipboard text to the agent with the request.
    const clipCmd = text && !images.length ? clipLib.parseCommand(text) : null;
    if (clipCmd) {
      const clip = clipboard.readText();
      if (!clip.trim()) {
        emit({ type: 'text', text: 'Nothing is copied right now. Copy some text and ask again.' });
        emit({ type: 'done' });
        return;
      }
      message = clipLib.buildPrompt(clipCmd.kind, clip);
    }
    if (cardsFromLast) message = cardLib.FROM_LAST_PROMPT;
    const langNote = payload.voice === true ? listenLib.languageNote(String(payload.lang || '')) : '';
    if (langNote && message) message = langNote + ' ' + message; // said aloud in Tagalog: answered in Tagalog
    // Skills switched on in the Skills panel: this message is about them (names checked against the list).
    const known = skillLib.withListed(skillNames());
    const skills = (Array.isArray(payload.skills) ? payload.skills : []).filter((s) => known.includes(s));
    if (skills.length && message) {
      message = `Focus on these skills for this: ${skills.join(', ')}. Use them where they help. ` + message;
    }

    busy = true;
    look.begin();
    setToggleWorking(true);
    recap.begin(text || 'a snip');
    const gen = cli.currentGen();
    try {
      const ctx = message ? startup.takeContext() : ''; // the first message after launch may be Mark's plan for the day
      const res = await cli.runCli(selectedAgent, ctx ? ctx + '\n\nMy message:\n' + message : message, images, mode);
      const limitNote = !res.ok && !res.aborted && gen === cli.currentGen()
        ? limit.noticed(res.text, selectedAgent, mode, () => selectedAgent) : null;
      if (limitNote) emit({ type: 'text', text: limitNote });
      if (cardsFromLast && res.ok && gen === cli.currentGen()) {
        const made = cardLib.cardsFromReply(res.text);
        made.forEach((c) => cards.add(c.front, c.back));
        emit({ type: 'text', text: made.length
          ? `Saved ${made.length === 1 ? 'a card' : made.length + ' cards'}. Say "quiz me" when you want to be asked.`
          : 'I found no question to make a card from. Snip a question first, or say "add card: question => answer".' });
      }
    } catch (err) {
      log.error('send failed:', err.message);
      if (gen === cli.currentGen()) emit({ type: 'error', message: err.message || String(err) });
    } finally {
      if (gen === cli.currentGen()) { busy = false; look.end(); recap.finish(); emit({ type: 'done' }); }
      if (!busy) setToggleWorking(false);
    }
  });
}

const isBusy = () => busy;

module.exports = { register, newChat, isBusy };
