'use strict';
const http = require('http');
const os = require('os');

let server = null;
const DEFAULT_PORT = 3333;

function getLocalIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

function getHtml(ip, port) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<title>Wall-e Junior</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; background: #121316; color: #e4e4e7; display: flex; flex-direction: column; height: 100dvh; }
  header { padding: 14px 18px; background: #1a1b1e; border-bottom: 1px solid #27272a; display: flex; align-items: center; justify-content: space-between; }
  .title { font-weight: 600; font-size: 16px; display: flex; align-items: center; gap: 8px; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #22c55e; box-shadow: 0 0 8px #22c55e; }
  .sub { font-size: 12px; color: #a1a1aa; }
  #chat { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
  .msg { max-width: 85%; padding: 10px 14px; border-radius: 14px; font-size: 14.5px; line-height: 1.45; word-wrap: break-word; white-space: pre-wrap; }
  .user { align-self: flex-end; background: #6366f1; color: #fff; border-bottom-right-radius: 3px; }
  .bot { align-self: flex-start; background: #27272a; color: #f4f4f5; border-bottom-left-radius: 3px; }
  .status { align-self: center; font-size: 12px; color: #71717a; }
  form { display: flex; padding: 12px; background: #1a1b1e; border-top: 1px solid #27272a; gap: 8px; }
  input { flex: 1; padding: 12px 14px; border-radius: 20px; border: 1px solid #3f3f46; background: #27272a; color: #fff; font-size: 15px; outline: none; }
  input:focus { border-color: #6366f1; }
  button { padding: 0 18px; border-radius: 20px; border: none; background: #6366f1; color: #fff; font-weight: 600; font-size: 14px; cursor: pointer; }
  button:disabled { opacity: 0.5; }
</style>
</head>
<body>
  <header>
    <div class="title"><span class="dot"></span> Wall-e Junior</div>
    <div class="sub">${ip}:${port}</div>
  </header>
  <div id="chat">
    <div class="msg bot">Hey buddy! I am connected and ready. What is on your mind? &#128522;</div>
  </div>
  <form id="f">
    <input id="q" placeholder="Message Wall-e..." autocomplete="off" />
    <button id="b" type="submit">Send</button>
  </form>
  <script>
    const chat = document.getElementById('chat');
    const form = document.getElementById('f');
    const input = document.getElementById('q');
    const btn = document.getElementById('b');

    function append(text, type) {
      const d = document.createElement('div');
      d.className = 'msg ' + type;
      d.textContent = text;
      chat.appendChild(d);
      chat.scrollTop = chat.scrollHeight;
      return d;
    }

    form.onsubmit = async (e) => {
      e.preventDefault();
      const txt = input.value.trim();
      if (!txt) return;
      input.value = '';
      append(txt, 'user');
      btn.disabled = true;
      const s = append('Thinking...', 'status');
      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: txt })
        });
        const data = await res.json();
        s.remove();
        if (data.reply) append(data.reply, 'bot');
        else append('Sorry, no response received.', 'bot');
      } catch (err) {
        s.remove();
        append('Could not connect: ' + err.message, 'bot');
      } finally {
        btn.disabled = false;
        input.focus();
      }
    };
  </script>
</body>
</html>`;
}

function start(cli, port = DEFAULT_PORT) {
  if (server) return server;
  const ip = getLocalIp();

  server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    if (req.method === 'GET' && (req.url === '/' || req.url === '/chat')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(getHtml(ip, port));
    }

    if (req.method === 'GET' && req.url === '/api/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ name: 'wall-e junior', ip, port }));
    }

    if (req.method === 'POST' && req.url === '/api/chat') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', async () => {
        try {
          const payload = JSON.parse(body || '{}');
          const text = (payload.text || '').trim();
          if (!text) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ error: 'Empty text' }));
          }

          let reply = '';
          if (cli && cli.runCli) {
            const P = require('./platform');
            const agentId = P.commandExists('claude') ? 'claude' : 'agy';
            const result = await cli.runCli(agentId, text, [], 'chat');
            reply = (result && result.text) ? result.text : 'Done!';
          } else {
            reply = 'Echo from Wall-e Junior: ' + text;
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, reply }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  });

  server.listen(port, '0.0.0.0');
  return server;
}

function stop() {
  if (server) {
    server.close();
    server = null;
  }
}

module.exports = { start, stop, getLocalIp, DEFAULT_PORT };
