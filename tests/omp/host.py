"""Real OMP 19.8.11 in a disposable home. Only the chat provider is scripted."""
from contextlib import ExitStack, contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from itertools import count
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import tempfile
import threading
import time


REPO = Path(__file__).resolve().parents[2]
MODEL = 'fixture/fixture'
ROLES = 'architect scout researcher builder complex-builder reviewer tester critic'.split()


def call(name, args, id=None):
    return {'id': id, 'function': {'name': name, 'arguments': json.dumps(args)}}


def text(message):
    return {'content': message}


def content(message):
    """Read an OpenAI message or OMP tool_execution_end event."""
    value = message.get('result', message)
    if isinstance(value, dict):
        value = value.get('content') or ''
    return value if isinstance(value, str) else ''.join(part.get('text', '') for part in value)


class Provider(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *args):
        pass

    def do_POST(self):
        host = self.server.host
        try:
            assert self.path == '/v1/chat/completions', self.path
            req = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            assert req['stream'] and req['model'] in host.models, req['model']
            n = next(host.sequence)
            # Native task dispatch also issues a title-only side request, even with --no-title.
            if not req.get('tools') and 'What is 17 times 23?' in content(req['messages'][0]):
                reply = text('391')  # OMP probes the effort ladder separately from model turns.
            elif not req.get('tools') and 'Label the delegated work' in content(req['messages'][0]):
                reply = text('<title>Inspect the fixture</title>')
            else:
                host.requests.append(req)
                reply = host.respond(req)
            if 'function' in reply:
                name = reply['function']['name']
                assert any(t['function']['name'] == name for t in req['tools']), f'Unadvertised tool: {name}'
                tool = dict(reply, index=0, type='function', id=reply['id'] or f'call_fixture_{n}')
                reply = {'tool_calls': [tool]}
            finish = 'tool_calls' if 'tool_calls' in reply else 'stop'
            frame = {'object': 'chat.completion.chunk', 'created': 1, 'id': f'chatcmpl-{n}', 'model': req['model']}
            body = bytearray()
            for delta, reason in [(dict(reply, role='assistant'), None), ({}, finish)]:
                frame['choices'] = [{'index': 0, 'delta': delta, 'finish_reason': reason}]
                body.extend(f'data: {json.dumps(frame)}\n\n'.encode())
            body.extend(b'data: [DONE]\n\n')
        except Exception as error:
            host.failures.append(error)
            self.send_error(400, 'Script failed')
            return
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Host:
    def __init__(self, respond, answer=None, configured=False):
        self.respond, self.answer = respond, answer
        self.configured = configured
        self.models = ['fixture','gpt-6.3-astra','gpt-6.2-sol','gpt-6-luna','gpt-6.1-terra']
        self.model_flags = ['--model', MODEL, '--thinking', 'off']
        self.requests, self.failures = [], []
        self.sequence = count(1)

    def __enter__(self):
        with ExitStack() as resources:
            self.tmp = Path(resources.enter_context(tempfile.TemporaryDirectory(prefix='aw-omp-', dir='/tmp'))).resolve()
            self.home, self.root, self.package = self.tmp / 'home', self.tmp / 'app', self.tmp / 'package'
            self.root.mkdir()
            agent = self.home / '.omp/agent'
            agent.mkdir(parents=True)
            # Never inherit credentials, proxy routes, live sessions or settings. Block non-loopback HTTP.
            self.env = dict(PATH=os.environ['PATH'], HOME=str(self.home), TMPDIR=str(self.tmp),
                            LANG='C.UTF-8', TERM='xterm-256color', SHELL='/bin/bash', OTEL_SDK_DISABLED='true',
                            HTTP_PROXY='http://127.0.0.1:1', HTTPS_PROXY='http://127.0.0.1:1', NO_PROXY='127.0.0.1')
            for key in ('CONFIG_HOME', 'CACHE_HOME', 'DATA_HOME', 'STATE_HOME', 'RUNTIME_DIR'):
                path = self.tmp / key.lower()
                path.mkdir(mode=0o700)
                self.env['XDG_' + key] = str(path)
            subprocess.run(['node', 'scripts/omp/stage.mjs', os.environ['AW_BINARY'], self.package, self.root],
                           cwd=REPO, env=self.env, timeout=10, check=True, stdout=subprocess.DEVNULL)
            server = resources.enter_context(ThreadingHTTPServer(('127.0.0.1', 0), Provider))
            server.host = self
            provider = {'api': 'openai-completions', 'auth': 'none',
                        'baseUrl': f'http://127.0.0.1:{server.server_port}/v1',
                        'models': [{'id': model, 'name': 'Fixture' if model=='fixture' else model,
                                    'input':['text'],'contextWindow':128000,'maxTokens':8192,
                                    **({'reasoning':False} if model=='fixture' else {
                                        'reasoning':True,'compat':{'supportsReasoningEffort':True},
                                        'thinking':{'mode':'effort','efforts':['low','medium','high','xhigh']}})}
                                    for model in self.models]}
            (agent / 'models.yml').write_text(json.dumps({'providers': {'fixture': provider}}))
            (agent / 'config.yml').write_text(json.dumps({
                'extensions': [str(self.package)] if self.configured else [],
                'startup': {'quiet': True, 'setupWizard': False, 'checkUpdate': False},
                'composer': {'predictions': False}, 'tui': {'motion': 'none'},
                'compaction': {'keepRecentTokens': 128, 'methodOrder': ['soft']},
                'retry': {'enabled': False, 'modelFallback': False},
                'disabledProviders': ['ollama', 'llama.cpp', 'lm-studio'],
                'tools': {'format': 'native', 'intentTracing': False},
                'todo': {'reminders': False, 'midRunNudges': 'off',
                         'backend': 'architecture-waterfall' if self.configured else 'native'},
                'async': {'widgets': False}, 'memories': {'enabled': False},
                'modelRoles': {'default':MODEL},
                'task': {'capEffortAtParent':False,'agentModelOverrides': {'aw-' + role: MODEL for role in ROLES},
                         'isolation': {'enabled': True, 'apply': False}},
            }))
            threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
            resources.callback(server.shutdown)
            self.resources = resources.pop_all()
        return self

    def check(self):
        if self.failures:
            raise self.failures[0]

    def __exit__(self, exc_type, exc, tb):
        self.resources.close()
        self.check()

    @contextmanager
    def process(self, *flags, root=None, **stdio):
        cmd = ['omp', '--offline', *self.model_flags, '--no-title', '--no-prewalk',
               '--no-lsp', '--no-skills', '--no-rules', '--no-context-files',
               *([] if self.configured else ['--no-extensions','--extension',self.package]), *flags]
        with subprocess.Popen(cmd, cwd=root or self.root, env=self.env, start_new_session=True, **stdio) as proc:
            try:
                yield proc
                proc.communicate(timeout=5)  # Close RPC stdin and drain through session persistence.
                self.check()
                assert proc.returncode == 0, f'OMP exited {proc.returncode}'
            finally:
                if proc.poll() is None:
                    os.killpg(proc.pid, signal.SIGKILL)

    @contextmanager
    def rpc(self, session=None, no_ui=False, root=None, flags=()):
        args = ['--mode', 'rpc-ui', *flags]
        if no_ui:
            args.append('--no-ui')
        if session is not None:
            args.extend(['--resume', session])
        with self.process(*args, root=root, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
            rpc = RPC(self, proc)
            rpc.wait(lambda e: e['type'] == 'ready')
            rpc.send('set_subagent_subscription', level='events')
            yield rpc


class RPC:
    def __init__(self, host, proc):
        self.host, self.proc = host, proc
        self.events, self.pending = [], bytearray()
        self.ids = count(1)

    @property
    def session(self):
        return Path(self.send('get_state')['data']['sessionFile'])

    def _write(self, frame):
        self.proc.stdin.write((json.dumps(frame) + '\n').encode())
        self.proc.stdin.flush()

    def _until(self, predicate, deadline):
        while True:
            self.host.check()
            while (end := self.pending.find(b'\n')) < 0:
                left = deadline - time.monotonic()
                if left <= 0 or not select.select([self.proc.stdout], [], [], left)[0]:
                    raise TimeoutError(f'OMP RPC stalled: {str(self.events[-1:])[-1500:]}')
                data = os.read(self.proc.stdout.fileno(), 65536)
                if not data:
                    raise EOFError(f'OMP exited early: {str(self.events[-1:])[-1500:]}')
                self.pending.extend(data)
            event = json.loads(self.pending[:end])
            del self.pending[:end + 1]
            self.events.append(event)
            kind = event['type']
            if kind in ('extension_error', 'rpc_frame_error') or (kind == 'response' and not event['success']):
                raise AssertionError(event)
            if kind == 'extension_ui_request' and event['method'] in ('form', 'ask', 'select', 'confirm', 'input', 'editor'):
                assert self.host.answer, event
                self._write(dict(self.host.answer(event), type='extension_ui_response', id=event['id']))
            if predicate(event):
                return event

    def wait(self, predicate, timeout=30):
        for event in self.events:
            if predicate(event):
                return event
        return self._until(predicate, time.monotonic() + timeout)

    def send(self, type, timeout=30, **fields):
        ticket = str(next(self.ids))
        self._write(dict(fields, type=type, id=ticket))
        return self._until(lambda e: e['type'] == 'response' and e.get('id') == ticket, time.monotonic() + timeout)

    def prompt(self, message, timeout=30):
        start = len(self.events)
        deadline = time.monotonic() + timeout
        ack = self.send('prompt', message=message, timeout=timeout)
        if ack.get('data', {}).get('agentInvoked') is not False:
            result = self._until(lambda e: e['type'] == 'prompt_result' and e.get('id') == ack['id'], deadline)
            assert result['status'] == 'completed', result
            # A yield isn't quiescence: native tasks can wake the coordinator again.
            if not result['sessionSettled']:
                self._until(lambda e: e['type'] == 'session_settled', deadline)
        return self.events[start:]
