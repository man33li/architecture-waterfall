"""Real Pi, normal extension discovery, disposable projects and loopback provider."""
import json
from pathlib import Path
import subprocess
import tempfile
import threading
import time
from worker_trial import Fixture, Provider, RPC, ThreadingHTTPServer, configure, text


class Session(Fixture):
    active = False
    accept = False

    def select(self, event):
        assert 'Waterfall project authorization' in event['title'] and 'Python' in event['title']
        if not self.accept:
            return {'cancelled': True}
        return {'value': next(v for v in event['options'] if 'Waterfall + Trusted Development' in v)}

    def answer(self, req):
        tools = {item['function']['name'] for item in req['tools']}
        assert {'write', 'bash', 'subagent', 'codemode'} <= tools, tools
        system = '\n'.join(text(m) for m in req['messages'] if m['role'] == 'system')
        assert ('Efficiency by design.' in system) == self.active
        if self.active:
            assert {'aw_plan', 'aw_inspect', 'aw_work', 'builder_policy'} <= tools
        else:
            assert not any(name.startswith(('aw_', 'builder_')) for name in tools), tools
            assert 'prepare_builder_lane' not in tools
            assert 'Project-only note' not in json.dumps(req['messages'])
        if self.pending:
            call, self.pending = self.pending, None
            return call


def enable(rpc, accept):
    rpc.fixture.accept = accept
    rpc.send(type='prompt', id='enable', message='/aw-enable')
    deadline = time.monotonic() + 15
    while True:
        event = rpc.receive(deadline, 'enable')
        if event.get('method') == 'notify':
            assert ('Workspace saved: Trusted Development' if accept else 'access unchanged') in event['message'], event
            rpc.fixture.active = accept
            return


def run():
    with tempfile.TemporaryDirectory(prefix='aw-selection-') as tmp, ThreadingHTTPServer(('127.0.0.1', 0), Provider) as server:
        root = Path(tmp)
        cmd, repo, _, env = configure(root, server.server_port)
        del env['AW_MODE']
        settings = Path(env['PI_CODING_AGENT_DIR'])/'settings.json'
        settings.write_text(json.dumps({**json.loads(settings.read_text()), 'defaultTools': ['+codemode']}))
        (repo/'app.py').write_text('print(1)')
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            for case in ['first', 'override', 'remembered', 'replacement']:
                current = dict(env)
                if case == 'override':
                    current['AW_MODE'] = 'ordinary'
                if case == 'replacement':
                    repo.rename(root/'prior')
                    repo.mkdir()
                    (repo/'app.py').write_text('print(1)')
                server.fixture = Session()
                server.fixture.active = case == 'remembered'
                with subprocess.Popen(cmd, env=current, cwd=repo, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
                    rpc = RPC(proc, server.fixture, repo)
                    try:
                        if case == 'first':
                            result = rpc.tool('codemode', code='return [\"aw_inspect\" in tools,\"read\" in tools]')
                            assert json.loads(result.split('Output:', 1)[1]) == [False, True], result
                            rpc.tool('write', path='homework', content='answer')
                            assert (repo/'homework').read_text() == 'answer'
                            assert not (root/'state/architecture-waterfall').exists()
                            enable(rpc, False)
                            rpc.tool('read', path='homework')
                            enable(rpc, True)
                            rpc.tool('aw_remember', key='app.note', fact='Project-only note', why='Test', revisit='Change', files=['app.py'])
                        if server.fixture.active:
                            result = rpc.tool('codemode', code='return (await tools.aw_inspect({include:[\"plans\"]})).plans')
                            assert json.loads(result.split('Output:', 1)[1]) == [], result
                            scope = json.loads(rpc.tool('aw_work', op='scope'))
                            assert any(c['id'] == 'python-app' for c in scope['commands']), scope
                            notes = json.loads(rpc.tool('aw_inspect', include=['memory']))['memory']['notes']
                            assert any(n['key'] == 'app.note' for n in notes)
                        else:
                            rpc.tool('write', path='report.txt', content=case)
                            assert (repo/'report.txt').read_text() == case
                    finally:
                        proc.stdin.close()
                        proc.wait(timeout=8)
        finally:
            server.shutdown()
            thread.join()
    print('Pi: everyday tools, no project state, cancel, single enable, ordinary override, remembered choice and checkout replacement passed.')


if __name__ == '__main__':
    run()
