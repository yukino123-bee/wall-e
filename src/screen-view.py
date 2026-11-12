# Live view of the screen for "tell me when <something> shows on my screen", through the desktop's ScreenCast portal
# (GNOME Wayland) and GStreamer, so nothing has to be installed and no screenshot file is written. The first time,
# GNOME shows a dialog where Mark picks the screen; the answer is remembered with a restore token saved in the file
# given as the first argument, until Mark revokes it in Settings > Privacy. While it runs GNOME shows that the screen
# is shared, and stopping it there ends the helper.
#
# Protocol: prints {"ready": true, "width", "height"} once frames arrive (or {"error": "..."} and exits 1). Then reads
# one JSON line per request, {"id": n, "masks": [[fx, fy, fw, fh], ...]} (fractions of the screen painted black, used
# for Wall-e's own windows), and answers {"id": n, "jpeg": base64, "width", "height", "change", "locked"}, where change
# is the share of the picture (0 to 1) that differs from the frame given before. Frames stay in memory only. When stdin
# closes the session ends. "--record <file.mp4>" instead saves the screen as a video (H.264, 15 fps, no sound): it
# prints {"ready": true} once frames are being written and, when stdin closes, finishes the file and prints
# {"saved": true}; {"ended": "..."} means the sharing stopped first (the file up to then is still playable, since it is
# written in 1-second fragments). "--test" uses a moving test picture and "--test-images <pattern>" a list of PNG files
# instead of the screen (no portal, for tests); "--check" only checks that the portal answers, without a dialog.
import base64
import io
import json
import os
import sys
import threading
import gi
gi.require_version('Gio', '2.0')
gi.require_version('Gst', '1.0')
from gi.repository import Gio, GLib, Gst

DEST = 'org.freedesktop.portal.Desktop'
PATH = '/org/freedesktop/portal/desktop'
SC = 'org.freedesktop.portal.ScreenCast'
DIALOG_SECONDS = 120  # time Mark has to answer the permission dialog
WIDTH = 1280  # frames are scaled to this width (enough for the model to read normal text)
THUMB = (480, 270)  # change is measured on a small grey copy: one new line of text still shows, noise does not
DIFF_LEVEL = 32  # grey levels (0-255) a pixel of that copy must move to count as changed
TOP_BAR = 0.035  # the desktop's top bar (clock, icons) is left out of the change, so the clock alone never counts
FIRST_FRAME_SECONDS = 10

bus = None
sender = ''
counter = [0]
out_lock = threading.Lock()


def out(obj):
    with out_lock:
        sys.stdout.write(json.dumps(obj) + '\n')
        sys.stdout.flush()


def token():
    counter[0] += 1
    return 'walleview%d_%d' % (os.getpid(), counter[0])


def request(method, fmt, args, options, timeout=10):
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
    bus.call_sync(DEST, PATH, SC, method, GLib.Variant(fmt, tuple(args) + (options,)),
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


def close(session):
    if not session:
        return
    try:
        bus.call_sync(DEST, session, 'org.freedesktop.portal.Session', 'Close', None, None, Gio.DBusCallFlags.NONE, 2000, None)
    except Exception:
        pass


def open_session(token_file, select_only=False):
    data = request('CreateSession', '(a{sv})', (), {'session_handle_token': GLib.Variant('s', token())})
    session = data['session_handle']
    opts = {'types': GLib.Variant('u', 1), 'multiple': GLib.Variant('b', False), 'persist_mode': GLib.Variant('u', 2)}
    try:
        modes = bus.call_sync(DEST, PATH, 'org.freedesktop.DBus.Properties', 'Get', GLib.Variant('(ss)', (SC, 'AvailableCursorModes')),
                              None, Gio.DBusCallFlags.NONE, 2000, None).unpack()[0]
        if modes & 2:
            opts['cursor_mode'] = GLib.Variant('u', 2)  # the pointer is drawn in the picture
    except Exception:
        pass
    try:
        with open(token_file) as f:
            saved = f.read().strip()
        if saved:
            opts['restore_token'] = GLib.Variant('s', saved)
    except (OSError, TypeError):
        pass
    request('SelectSources', '(oa{sv})', (session,), opts)
    if select_only:
        return session, None
    data = request('Start', '(osa{sv})', (session, ''), {}, timeout=DIALOG_SECONDS)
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
    res, fds = bus.call_with_unix_fd_list_sync(DEST, PATH, SC, 'OpenPipeWireRemote',
                                               GLib.Variant('(oa{sv})', (session, {})), None,
                                               Gio.DBusCallFlags.NONE, 5000, None, None)
    fd = fds.get(res.unpack()[0])
    return session, {'node': streams[0][0], 'fd': fd}


class Frames:
    # Keeps only the newest frame from the pipeline; older ones are dropped.

    def __init__(self, source):
        self.lock = threading.Lock()
        self.sample = None
        self.got = threading.Event()
        self.ended = threading.Event()
        self.prev = None
        tail = ('videoconvert ! videoscale ! video/x-raw,format=RGB,width=%d,pixel-aspect-ratio=1/1 ! '
                'appsink name=sink emit-signals=true max-buffers=1 drop=true sync=false' % WIDTH)
        self.pipeline = Gst.parse_launch(source + ' ! ' + tail)
        sink = self.pipeline.get_by_name('sink')
        sink.connect('new-sample', self.on_sample)
        gbus = self.pipeline.get_bus()
        gbus.add_signal_watch()
        gbus.connect('message::error', lambda *_: self.ended.set())
        gbus.connect('message::eos', lambda *_: self.ended.set())

    def on_sample(self, sink):
        sample = sink.emit('pull-sample')
        with self.lock:
            self.sample = sample
        self.got.set()
        return Gst.FlowReturn.OK

    def start(self):
        self.pipeline.set_state(Gst.State.PLAYING)

    def stop(self):
        self.pipeline.set_state(Gst.State.NULL)

    def grab(self, masks):
        # Pillow from the system's python3-pillow package; numpy is not needed.
        from PIL import Image, ImageChops, ImageDraw
        with self.lock:
            sample = self.sample
        if sample is None:
            raise RuntimeError('no picture yet')
        s = sample.get_caps().get_structure(0)
        w, h = s.get_value('width'), s.get_value('height')
        buf = sample.get_buffer()
        ok, info = buf.map(Gst.MapFlags.READ)
        if not ok:
            raise RuntimeError('could not read the picture')
        try:
            stride = len(info.data) // h
            img = Image.frombuffer('RGB', (w, h), bytes(info.data), 'raw', 'RGB', stride, 1).copy()
        finally:
            buf.unmap(info)
        draw = ImageDraw.Draw(img)
        for m in masks or []:
            fx, fy, fw, fh = [min(max(float(v), 0.0), 1.0) for v in m]
            draw.rectangle([int(fx * w), int(fy * h), int((fx + fw) * w), int((fy + fh) * h)], fill=(0, 0, 0))
        thumb = img.convert('L').resize(THUMB)
        thumb = thumb.crop((0, int(THUMB[1] * TOP_BAR), THUMB[0], THUMB[1]))
        if self.prev is None:
            change = 1.0
        else:
            hist = ImageChops.difference(thumb, self.prev).histogram()
            change = sum(hist[DIFF_LEVEL + 1:]) / float(thumb.size[0] * thumb.size[1])
        self.prev = thumb
        data = io.BytesIO()
        img.save(data, 'JPEG', quality=80)
        return {'jpeg': base64.b64encode(data.getvalue()).decode('ascii'), 'width': w, 'height': h,
                'change': round(change, 5)}


def record(source, target):
    # Writes the screen to target until stdin closes. Returns the exit code.
    pipeline = Gst.parse_launch(
        source + ' ! videorate ! video/x-raw,framerate=15/1 ! videoconvert ! video/x-raw,format=I420 ! '
        'openh264enc name=enc complexity=low bitrate=5000000 ! h264parse ! mp4mux fragment-duration=1000 streamable=true ! '
        'filesink name=file buffer-mode=unbuffered')
    pipeline.get_by_name('file').set_property('location', target)
    got = threading.Event()
    done = threading.Event()
    failed = []

    def on_buffer(_pad, _info):
        got.set()
        return Gst.PadProbeReturn.REMOVE

    pipeline.get_by_name('enc').get_static_pad('sink').add_probe(Gst.PadProbeType.BUFFER, on_buffer)
    gbus = pipeline.get_bus()
    gbus.add_signal_watch()
    gbus.connect('message::eos', lambda *_: done.set())
    gbus.connect('message::error', lambda _b, m: (failed.append(m.parse_error()[0].message), done.set()))
    pipeline.set_state(Gst.State.PLAYING)
    loop = GLib.MainLoop()
    GLib.timeout_add_seconds(FIRST_FRAME_SECONDS, loop.quit)
    GLib.timeout_add(100, lambda: (loop.quit() if got.is_set() or done.is_set() else True))
    loop.run()
    if not got.is_set():
        pipeline.set_state(Gst.State.NULL)
        out({'error': failed[0] if failed else 'no picture came from the screen'})
        return 1
    out({'ready': True})
    stopping = threading.Event()

    def wait_stdin():
        for _ in sys.stdin:
            pass
        stopping.set()
        pipeline.send_event(Gst.Event.new_eos())  # lets mp4mux finish the file

    threading.Thread(target=wait_stdin, daemon=True).start()
    loop = GLib.MainLoop()
    GLib.timeout_add(200, lambda: (loop.quit() if done.is_set() else True))
    loop.run()
    pipeline.set_state(Gst.State.NULL)
    if stopping.is_set() and not failed:
        out({'saved': True})
    else:
        out({'ended': failed[0] if failed else 'the screen is no longer shared'})
    return 0


def locked():
    if bus is None:
        return False
    try:
        res = bus.call_sync('org.gnome.ScreenSaver', '/org/gnome/ScreenSaver', 'org.gnome.ScreenSaver', 'GetActive',
                            None, GLib.VariantType('(b)'), Gio.DBusCallFlags.NONE, 1000, None)
        return bool(res.unpack()[0])
    except Exception:
        return False


def serve(frames, loop):
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg = {}
        try:
            msg = json.loads(line)
            if frames.ended.is_set():
                raise RuntimeError('the screen is no longer shared')
            reply = frames.grab(msg.get('masks'))
            reply['id'] = msg.get('id')
            reply['locked'] = locked()
            out(reply)
        except Exception as err:
            out({'id': msg.get('id') if isinstance(msg, dict) else None, 'error': str(err) or 'failed'})
    loop.quit()


def main():
    global bus, sender
    args = sys.argv[1:]
    test = '--test' in args or '--test-images' in args
    Gst.init(None)
    session = None
    if not test:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        sender = bus.get_unique_name()[1:].replace('.', '_')
    if '--check' in args:
        try:
            session, _ = open_session(None, select_only=True)
            close(session)
            out({'ok': True})
            return 0
        except Exception as err:
            out({'error': str(err)})
            return 1
    try:
        if '--test-images' in args:
            # A fake screen for tests: PNG files shown in turn, 6 seconds each, in a loop.
            pattern = args[args.index('--test-images') + 1]
            source = ('multifilesrc location="%s" index=0 loop=true caps="image/png,framerate=(fraction)1/6" ! pngdec ! '
                      'videoconvert ! identity sync=true' % pattern.replace('"', ''))
        elif test:
            source = 'videotestsrc pattern=ball is-live=true ! video/x-raw,width=1920,height=1080,framerate=10/1'
        else:
            token_file = next((a for i, a in enumerate(args) if not a.startswith('--') and (i == 0 or args[i - 1] != '--record')), None)
            session, stream = open_session(token_file)
            source = 'pipewiresrc fd=%d path=%d always-copy=true do-timestamp=true' % (stream['fd'], stream['node'])
        if '--record' in args:
            code = record(source, args[args.index('--record') + 1])
            close(session)
            return code
        frames = Frames(source)
        frames.start()
        loop = GLib.MainLoop()
        # The first frame, a pipeline error or the time limit ends this short loop.
        GLib.timeout_add_seconds(FIRST_FRAME_SECONDS, loop.quit)
        GLib.timeout_add(100, lambda: (loop.quit() if frames.got.is_set() or frames.ended.is_set() else True))
        loop.run()
        if not frames.got.is_set():
            frames.stop()
            close(session)
            out({'error': 'no picture came from the screen'})
            return 1
        first = frames.grab([])
        frames.prev = None
        out({'ready': True, 'width': first['width'], 'height': first['height']})
        loop = GLib.MainLoop()
        GLib.timeout_add(500, lambda: (loop.quit() if frames.ended.is_set() else True))
        threading.Thread(target=serve, args=(frames, loop), daemon=True).start()
        loop.run()
        frames.stop()
        close(session)
        return 0
    except Exception as err:
        close(session)
        out({'error': str(err) or 'the ScreenCast portal is not available'})
        return 1


if __name__ == '__main__':
    code = main()
    sys.stdout.flush()
    os._exit(code)  # skips interpreter teardown, which can crash while GStreamer threads still run
