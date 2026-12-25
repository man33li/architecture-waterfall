"""Verify actual model and reasoning in native Pi requests, not just profile contents."""
from pathlib import Path
import json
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
            assert 'aw_plan' not in tools
            if 'subagent' in tools:
                assert request['model']==self.main_route[0]
                if self.launched: return None
                self.launched=True
                return 'legacy-request','subagent',{'agent':'cross-researcher','task':'legacy-control','context':'fresh','async':False}
            assert request['model']=='fixture' and 'legacy-control' in text(request['messages'][-1])
            self.observed=True
            return None
        if 'aw_plan' in tools: return super().answer(request)
        require('read' in tools and not tools.intersection({'builder_write','write','bash','edit','subagent'}),str(tools))
        self.observed = next(m for m in reversed(request['messages']) if m['role']=='user')
        self.events.put({'type':'observed'})
        return None


def prepare(root,repo,env,fixture):
    agent = Path(env['PI_CODING_AGENT_DIR'])
    fixture.main_route=('claude-haiku-5-5','medium')
    settings=agent/'settings.json'
    data=json.loads(settings.read_text())
    data.update(defaultModel='claude-haiku-5-5',defaultThinkingLevel='medium',subagents={
        'agentOverrides':{'terra':{'model':'fixture/claude-haiku-5-5','thinking':'high'},
                          'workflow-complex-builder':{'model':'fixture/claude-sonnet-5-6','thinking':'xhigh'}},
        'agentOverridesByProvider':{'fixture':{'astra':{'model':'fixture/claude-sonnet-5-6','thinking':'medium'}}}})
    settings.write_text(json.dumps(data))
    scout=agent/'agents/luna.md'
    scout.write_text(scout.read_text().replace('fixture/claude-haiku-5-5','fixture/claude-fable-5-2'))
    (agent/'agents/cross-researcher.md').write_text('---\nname: cross-researcher\ndescription: Legacy\nmodel: fixture/fixture\ntools: read\n---\nLegacy profile.')
    fixture.agent = agent
    fixture.env = env


def exercise(rpc,lanes):
    fx=rpc.fixture
    rpc.tool('subagent',agent='cross-researcher',task='Read only',expected_error='waterfall role')
    rpc.tool('subagent',agent='terra',task='Read only',model='fixture/fixture',expected_error='model selection')
    for name,task,model,effort in [
        ('astra','Plan','claude-sonnet-5-6','medium'),('luna','Locate','claude-fable-5-2','low'),
        ('terra','Cross-check','claude-haiku-5-5','high'),('terra','[hard] Investigate','claude-sonnet-5-6','xhigh'),
        ('workflow-critic','Challenge','claude-opus-5-6','xhigh'),('sol','Review','claude-opus-5-6','high'),
        ('sol','[author:opus] Review','claude-sonnet-5-6','medium')]:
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
