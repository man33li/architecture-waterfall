"""Exercise the status line in both native terminals with disposable profiles."""
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent / 'omp'))
from host import Host
from terminal import session as omp_session
from pi.journey_trial import Provider, TrialServer, configure, session as pi_session


def exercise(host, env, session):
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

    def enable(enter, expect, press):
        expect('/aw-enable: OFF', '/aw-trust: Not set')
        assert not state.exists(), 'ordinary startup created project state'
        choose(enter, expect, press, '/aw-enable', 1)
        expect('/aw-enable: ON', '/aw-trust: Trusted Development', 'Waterfall · Idle')
        enter('/aw-widget off')
        choose(enter, expect, press, '/aw-trust', 2)
        expect('/aw-enable: ON', '/aw-trust: Read-only')

    def override(enter, expect, press):
        expect('/aw-enable: OFF', '/aw-trust: Read-only')

    def revoke(enter, expect, press):
        expect('Waterfall · Idle', '/aw-enable: ON', '/aw-trust: Read-only')
        choose(enter, expect, press, '/aw-trust', 5)
        expect('/aw-enable: ON', '/aw-trust: Revoked')

    session(enable)
    env['AW_MODE'] = 'ordinary'
    session(override)
    del env['AW_MODE']
    session(revoke)
    session(lambda enter, expect, press: expect('/aw-enable: OFF', '/aw-trust: Revoked'))
    print(host, 'PTY: ordinary, enable, change access with progress hidden, override, remembered access, revocation and restart passed.', flush=True)


def omp():
    with Host(None, configured=True) as h:
        exercise('omp', h.env, lambda scenario: omp_session(h, scenario))
        assert not h.requests


def pi():
    with tempfile.TemporaryDirectory(prefix='aw-widget-') as tmp, TrialServer(('127.0.0.1', 0), Provider) as server:
        args, project, env = configure(Path(tmp), server)
        Path(env['PI_WORKFLOW_LANES']).mkdir(mode=0o700)
        exercise('pi', env, lambda scenario: pi_session(args, project, env, server, scenario, startup=()))
        assert not server.calls


if __name__ == '__main__':
    for target in sys.argv[1:] or ['omp', 'pi']:
        {'omp': omp, 'pi': pi}[target]()
