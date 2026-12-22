"""Run only in a disposable isolated Xvfb lane. No host display or GPU access."""
import json
import re
import subprocess
import threading
import time
import zlib
from pathlib import Path
from worker_trial import AGENT, Fixture, main, require, text

APP = r'''
#include <X11/Xlib.h>
int main(void) {
    Display *d = XOpenDisplay(NULL);
    if (!d) return 2;
    Window win = XCreateSimpleWindow(d, DefaultRootWindow(d), 0, 0, 220, 160, 0, 0, 0xff0000);
    XSelectInput(d, win, ButtonPressMask);
    XMapWindow(d, win);
    XFlush(d);
    for (;;) {
        XEvent e; XNextEvent(d, &e);
        if (e.type == ButtonPress) {
            XSetWindowBackground(d, win, 0x00ff00);
            XClearWindow(d, win);
            XFlush(d);
        }
    }
}
'''


def prepare(root, repo, env, fixture):
    app = repo / 'indicator'
    (repo / 'indicator.c').write_text(APP)
    subprocess.run(['cc', 'indicator.c', '-o', app, '-lX11'], cwd=repo, env=env, check=True, timeout=10)
    agent = Path(env['PI_CODING_AGENT_DIR'])
    env['PI_WORKFLOW_TEST_LANES'] = str(root / 'tester')
    cmd = ['node', root / 'runtime/tester/grant.mjs', 'indicator', repo, app]
    fixture.cwd = Path(json.loads(subprocess.check_output(cmd, env=env, timeout=8))['cwd'])
    profile = (AGENT / 'agents/workflow-tester.md').read_text()
    (agent / 'agents/workflow-tester.md').write_text(re.sub('^model: .*$', 'model: fixture/fixture', profile, flags=re.M))
    config = agent / 'models.json'
    data = json.loads(config.read_text())
    data['providers']['fixture']['models'][0]['input'] = ['text', 'image']
    config.write_text(json.dumps(data))


def color(file):
    png = file.read_bytes()
    i = png.index(b'IDAT')
    pixels = zlib.decompress(png[i+4:i+4+int.from_bytes(png[i-4:i], 'big')])
    assert pixels[10 * 2401] == 0
    start = 10 * 2401 + 1 + 10 * 3
    return pixels[start:start+3].hex()


class Tester(Fixture):
    def __init__(self):
        super().__init__()
        self.complete = threading.Event()
        self.step = 0

    def answer(self, request):
        names = {t['function']['name'] for t in request.get('tools', [])}
        if 'tester_ui' not in names:
            return super().answer(request)
        require(names == {'tester_ui'}, 'tester profile widened')
        messages = request['messages']
        last = text(messages[-1])
        if not self.step:
            require('Candidate criteria:' in last, 'no current tester binding')
        elif self.step == 1:
            require('Launched version' in last, last[:200])
        elif self.step == 2:
            require(color(self.cwd/'screen-2.png') == 'ff0000', 'expected initial red indicator')
        elif self.step == 4:
            require(color(self.cwd/'screen-4.png') == '00ff00', 'expected green after click')
        elif self.step == 5:
            require('stopped' in last, last[:200])
            self.complete.set()
            self.events.put({'type':'observed'})
            return None
        ops = [dict(op='launch'), dict(op='observe'), dict(op='click', x=50, y=80), dict(op='observe'),
               dict(op='reset', observations=[dict(criterion=0, passed=True, evidence='Red before click, green after')])]
        self.step += 1
        return f'action_{self.step}', 'tester_ui', ops[self.step-1]


def exercise(rpc, _lanes):
    rpc.tool('aw_plan', goal='Deliver a clickable indicator', artifact='indicator', inputs=['indicator.c'],
             criteria=['Click changes the indicator from red to green'], design='X11 button events', checks=[''])
    state = json.loads(rpc.tool('aw_progress', op='status'))
    assert not state['passed']
    rpc.tool('subagent', agent='workflow-tester', task='Observe indicator, click and observe again.',
             cwd=str(rpc.fixture.cwd), **{'async':True})
    deadline = time.monotonic()+25
    while not rpc.fixture.complete.is_set():
        rpc.receive(deadline,'non-author UI action')
    state = json.loads(rpc.tool('aw_progress', op='status'))
    assert state['phase']=='Proven' and state['passed']==[0], state
    print('Pi tester: independent grant, actual isolated X11 launch, observed red, clicked, observed green, reset, bound verdict.')


if __name__ == '__main__':
    main(Tester, exercise, prepare)
