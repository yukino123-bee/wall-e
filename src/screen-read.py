# Prints the text of the front window as JSON: {"title": ..., "pieces": [...]}. Read-only: it reads the desktop's
# accessibility tree (AT-SPI) and never clicks, types or changes anything. Wall-e's own windows are skipped, so a
# question typed in the chat reports that the chat is in front. On failure it prints {"error": "..."} and exits 1.
import json
import sys
import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi

MAX_NODES = 800  # accessibility nodes looked at, so a huge page cannot stall the chat
MAX_DEPTH = 14
MAX_PIECES = 300
# Layout containers and the window itself only repeat names, so they are not read.
LAYOUT_ROLES = ('panel', 'grouping', 'frame', 'window', 'scroll pane', 'separator', 'tool bar', 'filler', 'application', 'viewport', 'root pane', 'layered pane', 'split pane')
OWN_TITLES = ('Wall-e', 'Screen agent')  # this app's windows
SKIP_TITLES = ('Main stage',)  # the desktop shell's own stage, not a window
WINDOW_ROLES = ('frame', 'window')

def name_of(obj):
    try:
        return (obj.get_name() or '').strip()
    except Exception:
        return ''

def focused_window(desktop):
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        for j in range(app.get_child_count()):
            win = app.get_child_at_index(j)
            if win.get_role_name() not in WINDOW_ROLES:
                continue
            title = name_of(win)
            if not title or title in SKIP_TITLES:
                continue
            state = win.get_state_set()
            if state.contains(Atspi.StateType.FOCUSED) or state.contains(Atspi.StateType.ACTIVE):
                return win, title
    return None, ''

def text_of(obj):
    # The visible text the widget holds (a web page paragraph, an editor), else its name.
    try:
        iface = obj.get_text()  # the Text interface, or None when the widget has none
    except Exception:
        iface = None
    if iface is not None:
        try:
            count = iface.get_character_count()
            if count:
                return iface.get_text(0, min(count, 2000)).strip()
        except Exception:
            pass
    return name_of(obj)

def walk(win):
    pieces = []
    seen = [0]
    stack = [(win, 0)]
    while stack and seen[0] < MAX_NODES and len(pieces) < MAX_PIECES:
        obj, depth = stack.pop(0)
        seen[0] += 1
        try:
            role = obj.get_role_name()
        except Exception:
            role = ''
        if role not in LAYOUT_ROLES:
            piece = text_of(obj)
            if piece:
                pieces.append(piece)
        if depth < MAX_DEPTH:
            for k in range(obj.get_child_count()):
                child = obj.get_child_at_index(k)
                if child is not None:
                    stack.append((child, depth + 1))
    return pieces

def main():
    try:
        win, title = focused_window(Atspi.get_desktop(0))
        if win is None:
            print(json.dumps({'error': 'no focused window'}))
            return 1
        if any(title == t or title.startswith(t + ' ') or title.startswith(t + '—') for t in OWN_TITLES):
            print(json.dumps({'own': True, 'title': title}))
            return 0
        print(json.dumps({'title': title, 'pieces': walk(win)}))
        return 0
    except Exception as err:
        print(json.dumps({'error': str(err) or 'accessibility unavailable'}))
        return 1

if __name__ == '__main__':
    sys.exit(main())
