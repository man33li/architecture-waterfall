"""Drive a real PTY and check its settled visible rows, not its output history."""
import errno
import os

import gi

gi.require_version('Gtk', '4.0')
gi.require_version('Vte', '3.91')
from gi.repository import GLib, Gtk, Vte


class Terminal:
    def __init__(self, master, *, server=None, host=None):
        self.master = master
        self.server = server
        self.host = host
        self.screen = Vte.Terminal.new()
        columns, rows = os.get_terminal_size(master)
        self.screen.set_size(columns, rows)
        # An unparented widget needs a pixel allocation for VTE's visible viewport.
        width = self.screen.measure(Gtk.Orientation.HORIZONTAL, -1).natural
        height = self.screen.measure(Gtk.Orientation.VERTICAL, -1).natural
        self.screen.allocate(width, height, -1, None)
        assert (self.screen.get_column_count(), self.screen.get_row_count()) == (columns, rows)
        self.screen.set_scrollback_lines(0)
        self.screen.set_audible_bell(False)

    def press(self, data):
        os.write(self.master, data)

    def enter(self, line):
        self.press(line.encode())
        self.expect(line)
        self.press(b'\r')

    def expect(self, *labels, status=None, progress=None):
        # Pump VTE and the PTY together. VTE applies feed() asynchronously.
        loop = GLib.MainLoop()
        eof = not labels and status is None
        received = False
        matched = False
        failure = None
        frame = None

        def inspect():
            nonlocal frame, matched
            frame = None
            visible = self.screen.get_text_format(Vte.Format.TEXT) or ''
            rows = [line.strip() for line in visible.splitlines()]
            access = [row for row in rows if '/aw-enable:' in row or '/aw-trust:' in row]
            detail = any('Waterfall ·' in row for row in rows)
            if (all(label in visible for label in labels) and
                    (status is None or access == [status]) and
                    (progress is None or detail == progress)):
                matched = True
                loop.quit()
            return False

        def repaint(*_):
            nonlocal frame
            if not received or eof:
                return
            if frame is not None:
                if status is None:
                    return
                GLib.source_remove(frame)
            frame = GLib.timeout_add(100 if status is not None else 15, inspect)

        def receive(fd, _condition):
            nonlocal received, failure, matched, frame
            try:
                if fd != self.master:
                    self.server.handle_request()
                    return True
                if self.host:
                    self.host.check()
                try:
                    chunk = os.read(self.master, 65536)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    chunk = b''
                if not chunk:
                    matched = eof
                    loop.quit()
                    return True
                if status is not None and frame is not None:
                    GLib.source_remove(frame)
                    frame = None
                received = True
                self.screen.feed(chunk)
                repaint()
            except Exception as error:
                failure = error
                loop.quit()
            return True

        flags = GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR
        watches = [GLib.io_add_watch(self.master, GLib.PRIORITY_DEFAULT, flags, receive)]
        if self.server:
            watches.append(GLib.io_add_watch(self.server.fileno(), GLib.PRIORITY_DEFAULT, flags, receive))
        signal = self.screen.connect('contents-changed', repaint)
        def timeout():
            loop.quit()
            return True

        deadline = GLib.timeout_add_seconds(20, timeout)
        try:
            loop.run()
        finally:
            self.screen.disconnect(signal)
            for source in watches + [deadline, frame]:
                if source is not None:
                    GLib.source_remove(source)
        if failure:
            raise failure
        if not matched:
            visible = self.screen.get_text_format(Vte.Format.TEXT) or ''
            raise AssertionError(f'Expected {labels}, status={status}, progress={progress}:\n{visible[-3500:]}')
