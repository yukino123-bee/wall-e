'use strict';
// Echo cancel for voice commands, so Mark can talk over Wall-e (barge-in). While the mic is on, a PipeWire webrtc
// echo-cancel pair is loaded: Piper plays into SINK (and on to the speakers) and the mic is read from SOURCE with that
// voice taken out. The default speaker and mic are not changed, and the pair is unloaded when listening stops.
const { execFileSync } = require('child_process');
const P = require('./platform');
const log = require('./log');

const SINK = 'walle_aec_sink';
const SOURCE = 'walle_aec_source';
let moduleId = null;

const pactl = (args) => { try { return execFileSync('pactl', args, { timeout: 5000, encoding: 'utf8' }); } catch { return ''; } };

// Loads the pair, or takes over one left behind by a crash. Returns true when it is ready.
function on() {
  if (moduleId) return true;
  if (!P.IS_LINUX || !P.commandExists('pactl')) return false;
  const old = pactl(['list', 'short', 'modules']).split('\n')
    .find((l) => l.includes('module-echo-cancel') && l.includes(`source_name=${SOURCE}`));
  const id = old ? old.split('\t')[0]
    : pactl(['load-module', 'module-echo-cancel', 'aec_method=webrtc', `source_name=${SOURCE}`, `sink_name=${SINK}`]).trim();
  if (!/^\d+$/.test(id)) { log.warn('echo cancel: could not load module-echo-cancel'); return false; }
  moduleId = id;
  log.info('echo cancel: on');
  return true;
}

function off() {
  if (!moduleId) return;
  pactl(['unload-module', moduleId]);
  moduleId = null;
  log.info('echo cancel: off');
}

module.exports = { on, off, active: () => moduleId !== null, SINK, SOURCE };
