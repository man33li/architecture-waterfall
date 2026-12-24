"""AW_BINARY=/absolute/path/to/aw python3 tests/omp/terminal.py"""
import fcntl
import os
import pty
import re
import struct
import sys
import termios
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from terminal_screen import Terminal

from host import Host, call, content, text


PLAN = {'goal': 'Ship greeting', 'artifact': 'greet.txt', 'inputs': [], 'design': 'Plain text greeting',
        'criteria': ['Says Hello'], 'checks': ['grep -qx Hello greet.txt']}
DONE = 'Greeting check completed.'


def delivery(host, enter, expect, press):
    expect('Waterfall · Idle', status='/aw-enable: ON  |  /aw-trust: Not set')
    press(b'\x1ba')
    expect('No agents in this session', 'close')
    press(b'\x1b')
    expect('Fixture')
    enter('Create a greeting file and verify it.')
    expect('Waterfall · Proven (checks only)', DONE)
    assert (host.root / PLAN['artifact']).read_text() == 'Hello\n'
    # The status command must display the same run OMP returned to the model.
    result = next(content(m) for m in host.requests[1]['messages'] if m.get('tool_call_id') == 'call_plan')
    run = re.search(r'"run"\s*:\s*"([0-9a-f-]{36})"', result)
    assert run, result
    enter('/aw-status')
    expect('Run: ' + run[1], 'Goal: ' + PLAN['goal'], 'OMP todos 1/1','Swarm small','0/2 active')
    enter('/aw-records')
    expect('# PRD', PLAN['goal'], '# TRD', PLAN['design'])
    enter('Plan and implement a second greeting')
    expect('Optional standing builder access','src/','Private proposals only','Submit')
    press(b'\x1b[C\x1b[C\x1b[C')
    expect('Agree and save project builder access')
    press(b'\t\t\r')
    expect('Approval recorded.')
    enter('/aw-status')
    expect('Builders: on','scoped grant')
    enter('/aw-trust')
    expect('Project authorization','Workspace access','Cancel','Submit')
    press(b'\x1b[C')
    expect('Trusted Development')
    press(b'\t\r')
    expect('Workspace saved: Trusted Development', status='/aw-enable: ON  |  /aw-trust: Trusted Development (limited)')


def session(host, scenario):
    master, slave = pty.openpty()
    with os.fdopen(master, 'rb+', buffering=0) as tty, os.fdopen(slave, 'rb+', buffering=0) as display:
        fcntl.ioctl(display, termios.TIOCSWINSZ, struct.pack('HHHH', 64, 160, 0, 0))
        with host.process(stdin=display, stdout=display, stderr=display):
            display.close()
            screen = Terminal(tty.fileno(), host=host)
            scenario(screen.enter, screen.expect, screen.press)
            screen.enter('/exit')
            screen.expect()


def main():
    replies = iter([call('aw_plan', PLAN, id='call_plan'),
                    call('todo', {'op':'init','items':['Prepare greeting']}),
                    call('write', {'path': PLAN['artifact'], 'content': 'Hello\n'}),
                    call('todo', {'op':'done','task':'Prepare greeting'}),
                    call('bash', {'command': PLAN['checks'][0]}),
                    call('aw_swarm', {'op':'start','size':'small','limit':2,'jobs':[
                        {'name':'Inspect','role':'reviewer','task':'Check greeting output'}]}), text(DONE),
                    call('aw_plan',dict(PLAN,newObjective=True,intent='deliver',checks=[''],brief={'journey':'See a greeting'},
                        builders={'write':['src/']})),text('Approval recorded.')])
    with Host(lambda req: next(replies),configured=True) as host:
        session(host, lambda *args: delivery(host, *args))
        assert len(host.requests) == 9, 'Slash commands must not call the model'
    print('OMP PTY: Idle to Proven, matching /aw-status and PRD/TRD via /aw-records.')


if __name__ == '__main__':
    main()
