# Prints the open windows as JSON: [{"app": ..., "title": ...}]. Read-only: it reads the desktop's accessibility tree
# (AT-SPI) and never clicks, types or changes anything. On failure it prints {"error": "..."} and exits 1.
import json
import sys
import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi

MAX_WINDOWS = 200
WINDOW_ROLES = ('frame', 'window')
SKIP_TITLES = ('Main stage',)  # the desktop shell's own stage, not a window

def name_of(obj):
    try:
        return (obj.get_name() or '').strip()
    except Exception:
        return ''

def main():
    out = []
    try:
        desktop = Atspi.get_desktop(0)
        for i in range(desktop.get_child_count()):
            app = desktop.get_child_at_index(i)
            app_name = name_of(app) or 'unknown app'
            for j in range(app.get_child_count()):
                win = app.get_child_at_index(j)
                if win.get_role_name() not in WINDOW_ROLES:
                    continue
                title = name_of(win)
                if title and title not in SKIP_TITLES:
                    out.append({'app': app_name, 'title': title})
                if len(out) >= MAX_WINDOWS:
                    break
    except Exception as err:
        print(json.dumps({'error': str(err) or 'accessibility unavailable'}))
        return 1
    print(json.dumps(out))
    return 0

if __name__ == '__main__':
    sys.exit(main())
