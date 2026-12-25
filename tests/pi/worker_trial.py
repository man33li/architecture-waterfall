#!/usr/bin/env python3
"""AW_BINARY=/absolute/path/to/aw python3 worker_trial.py (Linux, managed Pi).

Two real native Pi children pause at the loopback provider after writing their
private copies. Only the disposable RPC client may release them, after checking
that a third, otherwise approved, writer was refused.
"""
import ctypes
import itertools
import json
import os
from pathlib import Path
import queue
import re
import signal
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


AGENT = Path.home() / '.pi/agent'
BASE = Path.home() / '.local/share/pi-architecture-waterfall/releases/standing-delegation-v1'
STAGE = Path(__file__).resolve().parents[2] / 'scripts/pi/stage.mjs'
PACKAGE = AGENT / 'npm/node_modules/pi-subagents'
SHARED = 'src/price-rule.txt'
RULE = 'round once after summing\n'
EXTRA = 'src/alpha-only.txt'
OUTPUTS = {'alpha': ('src/left.txt', 'left-proposal'), 'bravo': ('src/right.txt', 'right-proposal')}
SIGNALS = 'Waterfall shared lane signals'


def require(ok, reason):
    if not ok:
        raise AssertionError(reason)


def text(message):
    content = message.get('content') or ''
    if isinstance(content, list):
        return ''.join(part.get('text', '') for part in content)
    return content


class Fixture:
    def __init__(self):
        self.events = queue.Queue()
        self.pending = None
        self.release = threading.Event()
        self.held = {worker: threading.Event() for worker in OUTPUTS}
        self.reviewed = False
        self.ids = itertools.count()

    def answer(self, request):
        messages = request['messages']
        tools = {t['function']['name'] for t in request.get('tools', [])}
        if 'builder_write' not in tools:
            if 'aw_plan' not in tools and getattr(self, 'expected', None):
                require('read' in tools and not tools.intersection({'write','bash','edit'}),'unexpected reviewer tools')
                self.reviewed = True
                self.events.put({'type':'reviewed'})
                return None
            # Ignore unsolicited native completion notices, even if a notice
            # arrives just before our next RPC follow-up is delivered.
            pending = self.pending
            if pending and any(m['role'] == 'user' and pending[0] in text(m) for m in messages):
                self.pending = None
                return pending
            return None

        require(tools == {'builder_read', 'builder_write', 'builder_test','aw_work'}, 'expanded builder tool profile')
        worker, = [name for name in OUTPUTS if any(
            m['role'] == 'user' and f'trial-child:{name}:' in text(m) for m in messages)]
        path, proposal = OUTPUTS[worker]
        last = messages[-1]
        if last['role'] == 'user':
            # Examine the first request in memory only. Neither task nor lane
            # scope alone counts as a shared observation. Never log a prompt.
            other = 'bravo' if worker == 'alpha' else 'alpha'
            forbidden = [*OUTPUTS[other], f'{other}-brief-canary', RULE.strip()]
            if worker == 'bravo':
                forbidden += [EXTRA, 'alpha-only-canary']
            for msg in messages:
                body = text(msg)
                require(not any(item in body for item in forbidden), 'cross-lane disclosure or raw input in prompt')
                require(not re.search(r'\b[0-9a-f]{64}\b', body), 'unexpected private identifier in prompt')
            notes = [text(m) for m in messages if SIGNALS in text(m)]
            if worker == 'alpha':
                require(not notes, 'first builder received an unexpected sibling signal')
            else:
                require(self.held['alpha'].is_set() and not self.release.is_set(), 'sibling was not active')
                require(len(notes) == 1, 'expected exactly one Waterfall coordination message')
                lines = notes[0].split(SIGNALS, 1)[1].splitlines()
                require('untrusted' in lines[0] and len(lines) >= 2, 'missing untrusted signal boundary')
                entries = [json.loads(line) for line in lines[1:] if line.startswith('{')]
                require(len(entries) == 1 and set(entries[0]) == {'worker', 'path', 'text'} and
                        entries[0]['worker'] == 'alpha' and entries[0]['path'] == SHARED and
                        entries[0]['text'] == 'check line 1 of this input', 'wrong sibling, path or payload in shared signal')
            return f'read_{worker}', 'builder_read', {'path': SHARED, 'highlight': 1}
        require(last['role'] == 'tool', 'unexpected builder turn')
        if text(last).strip() == RULE.strip():
            return f'write_{worker}', 'builder_write', {'path': path, 'content': proposal + '\n'}
        require(f'Wrote {path};' in text(last), f'{worker} failed to read shared input or write its copy')
        self.held[worker].set()
        self.events.put({'type': 'held'})
        require(self.release.wait(60), 'workers were not released')
        return None


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        fixture = self.server.fixture
        try:
            request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            require(self.path == '/v1/chat/completions', 'unexpected provider route')
            tools = {t['function']['name'] for t in request.get('tools', [])}
            if 'builder_write' in tools:
                complex_task = any('trial-child:bravo:' in text(m) for m in request['messages'])
                expected = ('claude-opus-5-6','high') if complex_task else ('claude-sonnet-5-6','medium')
            elif 'tester_ui' in tools:
                expected = ('claude-opus-5-6','medium')
            elif 'aw_plan' in tools:
                expected = getattr(fixture,'main_route',('claude-fable-5-2','high'))
            else:
                expected = getattr(fixture,'expected',None)
            actual = (request['model'],request.get('reasoning_effort'))
            require(expected is None or actual==expected, f'provider got {actual}, expected {expected}')
            call = fixture.answer(request)
        except Exception as error:
            fixture.events.put(error)
            call = None
        delta = {'role': 'assistant'}
        if isinstance(call,str):
            delta['content']=call
            call=None
        elif call:
            ident, name, args = call
            delta['tool_calls'] = [dict(index=0, id=ident, type='function',
                                        function=dict(name=name, arguments=json.dumps(args)))]
        else:
            delta['content'] = 'Trial turn complete.'
        chunk = dict(id=f'fixture-{next(fixture.ids)}', object='chat.completion.chunk', created=1, model=request['model'],
                     choices=[dict(index=0, delta=delta, finish_reason='tool_calls' if call else 'stop')])
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        try:
            self.wfile.write(b'data: ' + json.dumps(chunk).encode() + b'\n\ndata: [DONE]\n\n')
        except (BrokenPipeError, ConnectionResetError):
            pass  # RPC teardown can close a paused child's request.


class RPC:
    def __init__(self, proc, fixture, repo):
        self.proc, self.fixture, self.repo = proc, fixture, repo
        self.approved = False
        self.ids = itertools.count()
        threading.Thread(target=self.collect, daemon=True).start()

    def collect(self):
        for line in self.proc.stdout:
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if event['type'] in ('response', 'agent_settled', 'extension_ui_request', 'message_end'):
                self.fixture.events.put(event)
        self.fixture.events.put(RuntimeError('Pi RPC closed unexpectedly'))

    def send(self, **payload):
        self.proc.stdin.write(json.dumps(payload) + '\n')
        self.proc.stdin.flush()

    def receive(self, deadline, label, approving=False, poll_files=False):
        remaining = deadline - time.monotonic()
        require(remaining > 0, f'timed out waiting for {label}')
        try:
            event = self.fixture.events.get(timeout=min(remaining, 0.1) if poll_files else remaining)
        except queue.Empty:
            return {}
        if isinstance(event, Exception):
            raise event
        if event['type'] == 'response' and not event['success']:
            raise AssertionError(f"RPC rejected {label}: {event.get('error')}")
        if event['type'] == 'extension_ui_request' and event['method'] == 'select':
            reply = self.fixture.select(event)
            self.send(type='extension_ui_response', id=event['id'], **reply)
        if event['type'] == 'extension_ui_request' and event['method'] == 'confirm':
            require(approving and not self.approved and str(self.repo) in event['message'] and
                    'src/' in event['message'] and 'no host HOME' in event['message'], 'unexpected approval')
            self.approved = True
            self.send(type='extension_ui_response', id=event['id'], confirmed=True)
        return event

    def tool(self, name, /, *, expected_error=None, **args):
        ident = f'call_trial_{next(self.ids):03d}'
        self.fixture.pending = (ident, name, args)
        self.send(type='prompt', id=ident, message=ident, streamingBehavior='followUp')
        deadline = time.monotonic() + 25
        result = None
        while True:
            event = self.receive(deadline, name, approving=name == 'builder_policy')
            if event.get('type') == 'message_end':
                msg = event['message']
                if msg['role'] == 'toolResult' and msg['toolCallId'] == ident:
                    result = text(msg)
                    require(msg['toolName'] == name, 'wrong tool result')
                    if expected_error:
                        require(msg['isError'] and expected_error in result.lower(),
                                f'{name} expected refusal for {expected_error}: {result[:200]}')
                    else:
                        require(not msg['isError'], f'{name} failed: {result[:300]}')
            if event.get('type') == 'agent_settled' and result is not None:
                return result

    def launch(self, worker, inputs, output, *, conflict=False):
        profile = 'workflow-complex-builder' if worker in ('bravo', 'delta') else 'workflow-builder'
        self.tool('subagent', agent=profile, context='fresh', task=f'trial-child:{worker}: {worker}-brief-canary',
                  options={'builderLane': dict(id=worker, files=inputs, write=[output])},
                  expected_error='conflict' if conflict else None, **{'async': True})
        if not conflict:
            deadline = time.monotonic() + 20
            while not self.fixture.held[worker].is_set():
                self.receive(deadline, f'{worker} private write')


def exercise(rpc, lanes):
    repo = rpc.repo
    rpc.tool('builder_policy', action='request', write=['src/'])
    require(rpc.approved, 'missing native approval')
    rpc.tool('subagent', agent='workflow-builder', context='fork', task='Do not share the parent session',
             options={'builderLane': dict(id='alpha', files=[SHARED], write=[OUTPUTS['alpha'][0]])},
             expected_error='fresh context', **{'async': True})
    require(not (lanes / 'alpha').exists(), 'fork request consumed a lane before authorization')
    alternate = 'src/third.txt'
    (repo / alternate).write_text('unchanged\n')
    rpc.tool('aw_plan', goal='Calculate combined totals', artifact='', design='Compute sums in integer units',
             inputs=[SHARED], criteria=['Correct total'], checks=[''],
             contracts=[dict(id='sum.rounding', rule='Round only the combined total', files=[SHARED, alternate])])
    for worker, (path, _) in OUTPUTS.items():
        rpc.launch(worker, [SHARED, EXTRA] if worker == 'alpha' else [SHARED], path)
    rpc.launch('charlie', [], SHARED, conflict=True)
    require(not (lanes / 'charlie/dispatched').exists(), 'conflicting writer was dispatched')
    rpc.launch('delta', [], alternate, conflict=True)
    require(not (lanes / 'delta/dispatched').exists(), 'different path bypassed the business contract')
    rpc.tool('write', path=alternate, content='incompatible', expected_error='conflict')
    require((repo / alternate).read_text() == 'unchanged\n', 'main wrote across a business claim')
    for worker, (path, proposal) in OUTPUTS.items():
        lane = lanes / worker
        require((lane / 'copy' / path).read_text() == proposal + '\n', 'missing private edit')
        require(not (lane / 'retired').exists() and not (lane / 'native-retired').exists(), 'premature retirement')
        require((repo / path).read_text() == 'original\n', 'private edit escaped its lane')
    require((repo / SHARED).read_text() == RULE, 'shared input changed during concurrent reads')
    print(f'Parallel private writes; Bravo received only Alpha’s Waterfall signal for {SHARED}; writer rejected.', flush=True)

    rpc.fixture.release.set()
    deadline = time.monotonic() + 25
    for worker in OUTPUTS:
        lane = lanes / worker
        while not (lane / 'native-retired').is_file():
            rpc.receive(deadline, f'{worker} native retirement', poll_files=True)
        require((lane / 'native-retired').read_bytes() == (lane / 'dispatched').read_bytes() and
                (lane / 'retired').read_bytes() == (lane / 'child-session').read_bytes(), 'invalid retirement receipt')

    rpc.fixture.expected=('claude-fable-5-2','high')
    rpc.tool('subagent', agent='sol',task='Review the contract independently',**{'async':True})
    deadline = time.monotonic() + 25
    while not rpc.fixture.reviewed:
        rpc.receive(deadline, 'review by a model other than the two builders')
    edits = {}
    for worker, (path, _) in OUTPUTS.items():
        report = json.loads(rpc.tool('builder_handoff', id=worker))
        require(report['sourceDrift'] == [] and report['changed'] == [path], 'drifted or unscoped proposal')
        change, = report['changes']
        diff = re.search(r'\n-original\n\+([^\n]+)\n\Z', change['diff'])
        require(change['path'] == path and diff, 'unexpected diff')
        edits[path] = diff[1] + '\n'
    for path, content in edits.items():
        rpc.tool('write', path=path, content=content)
    require(all((repo / path).read_text() == proposal + '\n' for path, proposal in OUTPUTS.values()),
            'main did not integrate both handoffs')
    # The same write that conflicted must now be possible. Re-inspecting the
    # original proposal must flag both its changed target and its stale input.
    revised = 'round each line before summing\n'
    rpc.tool('write', path=SHARED, content=revised)
    stale = rpc.tool('builder_handoff', id='alpha', expected_error='source drift')
    require(SHARED in stale and OUTPUTS['alpha'][0] in stale and (repo / SHARED).read_text() == revised,
            'stale shared input not reported or overwritten')
    print('Native retirement, main integration, released shared write and stale handoff detection passed.')


def configure(root, port):
    home, repo, lanes, runtime = [root / p for p in ('home', 'project', 'lanes', 'runtime')]
    agent = home / '.pi/agent'
    for directory in (agent / 'extensions', agent / 'agents', agent / 'sessions', agent / 'npm/node_modules',
                      repo / 'src', lanes, root / 'runs', root / 'state', root / 'tmp'):
        directory.mkdir(mode=0o700, parents=True)
    env = dict(PATH='/usr/bin:/bin', LC_ALL='C.UTF-8', HOME=str(home), TMPDIR=str(root / 'tmp'), AW_MODE='project',
               XDG_STATE_HOME=str(root / 'state'), PI_CODING_AGENT_DIR=str(agent), PI_OFFLINE='1',
               PI_WORKFLOW_LANES=str(lanes), PI_SUBAGENTS_TEMP_ROOT=str(root / 'runs'))
    source = (['--upgrade', os.environ['AW_DESIGN_BASE']] if 'AW_DESIGN_BASE' in os.environ
              else [BASE, Path(os.environ['AW_BINARY']).resolve(strict=True)])
    if 'AW_ROLES_BASE' in os.environ:
        source = ['--planning', os.environ['AW_ROLES_BASE'], Path(os.environ['AW_BINARY']).resolve(strict=True)]
    if 'AW_EFFICIENCY_BASE' in os.environ:
        source = ['--codemode', os.environ['AW_EFFICIENCY_BASE'], Path(os.environ['AW_BINARY']).resolve(strict=True)]
    subprocess.run(['node', STAGE, *source, runtime], env=env, cwd=root, check=True, timeout=20)
    (agent / 'npm/node_modules/pi-subagents').symlink_to(PACKAGE, target_is_directory=True)
    for name, module in [('aw', runtime / 'extension.mjs'), ('subagents', PACKAGE / 'bundle/index.js')]:
        (agent / f'extensions/{name}.js').write_text(f'export {{default}} from {json.dumps(str(module))};')
    for name in ('workflow-builder','workflow-complex-builder','workflow-critic','workflow-tester','astra','sol','terra','luna'):
        file = f'{name}.md'
        src = runtime/'profiles'/file if name in ('workflow-complex-builder','workflow-critic') else AGENT/'agents'/file
        profile, count = re.subn(r'^model: [^/]+/', 'model: fixture/', src.read_text(), flags=re.M)
        require(count == 1, 'could not isolate agent model')
        (agent/'agents'/file).write_text(profile)
    subprocess.run(['node',STAGE.with_name('profiles.mjs'),agent/'agents',root/'upgraded'],env=env,check=True)
    for updated in (root/'upgraded').glob('*.md'):
        updated.replace(agent/'agents'/updated.name)
    (agent / 'extensions/subagent').mkdir()
    (agent / 'extensions/subagent/config.json').write_text(json.dumps({'defaultSubagentContext': 'fork'}))
    (agent / 'settings.json').write_text(json.dumps({'compaction': {'enabled': False}, 'defaultThinkingLevel': 'high',
        'defaultProvider':'fixture','defaultModel':'claude-fable-5-2'}))
    models = [dict(id=name,reasoning=True,input=['text','image'],compat={'supportsReasoningEffort':True},
                   thinkingLevelMap={'xhigh':'xhigh'})
              for name in ['claude-fable-5-2','claude-opus-5-6','claude-sonnet-5-6','claude-haiku-5-5']]
    provider = dict(api='openai-completions', baseUrl=f'http://127.0.0.1:{port}/v1',
                    models=[{'id': 'fixture'},*models])
    provider['apiKey'] = 'loopback-only'
    (agent / 'models.json').write_text(json.dumps({'providers': {'fixture': provider}}))
    (repo / SHARED).write_text(RULE)
    (repo / EXTRA).write_text('alpha-only-canary\n')
    for path, _ in OUTPUTS.values():
        (repo / path).write_text('original\n')
    cmd = [AGENT / 'bin/pi', '--agent-dir', agent, '--offline', '--no-mcp', '--no-skills', '--approve',
           '--mode', 'rpc']
    return cmd, repo, lanes, env


def reap_detached():
    # The standalone trial is a Linux child subreaper. After Pi exits even
    # setsid() runners are our children; never match unrelated user processes.
    children = Path('/proc/thread-self/children')
    while pids := children.read_text().split():
        for pid in map(int, pids):
            os.kill(pid, signal.SIGKILL)
            os.waitpid(pid, 0)


def main(fixture=Fixture, scenario=exercise, prepare=None, restart=None):
    if ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0):  # PR_SET_CHILD_SUBREAPER
        raise OSError(ctypes.get_errno(), 'cannot supervise detached Pi runners')
    with tempfile.TemporaryDirectory(prefix='aw-workers-', dir='/tmp') as tmp, \
            ThreadingHTTPServer(('127.0.0.1', 0), Provider) as server:
        server.fixture = fixture()
        cmd, repo, lanes, env = configure(Path(tmp), server.server_port)
        if prepare:
            prepare(Path(tmp), repo, env, server.fixture)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            for exercise_session in ([scenario,restart] if restart else [scenario]):
                if exercise_session is restart:
                    server.fixture=fixture()
                proc = subprocess.Popen(cmd, env=env, cwd=repo, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        text=True, start_new_session=True)
                try:
                    exercise_session(RPC(proc, server.fixture, repo), lanes)
                finally:
                    server.fixture.release.set()
                    proc.stdin.close()
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()
        finally:
            reap_detached()
            server.shutdown()
            thread.join()


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    main()
