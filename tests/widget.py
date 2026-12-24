"""Exercise the status line in both native terminals with disposable profiles."""
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent / 'omp'))
from host import Host, text
from terminal import session as omp_session
from pi.journey_trial import Provider, TrialServer, configure, session as pi_session


def exercise(host, env, session, helper=None):
    del env['AW_MODE']
    state = Path(env['XDG_STATE_HOME'])/'architecture-waterfall'

    def choose(enter, expect, press, command, index):
        enter(command)
        if host == 'omp':
            expect('Project authorization', 'Submit')
            press(b'\x1b[C' * index + b'\t\r')
        else:
            expect('Waterfall project authorization', 'Read-only')
            press(b'\x1b[B' * index + b'\r')

    def row(on, access):
        mode = 'ON' if on else 'OFF'
        return f'/aw-enable: {mode}  |  /aw-trust: {access}'

    def enable(enter, expect, press):
        expect(status=row(False, 'Not set'), progress=False)
        assert not state.exists(), 'ordinary startup created project state'
        choose(enter, expect, press, '/aw-enable', 1)
        expect('Waterfall · Idle', status=row(True, 'Trusted Development'), progress=True)
        if helper:
            disabled = helper.rename(helper.with_suffix('.disabled'))
        try:
            enter('/aw-widget off')
            expect(status=row(True, 'Trusted Development'), progress=False)
            press(b'widget-redraw')
            expect('widget-redraw', status=row(True, 'Trusted Development'), progress=False)
            press(b'\x15')
        finally:
            if helper:
                disabled.rename(helper)
        enter('Refresh project progress')
        expect('Refresh complete.', status=row(True, 'Trusted Development'), progress=False)
        choose(enter, expect, press, '/aw-trust', 2)
        expect(status=row(True, 'Read-only'), progress=False)
        enter('/aw-widget on')
        expect('Waterfall · Idle', status=row(True, 'Read-only'), progress=True)

    def first_window(enter, expect, press):
        expect(status=row(False, 'Not set'), progress=False)
        session(enable)
        expect(status=row(False, 'Read-only'), progress=False)

    def revoke(enter, expect, press):
        expect('Waterfall · Idle', status=row(True, 'Read-only'), progress=True)
        choose(enter, expect, press, '/aw-trust', 5)
        expect(status=row(True, 'Revoked'), progress=True)

    def idle(enter, expect, press):
        expect(status=row(True, 'Read-only'), progress=True)
        session(revoke)
        expect(status=row(True, 'Revoked'), progress=True)

    session(first_window)
    env['AW_MODE'] = 'ordinary'
    session(lambda enter, expect, press: expect(status=row(False, 'Read-only'), progress=False))
    del env['AW_MODE']
    session(idle)
    session(lambda enter, expect, press: expect(status=row(False, 'Revoked'), progress=False))
    print(host, 'PTY: exact status, first decision, hidden progress, redraw, override, idle revocation and restart passed.', flush=True)


def omp():
    with Host(lambda req: text('Refresh complete.'), configured=True) as h:
        exercise('omp', h.env, lambda scenario: omp_session(h, scenario))
        assert len(h.requests)==1


def pi():
    with tempfile.TemporaryDirectory(prefix='aw-widget-') as tmp, TrialServer(('127.0.0.1', 0), Provider) as server:
        args, project, env = configure(Path(tmp), server)
        Path(env['PI_WORKFLOW_LANES']).mkdir(mode=0o700)
        def refresh():
            yield
            yield 'Refresh complete.'
        server.script = refresh()
        next(server.script)
        exercise('pi', env, lambda scenario: pi_session(args, project, env, server, scenario, startup=False),
                 Path(tmp)/'runtime/bin/aw')
        assert not server.calls


if __name__ == '__main__':
    for target in sys.argv[1:] or ['omp', 'pi']:
        {'omp': omp, 'pi': pi}[target]()
