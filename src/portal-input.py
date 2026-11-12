# Mouse and keyboard for "operate: <task>" through the desktop's RemoteDesktop portal (GNOME Wayland), so no
# ydotool or root is needed. The first time, GNOME shows a dialog where Mark allows it (and picks the screen); the
# answer is remembered with a restore token saved in the file given as the first argument, so later tasks start
# without the dialog until Mark revokes it in Settings > Privacy.
#
# Protocol: prints {"ready": true} once input is allowed (or {"error": "..."} and exits 1). Then reads one JSON line
# per batch, {"id": n, "ops": [...]}, where an op is {"op":"move","fx","fy"} (fractions of the shared screen),
# {"op":"button","button","state"}, {"op":"key","keysym","state"} or {"op":"scroll","steps"}, and answers
# {"id": n, "ok": true} or {"id": n, "error": "..."}. When stdin closes (or the app kills it) the session ends and
# input stops. "--check" only tests that the portal answers, without starting a session or showing a dialog.
import json
import os
import sys
import gi
gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib

DEST = 'org.freedesktop.portal.Desktop'
PATH = '/org/freedesktop/portal/desktop'
RD = 'org.freedesktop.portal.RemoteDesktop'
SC = 'org.freedesktop.portal.ScreenCast'
DIALOG_SECONDS = 120  # time Mark has to answer the permission dialog

bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
sender = bus.get_unique_name()[1:].replace('.', '_')
counter = [0]


def out(obj):
    sys.stdout.write(json.dumps(obj) + '\n')
    sys.stdout.flush()


def token():
    counter[0] += 1
    return 'walle%d_%d' % (os.getpid(), counter[0])


def request(iface, method, fmt, args, options, timeout=10):
    # Calls a portal method that answers through a Request object and waits for its Response.
    tok = token()
    options = dict(options)
    options['handle_token'] = GLib.Variant('s', tok)
    path = '/org/freedesktop/portal/desktop/request/%s/%s' % (sender, tok)
    loop = GLib.MainLoop()
    result = {}

    def on_response(_c, _s, _p, _i, _sig, params):
        code, data = params.unpack()
        result['code'] = code
        result['data'] = data
        loop.quit()

    sub = bus.signal_subscribe(DEST, 'org.freedesktop.portal.Request', 'Response', path, None,
                               Gio.DBusSignalFlags.NONE, on_response)
    bus.call_sync(DEST, PATH, iface, method, GLib.Variant(fmt, tuple(args) + (options,)),
                  None, Gio.DBusCallFlags.NONE, -1, None)
    GLib.timeout_add_seconds(timeout, loop.quit)
    loop.run()
    bus.signal_unsubscribe(sub)
    if 'code' not in result:
        try:
            bus.call_sync(DEST, path, 'org.freedesktop.portal.Request', 'Close', None, None, Gio.DBusCallFlags.NONE, 2000, None)
        except Exception:
            pass
        raise RuntimeError('%s timed out' % method)
    if result['code'] != 0:
        raise RuntimeError('%s was %s' % (method, 'cancelled' if result['code'] == 1 else 'refused'))
    return result['data']


def call(method, fmt, args):
    bus.call_sync(DEST, PATH, RD, method, GLib.Variant(fmt, args), None, Gio.DBusCallFlags.NONE, 5000, None)


def close(session):
    try:
        bus.call_sync(DEST, session, 'org.freedesktop.portal.Session', 'Close', None, None, Gio.DBusCallFlags.NONE, 2000, None)
    except Exception:
        pass


def open_session(token_file, select_only=False):
    data = request(RD, 'CreateSession', '(a{sv})', (), {'session_handle_token': GLib.Variant('s', token())})
    session = data['session_handle']
    devices = {'types': GLib.Variant('u', 3), 'persist_mode': GLib.Variant('u', 2)}  # keyboard + pointer, kept until revoked
    try:
        with open(token_file) as f:
            saved = f.read().strip()
        if saved:
            devices['restore_token'] = GLib.Variant('s', saved)
    except (OSError, TypeError):
        pass
    request(RD, 'SelectDevices', '(oa{sv})', (session,), devices)
    # A shared screen gives absolute pointer positions (the stream) and lets GNOME show that the screen is in use.
    request(SC, 'SelectSources', '(oa{sv})', (session,), {'types': GLib.Variant('u', 1), 'multiple': GLib.Variant('b', False)})
    if select_only:
        return session, None
    data = request(RD, 'Start', '(osa{sv})', (session, ''), {}, timeout=DIALOG_SECONDS)
    streams = data.get('streams') or []
    if not streams:
        close(session)
        raise RuntimeError('no screen was shared')
    new_token = data.get('restore_token')
    if new_token and token_file:
        try:
            with open(token_file, 'w') as f:
                f.write(new_token)
            os.chmod(token_file, 0o600)
        except OSError:
            pass
    node, props = streams[0]
    size = props.get('size') or (0, 0)
    return session, {'node': node, 'width': size[0], 'height': size[1]}


def run_ops(session, stream, ops):

    for o in ops:
        kind = o.get('op')
        if kind == 'move':
            fx = min(max(float(o['fx']), 0.0), 1.0)
            fy = min(max(float(o['fy']), 0.0), 1.0)
            call('NotifyPointerMotionAbsolute', '(oa{sv}udd)',
                 (session, {}, stream['node'], fx * stream['width'], fy * stream['height']))
        elif kind == 'button':
            call('NotifyPointerButton', '(oa{sv}iu)', (session, {}, int(o['button']), 1 if o['state'] else 0))
        elif kind == 'key':
            call('NotifyKeyboardKeysym', '(oa{sv}iu)', (session, {}, int(o['keysym']), 1 if o['state'] else 0))
        elif kind == 'scroll':
            call('NotifyPointerAxisDiscrete', '(oa{sv}ui)', (session, {}, 0, int(o['steps'])))
        else:
            raise RuntimeError('unknown op')


def main():
    if len(sys.argv) > 1 and sys.argv[1] == '--check':
        try:
            session, _ = open_session(None, select_only=True)
            close(session)
            out({'ok': True})
            return 0
        except Exception as err:
            out({'error': str(err)})
            return 1
    token_file = sys.argv[1] if len(sys.argv) > 1 else None
    try:
        session, stream = open_session(token_file)
    except Exception as err:
        out({'error': str(err) or 'the RemoteDesktop portal is not available'})
        return 1
    if not stream['width'] or not stream['height']:
        close(session)
        out({'error': 'the shared screen has no size'})
        return 1
    out({'ready': True, 'width': stream['width'], 'height': stream['height']})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg = {}
        try:
            msg = json.loads(line)
            run_ops(session, stream, msg.get('ops') or [])
            out({'id': msg.get('id'), 'ok': True})
        except Exception as err:
            out({'id': msg.get('id') if isinstance(msg, dict) else None, 'error': str(err) or 'failed'})
    close(session)
    return 0


if __name__ == '__main__':
    sys.exit(main())
