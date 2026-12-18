'use strict';
// Localhost HTTP + file-inbox receiver so LOQ can automatically forward errors
// (to fix) and work-completion notifications (where & when finished) to Wall-e.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const DEFAULT_PORT = 47821;
const MAX_BODY_BYTES = 256 * 1024;
const DEDUPE_WINDOW_MS = 60 * 1000;
const INBOX_POLL_MS = 5000;
const DEFAULT_INBOX_DIR = path.join(os.homedir(), '.loq', 'walle_error_inbox');

function trimText(value, maxLen) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen).trimEnd()}... [truncated]`;
}

function normalizeReport(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const error = trimText(raw.error || raw.message || '', 3000);
  if (!error) return null;
  return {
    eventType: 'error',
    source: trimText(raw.source || 'loq', 40) || 'loq',
    kind: trimText(raw.kind || 'unknown_error', 80) || 'unknown_error',
    timestamp: trimText(raw.timestamp || new Date().toISOString(), 64),
    taskId: trimText(raw.task_id || raw.taskId || '', 120),
    workspace: trimText(raw.workspace || '', 40),
    agentId: trimText(raw.agent_id || raw.agentId || '', 60),
    projectDirectory: trimText(raw.project_directory || raw.projectDirectory || '', 400),
    loqRepo: trimText(raw.loq_repo || raw.loqRepo || '', 400),
    prompt: trimText(raw.prompt || '', 1200),
    error,
    exitCode: typeof raw.exit_code === 'number'
      ? raw.exit_code
      : (typeof raw.exitCode === 'number' ? raw.exitCode : null),
    logFile: trimText(raw.log_file || raw.logFile || '', 400),
    logTail: trimText(raw.log_tail || raw.logTail || '', 3500),
    status: trimText(raw.status || 'failed', 40),
  };
}

function normalizeCompletion(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const summary = trimText(raw.summary || raw.message || '', 1500);
  const rawOutputs = Array.isArray(raw.output_files)
    ? raw.output_files
    : (Array.isArray(raw.outputFiles) ? raw.outputFiles : []);
  const outputFiles = [];
  const seenFiles = new Set();
  for (const item of rawOutputs) {
    const clean = trimText(item, 500);
    if (clean && !seenFiles.has(clean.toLowerCase())) {
      seenFiles.add(clean.toLowerCase());
      outputFiles.push(clean);
    }
    if (outputFiles.length >= 10) break;
  }
  const projectDirectory = trimText(raw.project_directory || raw.projectDirectory || '', 400);
  if (!summary && !outputFiles.length && !projectDirectory) return null;
  const durationRaw = raw.duration_sec !== undefined ? raw.duration_sec : raw.durationSec;
  const durationSec = typeof durationRaw === 'number' && Number.isFinite(durationRaw) && durationRaw >= 0
    ? Math.round(durationRaw * 10) / 10
    : null;
  return {
    eventType: 'completed',
    source: trimText(raw.source || 'loq', 40) || 'loq',
    taskId: trimText(raw.task_id || raw.taskId || '', 120),
    workspace: trimText(raw.workspace || 'work', 40) || 'work',
    agentId: trimText(raw.agent_id || raw.agentId || '', 60),
    projectDirectory,
    outputFiles,
    prompt: trimText(raw.prompt || '', 600),
    summary,
    finishedAt: trimText(raw.finished_at || raw.finishedAt || raw.timestamp || new Date().toISOString(), 64),
    durationSec,
    logFile: trimText(raw.log_file || raw.logFile || '', 400),
  };
}

function fingerprintReport(report) {
  const key = [
    'error',
    report.kind,
    report.taskId,
    report.workspace,
    report.agentId,
    report.error.slice(0, 300),
  ].join('|');
  return crypto.createHash('sha1').update(key).digest('hex');
}

function fingerprintCompletion(completion) {
  const key = [
    'completed',
    completion.taskId,
    completion.workspace,
    completion.finishedAt,
    completion.outputFiles[0] || completion.projectDirectory,
  ].join('|');
  return crypto.createHash('sha1').update(key).digest('hex');
}

function formatDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  if (mins < 60) return secs ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

function formatLocalTime(isoString) {
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return isoString || 'just now';
  try {
    return dt.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return dt.toISOString();
  }
}

function workspaceLabel(ws) {
  const map = {
    video: 'Video',
    slides: 'PowerPoint',
    docs: 'Document',
    image: 'Image',
    research: 'Research',
  };
  return map[String(ws || '').toLowerCase()] || (ws ? String(ws) : 'Work');
}

function formatCompletionNotice(completion) {
  const wsName = workspaceLabel(completion.workspace);
  const when = formatLocalTime(completion.finishedAt);
  const durationLabel = formatDuration(completion.durationSec);
  const primaryLocation = completion.outputFiles[0] || completion.projectDirectory || 'LOQ Projects folder';
  const openTarget = completion.outputFiles[0] || completion.projectDirectory || '';
  const durationPart = durationLabel ? ` (took ${durationLabel})` : '';
  const headline = `LOQ finished your ${wsName} work at ${when}${durationPart}!`;
  const firstSummaryLine = completion.summary
    ? completion.summary.split(/\r?\n/).find((l) => l.trim()) || ''
    : '';
  const locationLines = completion.outputFiles.length
    ? completion.outputFiles.slice(0, 4)
    : (completion.projectDirectory ? [completion.projectDirectory] : []);
  const notificationBody = `Finished at ${when}${durationPart}\nSaved at: ${primaryLocation}`;
  const brainNote = [
    `LOQ finished a ${wsName} job at ${when}${durationPart}.`,
    `Saved at: ${locationLines.join(', ') || primaryLocation}.`,
    firstSummaryLine ? `Summary: ${trimText(firstSummaryLine, 260)}` : '',
  ].filter(Boolean).join(' ');

  return {
    title: `LOQ Finished (${wsName})`,
    headline,
    when,
    durationLabel,
    primaryLocation,
    openTarget,
    locations: locationLines,
    summaryPreview: trimText(firstSummaryLine, 260),
    notificationBody,
    brainNote,
  };
}

function formatSummary(report) {
  const firstLine = report.error.split(/\r?\n/).find((l) => l.trim()) || report.error;
  const tags = [report.kind.replace(/_/g, ' ')];
  if (report.workspace) tags.push(report.workspace);
  if (report.agentId) tags.push(report.agentId);
  return `LOQ auto-reported an error (${tags.join(' · ')}): ${trimText(firstLine, 220)}`;
}

function formatErrorPrompt(report) {
  const repo = report.loqRepo || 'C:\\Users\\cagat\\Desktop\\Project\\LOQ';
  const lines = [
    'LOQ automatically sent this error report for you to diagnose and fix:',
    `Kind: ${report.kind}`,
  ];
  if (report.taskId) lines.push(`Task ID: ${report.taskId}`);
  if (report.workspace) lines.push(`Workspace: ${report.workspace}`);
  if (report.agentId) lines.push(`Agent: ${report.agentId}`);
  if (report.exitCode !== null) lines.push(`Exit code: ${report.exitCode}`);
  if (report.projectDirectory) lines.push(`Project folder: ${report.projectDirectory}`);
  if (report.logFile) lines.push(`Log file: ${report.logFile}`);
  lines.push(`LOQ repo: ${repo}`);
  lines.push(`Error:\n${report.error}`);
  if (report.prompt) lines.push(`User prompt that triggered it:\n${report.prompt}`);
  if (report.logTail) lines.push(`Recent log tail:\n${report.logTail}`);
  lines.push(
    'Please inspect the root cause in LOQ, fix any bug or configuration issue, run the relevant tests/build, '
    + 'restart LOQ if you changed LOQ code (only if no other LOQ work task is running), and reply briefly with what went wrong and what you fixed.'
  );
  return lines.join('\n\n');
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)
    || origin === 'tauri://localhost'
    || origin === 'http://tauri.localhost';
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-LOQ-Source');
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req, res, onBody) {
  let total = 0;
  const chunks = [];
  let aborted = false;
  req.on('data', (chunk) => {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      aborted = true;
      sendJson(res, 413, { ok: false, error: 'Payload too large' });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (aborted) return;
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      onBody(body);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON payload' });
    }
  });
}

function createLoqBridge(options = {}) {
  const port = typeof options.port === 'number'
    ? options.port
    : Number(process.env.WALLE_ERROR_BRIDGE_PORT || DEFAULT_PORT);
  const inboxDir = options.inboxDir || DEFAULT_INBOX_DIR;
  const dedupeMs = typeof options.dedupeMs === 'number' ? options.dedupeMs : DEDUPE_WINDOW_MS;
  const pollMs = typeof options.pollMs === 'number' ? options.pollMs : INBOX_POLL_MS;
  const isEnabled = options.isEnabled || (() => true);
  const isNotifyEnabled = options.isNotifyEnabled || (() => true);
  const onReport = options.onReport || (() => {});
  const onComplete = options.onComplete || (() => {});
  const logger = options.logger || { info: () => {}, warn: () => {}, error: () => {} };

  const seen = new Map();
  let server = null;
  let pollTimer = null;
  let listeningPort = null;

  function pruneSeen(now) {
    for (const [fp, ts] of seen) {
      if (now - ts > dedupeMs) seen.delete(fp);
    }
  }

  function ingest(raw) {
    if (!isEnabled()) return { accepted: false, reason: 'disabled' };
    const report = normalizeReport(raw);
    if (!report) return { accepted: false, reason: 'invalid_report' };

    const now = Date.now();
    pruneSeen(now);
    const fp = fingerprintReport(report);
    const prev = seen.get(fp);
    if (prev && (now - prev) < dedupeMs) {
      return { accepted: true, deduplicated: true, fingerprint: fp };
    }
    seen.set(fp, now);

    const summary = formatSummary(report);
    const prompt = formatErrorPrompt(report);
    try {
      onReport({ report, summary, prompt, fingerprint: fp });
    } catch (err) {
      logger.error('loqBridge onReport failed:', err.message || String(err));
      return { accepted: false, reason: 'dispatch_failed' };
    }
    return { accepted: true, deduplicated: false, fingerprint: fp };
  }

  function ingestCompletion(raw) {
    if (!isNotifyEnabled()) return { accepted: false, reason: 'disabled' };
    const completion = normalizeCompletion(raw);
    if (!completion) return { accepted: false, reason: 'invalid_completion' };

    const now = Date.now();
    pruneSeen(now);
    const fp = fingerprintCompletion(completion);
    const prev = seen.get(fp);
    if (prev && (now - prev) < dedupeMs) {
      return { accepted: true, deduplicated: true, fingerprint: fp };
    }
    seen.set(fp, now);

    const notice = formatCompletionNotice(completion);
    try {
      onComplete({ completion, notice, fingerprint: fp });
    } catch (err) {
      logger.error('loqBridge onComplete failed:', err.message || String(err));
      return { accepted: false, reason: 'dispatch_failed' };
    }
    return { accepted: true, deduplicated: false, fingerprint: fp };
  }

  function drainInbox() {
    if (!inboxDir) return 0;
    let files = [];
    try {
      if (!fs.existsSync(inboxDir)) return 0;
      files = fs.readdirSync(inboxDir)
        .filter((name) => name.endsWith('.json'))
        .sort()
        .slice(0, 15);
    } catch {
      return 0;
    }

    let processed = 0;
    for (const name of files) {
      const fullPath = path.join(inboxDir, name);
      try {
        const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        try { fs.unlinkSync(fullPath); } catch { /* already removed */ }
        const isCompletion = raw && (raw.event_type === 'completed' || raw.eventType === 'completed');
        const res = isCompletion ? ingestCompletion(raw) : ingest(raw);
        if (res.accepted && !res.deduplicated) processed += 1;
      } catch (err) {
        logger.warn(`loqBridge skipped unreadable inbox file ${name}:`, err.message || String(err));
        try { fs.unlinkSync(fullPath); } catch { /* ignore */ }
      }
    }
    return processed;
  }

  function start() {
    if (server) return Promise.resolve(listeningPort);
    return new Promise((resolve) => {
      server = http.createServer((req, res) => {
        setCorsHeaders(req, res);
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }
        const urlPath = (req.url || '').split('?')[0];
        if (req.method === 'GET' && urlPath === '/api/health') {
          sendJson(res, 200, {
            ok: true,
            service: 'wall-e-loq-bridge',
            port: listeningPort || port,
            autoFixEnabled: !!isEnabled(),
            notifyEnabled: !!isNotifyEnabled(),
          });
          return;
        }
        if (req.method === 'POST' && urlPath === '/api/loq-error') {
          readJsonBody(req, res, (body) => {
            const result = ingest(body);
            const code = result.accepted ? 202 : (result.reason === 'disabled' ? 200 : 400);
            sendJson(res, code, { ok: result.accepted, ...result });
          });
          return;
        }
        if (req.method === 'POST' && urlPath === '/api/loq-complete') {
          readJsonBody(req, res, (body) => {
            const result = ingestCompletion(body);
            const code = result.accepted ? 202 : (result.reason === 'disabled' ? 200 : 400);
            sendJson(res, code, { ok: result.accepted, ...result });
          });
          return;
        }
        sendJson(res, 404, { ok: false, error: 'Not found' });
      });

      server.on('error', (err) => {
        logger.warn(`loqBridge HTTP listener could not bind 127.0.0.1:${port}: ${err.message}`);
        server = null;
        listeningPort = null;
        resolve(null);
      });

      server.listen(port, '127.0.0.1', () => {
        const addr = server.address();
        listeningPort = typeof addr === 'object' && addr ? addr.port : port;
        logger.info(`loqBridge listening on http://127.0.0.1:${listeningPort}`);
        resolve(listeningPort);
      });

      if (pollMs > 0) {
        pollTimer = setInterval(() => drainInbox(), pollMs);
        if (pollTimer.unref) pollTimer.unref();
      }
      setTimeout(() => drainInbox(), 750);
    });
  }

  function stop() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (!server) return Promise.resolve();
    const s = server;
    server = null;
    listeningPort = null;
    return new Promise((resolve) => {
      s.close(() => resolve());
      if (typeof s.closeAllConnections === 'function') s.closeAllConnections();
    });
  }

  return {
    start,
    stop,
    ingest,
    ingestCompletion,
    drainInbox,
    getPort: () => listeningPort,
  };
}

module.exports = {
  DEFAULT_PORT,
  DEFAULT_INBOX_DIR,
  normalizeReport,
  normalizeCompletion,
  fingerprintReport,
  fingerprintCompletion,
  formatDuration,
  formatLocalTime,
  formatCompletionNotice,
  formatSummary,
  formatErrorPrompt,
  createLoqBridge,
};
