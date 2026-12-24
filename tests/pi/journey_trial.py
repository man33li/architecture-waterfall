#!/usr/bin/env python3
"""AW_BINARY=/absolute/path/to/aw python3 tests/pi/journey_trial.py"""
import fcntl
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import pty
import re
import select
import struct
import subprocess
import tempfile
import termios
import time


PI = Path.home() / '.pi/agent/bin/pi'
BASE = Path.home() / '.local/share/pi-architecture-waterfall/releases/standing-delegation-v1'
STAGE = Path(__file__).resolve().parents[2] / 'scripts/pi/stage.mjs'
PROMPT = 'Build a runnable greeting command and verify its output.'
HAND_BACK = 'The syntax check passed. Stopping here.'
FINISH = 'The rebuilt greeting passed its check.'
SOURCE = '#!/bin/sh\nprintf "Hello %s\\n" "$1"\n'
SYNTAX = 'sh -n greet.sh && echo syntax-ok'
PACKAGE = 'install -m 755 greet.sh greet && test -x greet && echo package-ok'
CHECK = 'test "$(./greet Ada)" = "Hello Ada" && echo greeting-ok'
PLAN = {
    'goal': 'Ship the greeting command', 'artifact': 'greet', 'inputs': ['greet.sh'],
    'criteria': ['Greet Ada by name'], 'checks': [CHECK],
    'design': 'Use a positional argument',
    'decisions': [{'decision': 'Use POSIX shell', 'why': 'No extra runtime', 'revisit': 'Windows support'}],
    'steps': [
        {'id': 'cli', 'kind': 'feature', 'title': 'Greeting CLI'},
        {'id': 'source', 'kind': 'task', 'parent': 'cli', 'title': 'Check syntax', 'check': SYNTAX},
        {'id': 'package', 'kind': 'task', 'parent': 'cli', 'title': 'Install executable',
         'after': ['source'], 'check': PACKAGE},
    ],
}
STATUS = ('aw_progress', {'op': 'status'})


def text(message):
    content = message['content']
    return content if isinstance(content, str) else ''.join(part.get('text', '') for part in content)


def journey(project):
    """Yield one model response at a time; advance only on Pi's next request."""
    messages = yield
    assert any(m['role'] == 'user' and PROMPT in text(m) for m in messages), messages[-1]
    planned = json.loads((yield 'aw_plan', PLAN))
    # Pi's native codemode tool is inactive in this session.
    inspection = json.loads((yield 'aw_inspect', {'include': ['verification']}))
    assert set(inspection) == {'verification'} and inspection['verification']['run'] == planned['run'], inspection
    yield 'write', {'path': 'greet.sh', 'content': SOURCE}
    result = yield 'bash', {'command': SYNTAX}
    assert 'syntax-ok' in result and not (project / 'greet').exists(), result

    # A genuine stop, not a tool call. No keyboard input until the final response.
    messages = yield HAND_BACK
    assert any(m['role'] == 'assistant' and m.get('content') and HAND_BACK in text(m) for m in messages)
    state = json.loads((yield STATUS))
    steps = {step['id']: step['state'] for step in state['steps']}
    assert steps['source'] == 'done' and steps['package'] == 'ready' and not state['passed'], state
    result = yield 'bash', {'command': PACKAGE}
    assert 'package-ok' in result, result
    state = json.loads((yield STATUS))
    assert all(step['state'] == 'done' for step in state['steps']) and not state['passed'], state
    assert state['phase'] != 'Proven', state

    for attempt in range(2):
        if attempt:
            result = yield 'bash', {'command': "printf '\\n# rebuilt\\n' >> greet && echo changed-ok"}
            assert 'changed-ok' in result and (project / 'greet').read_text().endswith('# rebuilt\n'), result
            state = json.loads((yield STATUS))
            assert state['phase'] == 'Build' and not state['passed'], state
        result = yield 'bash', {'command': CHECK}
        assert 'greeting-ok' in result, result
        state = json.loads((yield STATUS))
        assert state['phase'] == 'Proven' and state['passed'] == [0], state
    swarm = json.loads((yield 'aw_swarm', {'op':'start','size':'small','limit':2,'jobs':[
        {'name':'Inspect','role':'reviewer','task':'Check greeting output'}]}))
    assert swarm['active']==0 and swarm['limit']==2, swarm
    yield FINISH
    raise AssertionError('Unexpected model request after proof')


class Provider(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *args):
        pass

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        messages = request['messages']
        server = self.server
        if server.pending:
            result = next((m for m in reversed(messages) if m.get('tool_call_id') == server.pending), None)
            assert result and result['role'] == 'tool', messages[-1]
            reply = server.script.send(text(result))
        else:
            reply = server.script.send(messages)
        delta = {'role': 'assistant'}
        if isinstance(reply, str):
            server.pending = None
            delta['content'] = reply
        else:
            name, args = reply
            assert any(t['function']['name'] == name for t in request['tools']), name
            server.calls += 1
            server.pending = f'call_journey_{server.calls}'
            delta['tool_calls'] = [{'index': 0, 'type': 'function', 'id': server.pending,
                                    'function': {'name': name, 'arguments': json.dumps(args)}}]
        chunk = {'id': 'journey', 'object': 'chat.completion.chunk', 'created': 1, 'model': 'fixture',
                 'choices': [{'index': 0, 'delta': delta, 'finish_reason': 'tool_calls' if server.pending else 'stop'}]}
        body=b'data: ' + json.dumps(chunk).encode() + b'\n\ndata: [DONE]\n\n'
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Content-Length',str(len(body)))
        self.send_header('Connection','close')
        self.end_headers()
        self.wfile.write(body)


class TrialServer(HTTPServer):
    pending = None
    calls = 0

    def handle_error(self, request, client_address):
        # HTTPServer otherwise prints script assertions and keeps serving.
        raise


def interact(master, server, scenario, startup):
    def expect(*labels):
        # Only accept fresh terminal output, never matches from a previous command.
        deadline = time.monotonic() + 20
        data = b''
        visible = ''
        while time.monotonic() < deadline:
            ready, _, _ = select.select([master, server], [], [], max(0, deadline - time.monotonic()))
            if server in ready:
                server.handle_request()
            if master in ready:
                data = (data + os.read(master, 65536))[-131072:]
                visible = re.sub(rb'\x1b\[[0-?]*[ -/]*[@-~]', b'', data).decode(errors='replace')
                if all(label in visible for label in labels):
                    return
        raise AssertionError(f'Missing {labels} after {server.calls} tool calls: {visible[-4000:]}')

    def enter(line):
        os.write(master, line.encode())
        expect(line)
        os.write(master, b'\r')

    if startup:
        expect(*startup)
    scenario(enter, expect, lambda keys: os.write(master, keys))


def delivery(enter, expect, _press):
    enter(PROMPT)
    expect(FINISH)
    enter('/aw-status')
    expect('Proven','Swarm small','0/2 active')
    enter('/aw-records')
    expect('PRD', PLAN['goal'], 'TRD', PLAN['design'], 'ADR', PLAN['decisions'][0]['decision'])


def configure(root, server, *, efficiency_base=None):
    home, runtime, project = root / 'home', root / 'runtime', root / 'project'
    agent = home / '.pi/agent'
    (agent / 'extensions').mkdir(parents=True)
    project.mkdir()
    env = dict(HOME=str(home), PATH=os.environ['PATH'], LANG='C.UTF-8', TERM='xterm-256color', AW_MODE='project',
               TMPDIR=str(root), XDG_STATE_HOME=str(root / 'state'), PI_CODING_AGENT_DIR=str(agent),
               PI_WORKFLOW_LANES=str(root / 'lanes'), PI_OFFLINE='1', JITI_FS_CACHE='false')
    binary = Path(os.environ['AW_BINARY']).resolve(strict=True)
    source = ['--planning', os.environ['AW_ROLES_BASE']] if 'AW_ROLES_BASE' in os.environ else [BASE]
    efficiency_base = efficiency_base or os.environ.get('AW_EFFICIENCY_BASE')
    if efficiency_base:
        source = ['--codemode', efficiency_base]
    subprocess.run(['node', STAGE, *source, binary, runtime], env=env, cwd=root, check=True, timeout=15)
    entry = json.dumps(str(runtime / 'extension.mjs'))
    (agent / 'extensions/workflow.js').write_text(f'export {{ default }} from {entry};\n')
    (agent / 'settings.json').write_text(json.dumps({
        'quietStartup': True, 'retry': {'enabled': False}, 'compaction': {'enabled': False},
        'defaultProvider': 'fixture', 'defaultModel': 'fixture', 'defaultThinkingLevel': 'off',
    }))
    (agent / 'models.json').write_text(json.dumps({'providers': {'fixture': {
        'api': 'openai-completions', 'api' + 'Key': 'local-only', 'models': [{'id': 'fixture'}],
        'baseUrl': f'http://127.0.0.1:{server.server_port}/v1',
    }}}))
    args = [PI, '--agent-dir', agent, '--offline', '--no-mcp', '--no-context-files', '--no-skills',
            '--approve', '--provider', 'fixture', '--model', 'fixture', '--thinking', 'off']
    return args, project, env


def session(args, project, env, server, scenario, *, startup=('Waterfall', '/aw-enable: ON', '/aw-trust: Not set')):
    master, slave = pty.openpty()
    try:
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 64, 160, 0, 0))
        with subprocess.Popen(args, cwd=project, env=env, stdin=slave, stdout=slave, stderr=slave,
                              start_new_session=True) as pi:
            try:
                interact(master, server, scenario, startup)
            finally:
                pi.terminate()
                try:
                    pi.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    pi.kill()
    finally:
        os.close(slave)
        os.close(master)


def run(root, server, script=journey, scenario=delivery, setup=None):
    args, project, env = configure(root, server)
    if setup:
        setup(root,env)
    server.script = script(project)
    next(server.script)
    session(args, project, env, server, scenario)
    output = subprocess.check_output(['./greet', 'Lin'], cwd=project, env=env, timeout=3)
    assert output == b'Hello Lin\n', output
    if scenario is delivery:
        print('Pi PTY: one prompt; syntax passed, stop continued into packaging; exact check Proven, '
              'artifact drift Build, recheck Proven; Waterfall widget, /aw-status and PRD/TRD/ADR visible.')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='aw-journey-') as tmp, TrialServer(('127.0.0.1', 0), Provider) as fixture:
        run(Path(tmp).resolve(), fixture)
