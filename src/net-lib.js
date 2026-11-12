'use strict';
// Pure helpers for the network failover: parse `nmcli -t` output, rank other networks, judge the connection. No Electron.

// One line of `nmcli -t` output: fields are separated by ':' and a literal ':' or '\' inside a field is escaped.
function parseTerse(line) {
  const out = [];
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\' && i + 1 < line.length) { cur += line[++i]; } else if (c === ':') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}

const rows = (text) => String(text || '').split('\n').filter((l) => l.trim()).map(parseTerse);

// `nmcli -t -f IN-USE,SSID,SIGNAL device wifi list` -> [{ ssid, signal, inUse }] (hidden networks have no name and are skipped)
function parseWifiList(text) {
  return rows(text).map(([use, ssid, signal]) => ({ inUse: use === '*', ssid, signal: Number(signal) || 0 })).filter((w) => w.ssid);
}

// `nmcli -t -f NAME,TYPE,DEVICE connection show` -> [{ name, type: 'wifi'|'ethernet', device }]
function parseConnections(text) {
  const kinds = { '802-11-wireless': 'wifi', '802-3-ethernet': 'ethernet' };
  return rows(text).filter(([, type]) => kinds[type]).map(([name, type, device]) => ({ name, type: kinds[type], device: device || '' }));
}

// `nmcli -t -f DEVICE,TYPE,STATE device` -> [{ device, type, state }]
function parseDevices(text) {
  return rows(text).map(([device, type, state]) => ({ device, type, state }));
}

// Other saved networks that can be used right now, best first. A saved Wi-Fi network counts only if it is in range
// (signal >= minSignal); a saved wired connection counts only if its port is ready (a cable is plugged in).
// `ssids` maps a saved Wi-Fi connection name to its network name. Never returns the connection already in use.
function pickCandidates({ saved, ssids, wifi, devices, activeNames, minSignal = 25 }) {
  const best = {};
  for (const w of wifi) best[w.ssid] = Math.max(best[w.ssid] || 0, w.signal);
  const wiredReady = devices.some((d) => d.type === 'ethernet' && d.state === 'disconnected');
  const out = [];
  for (const c of saved) {
    if (activeNames.includes(c.name)) continue;
    if (c.type === 'ethernet') { if (wiredReady) out.push({ name: c.name, type: 'ethernet', score: 1000 }); continue; }
    const signal = best[ssids[c.name] || c.name] || 0;
    if (signal >= minSignal) out.push({ name: c.name, type: 'wifi', score: signal });
  }
  return out.sort((a, b) => b.score - a.score);
}

// samples: newest last, each { ok, ms }. Looks at the last `need` samples.
// 'gone' = all failed, 'slow' = all answered but every one took >= slowMs, otherwise 'ok'.
function judge(samples, need, slowMs) {
  if (samples.length < need) return 'ok';
  const last = samples.slice(-need);
  if (last.every((s) => !s.ok)) return 'gone';
  if (last.every((s) => s.ok && s.ms >= slowMs)) return 'slow';
  return 'ok';
}

function median(nums) {
  if (!nums.length) return Infinity;
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

module.exports = { parseTerse, parseWifiList, parseConnections, parseDevices, pickCandidates, judge, median };
