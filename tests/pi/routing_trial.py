"""Verify actual model and reasoning in native Pi requests, not just profile contents."""
from pathlib import Path
import json
import re
import subprocess
import time
from worker_trial import AGENT, Fixture, SHARED, main, require, text


class Routing(Fixture):
    observed = None
    legacy = False
    launched = False

    def answer(self, request):
        tools = {t['function']['name'] for t in request.get('tools',[])}
        if self.legacy:
            assert 'aw_plan' not in tools and request['model']=='fixture'
            if 'subagent' in tools:
                if self.launched: return None
                self.launched=True
                return 'legacy-request','subagent',{'agent':'cross-researcher','task':'legacy-control','context':'fresh','async':False}
            assert 'legacy-control' in text(request['messages'][-1])
            self.observed=True
            return None
        if 'aw_plan' in tools: return super().answer(request)
        require('read' in tools and not tools.intersection({'builder_write','write','bash','edit','subagent'}),str(tools))
        self.observed = next(m for m in reversed(request['messages']) if m['role']=='user')
        self.events.put({'type':'observed'})
        return None


def prepare(root,repo,env,fixture):
    agent = Path(env['PI_CODING_AGENT_DIR'])
    for name in ['astra','sol','luna','terra']:
        profile = (AGENT/'agents'/f'{name}.md').read_text()
        (agent/'agents'/f'{name}.md').write_text(re.sub('^model: .*$', 'model: fixture/fixture',profile,flags=re.M))
    (agent/'agents/cross-researcher.md').write_text('---\nname: cross-researcher\ndescription: Legacy\nmodel: fixture/fixture\ntools: read\n---\nLegacy profile.')
    fixture.agent = agent
    fixture.env = env


def exercise(rpc,lanes):
    fx=rpc.fixture
    rpc.tool('subagent',agent='cross-researcher',task='Read only',expected_error='waterfall role')
    rpc.tool('subagent',agent='terra',task='Read only',model='fixture/fixture',expected_error='model selection')
    for name,task,model,effort in [
        ('astra','Plan','gpt-6.3-astra','high'),('luna','Locate','gpt-6-luna','low'),
        ('terra','Cross-check','gpt-6.1-terra','medium'),('terra','[hard] Investigate','gpt-6.2-sol','high'),
        ('workflow-critic','Challenge','gpt-6.2-sol','xhigh'),('sol','Review','gpt-6.2-sol','high'),
        ('sol','[author:sol] Review','gpt-6.3-astra','high')]:
        fx.observed=None
        fx.expected=(model,effort)
        rpc.tool('subagent',agent=name,task=task+' '+SHARED,**{'async':True})
        deadline=time.monotonic()+20
        while not fx.observed: rpc.receive(deadline,name)
        assert task in text(fx.observed),text(fx.observed)[:300]
        print('Pi',name,model,effort,flush=True)
    # No Waterfall loader: retain the native subagent package explicitly.
    fx.expected=None
    fx.legacy=True
    cmd=[AGENT/'bin/pi','--agent-dir',fx.agent,'--offline','--no-mcp','--no-session','--no-extensions',
         '-e',fx.agent/'extensions/subagents.js','--approve','--mode','rpc']
    with subprocess.Popen(cmd,cwd=rpc.repo,env=fx.env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as p:
        p.stdin.write('{"type":"get_commands","id":"commands"}\n');p.stdin.flush()
        for line in p.stdout:
            event=json.loads(line)
            if event.get('id')=='commands':
                assert event['success'] and 'aw-status' not in line and 'subagent' in line
                break
        else: raise AssertionError('No command discovery response')
        fx.observed=False
        p.stdin.write('{"type":"prompt","id":"legacy","message":"Use previous profile"}\n')
        p.stdin.flush()
        for line in p.stdout:
            event=json.loads(line)
            if event.get('type')=='agent_settled': break
        assert fx.observed, 'Legacy child never reached the provider'
        p.stdin.close()
        p.wait(timeout=6)
    print('Pi opt-out retains native subagent package.')

if __name__=='__main__': main(Routing,exercise,prepare)
