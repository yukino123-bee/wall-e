'use strict';
// Checks pasting a copied image into the chat input (renderer/chat.js pastedPng and its paste handler) in a real
// Electron window. It REPLACES the clipboard (wl-copy, Wayland) and clears it at the end. Run from the project folder:
// node_modules/electron/dist/electron --ozone-platform=x11 test/paste-sim
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walle-paste-'));
const src = fs.readFileSync(path.join(__dirname, '../../renderer/chat.js'), 'utf8');
const code = src.slice(src.indexOf('async function pastedPng'), src.indexOf('// Stop the window from opening a file'));
fs.writeFileSync(path.join(dir, 'snippet.js'), code);
fs.writeFileSync(path.join(dir, 'page.html'), '<textarea id=t></textarea><script>'
  + "const els = { input: document.getElementById('t') }; let attachments = []; function renderAttachments() {}"
  + '</script><script src="snippet.js"></script>');
const wide = path.join(dir, 'wide.png');
execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=2400x300', '-frames:v', '1', wide]);

// wl-copy stays behind to serve the clipboard, so its output must not be piped (execFileSync would wait for it)
const copy = (args, input) => { execFileSync('wl-copy', args, { input, stdio: ['pipe', 'ignore', 'ignore'] }); execFileSync('sleep', ['1']); };
const CASES = [
  { name: 'wide png', set: () => copy(['--type', 'image/png'], fs.readFileSync(wide)), want: '1568x196', text: '' },
  { name: 'plain text', set: () => copy([], 'hello'), want: 'none', text: 'hello' },
];

app.on('window-all-closed', () => { /* keep going between cases */ });
app.whenReady().then(async () => {
  let failed = 0;
  for (const c of CASES) {
    c.set(); // before the window opens: XWayland passes the Wayland clipboard on when an X window gets focus
    const w = new BrowserWindow({ width: 300, height: 200 });
    await w.loadFile(path.join(dir, 'page.html'));
    w.focus();
    await w.webContents.executeJavaScript("document.getElementById('t').focus()");
    w.webContents.paste();
    await new Promise((r) => setTimeout(r, 1500));
    const got = await w.webContents.executeJavaScript(`Promise.all([document.getElementById('t').value,
      attachments.length ? new Promise((r) => { const i = new Image(); i.onload = () => r(i.width + 'x' + i.height);
        i.src = attachments[0]; }) : 'none'])`);
    const ok = got[1] === c.want && got[0] === c.text;
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.name}: image ${got[1]}, text ${JSON.stringify(got[0])}`);
    w.destroy();
  }
  execFileSync('wl-copy', ['--clear']);
  fs.rmSync(dir, { recursive: true, force: true });
  app.exit(failed ? 1 : 0);
});
