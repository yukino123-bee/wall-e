# Prints which window is in front, as JSON, for "watch my screen": {"app": ..., "title": ...}, {"locked": true},
# {"own": true} (Wall-e's own window) or {"none": true}. Read-only and light: it reads only the window list of the
# accessibility tree (AT-SPI) and the screensaver's lock state, never the window contents, and never clicks or types.
# On failure it prints {"error": "..."} and exits 1.
import json
import sys
import gi
gi.require_version('Atspi', '2.0')
gi.require_version('Gio', '2.0')
from gi.repository import Atspi, Gio, GLib

OWN_TITLES = ('Wall-e', 'Screen agent')
SKIP_TITLES = ('Main stage',)
WINDOW_ROLES = ('frame', 'window', 'dialog')

def locked():
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        res = bus.call_sync('org.gnome.ScreenSaver', '/org/gnome/ScreenSaver', 'org.gnome.ScreenSaver', 'GetActive',
                            None, GLib.VariantType('(b)'), Gio.DBusCallFlags.NONE, 1000, None)
        return bool(res.unpack()[0])
    except Exception:
        return False  # no GNOME screensaver: assume unlocked

def name_of(obj):
    try:
        return (obj.get_name() or '').strip()
    except Exception:
        return ''

def main():
    try:
        if locked():
            print(json.dumps({'locked': True}))
            return 0
        desktop = Atspi.get_desktop(0)
        for i in range(desktop.get_child_count()):
            app = desktop.get_child_at_index(i)
            if app is None:
                continue
            for j in range(app.get_child_count()):
                win = app.get_child_at_index(j)
                if win is None or win.get_role_name() not in WINDOW_ROLES:
                    continue
                title = name_of(win)
                if not title or title in SKIP_TITLES:
                    continue
                state = win.get_state_set()
                if not (state.contains(Atspi.StateType.FOCUSED) or state.contains(Atspi.StateType.ACTIVE)):
                    continue
                if any(title == t or title.startswith(t + ' ') or title.startswith(t + '—') for t in OWN_TITLES):
                    print(json.dumps({'own': True}))
                else:
                    print(json.dumps({'app': name_of(app), 'title': title}))
                return 0
        print(json.dumps({'none': True}))
        return 0
    except Exception as err:
        print(json.dumps({'error': str(err) or 'accessibility unavailable'}))
        return 1

if __name__ == '__main__':
    sys.exit(main())
