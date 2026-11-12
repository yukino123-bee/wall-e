# Takes a screenshot through the desktop portal (works on GNOME Wayland) and prints the file path.
import sys
import gi
gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib

bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
sender = bus.get_unique_name()[1:].replace('.', '_')
token = 'sa%d' % GLib.get_monotonic_time()
request = '/org/freedesktop/portal/desktop/request/%s/%s' % (sender, token)
loop = GLib.MainLoop()
result = {}

def on_response(_c, _s, _p, _i, _sig, params):
    code, data = params.unpack()
    result['code'] = code
    result['uri'] = data.get('uri')
    loop.quit()

bus.signal_subscribe('org.freedesktop.portal.Desktop', 'org.freedesktop.portal.Request', 'Response',
                     request, None, Gio.DBusSignalFlags.NONE, on_response)
bus.call_sync('org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop',
              'org.freedesktop.portal.Screenshot', 'Screenshot',
              GLib.Variant('(sa{sv})', ('', {'interactive': GLib.Variant('b', False),
                                              'handle_token': GLib.Variant('s', token)})),
              None, Gio.DBusCallFlags.NONE, 5000, None)
GLib.timeout_add_seconds(int(sys.argv[1]) if len(sys.argv) > 1 else 10, loop.quit)
loop.run()
if result.get('code') == 0 and result.get('uri', '').startswith('file://'):
    print(GLib.filename_from_uri(result['uri'])[0])
else:
    sys.exit(1)
