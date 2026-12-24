import json
from pathlib import Path
import sys
import time
from worker_trial import Fixture,main,text
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from engineering import ENTRY,LIB,CASE,CODE,FIXED,SCOPE,Workload,prepare
from activation_trial import enable

class Team(Fixture):
    def select(self,event):
        assert self.automatic and 'Waterfall project authorization' in event['title']
        return {'value':next(s for s in event['options'] if 'Trusted Development' in s)}
    def answer(self,request):
        tools={t['function']['name'] for t in request['tools']}
        if 'aw_plan' in tools:return super().answer(request)
        prompt='\n'.join(text(m) for m in request['messages'] if m['role']=='user')
        role=next(r for r in self.work.steps if 'workbench:'+r in prompt)
        action=self.work.respond(role,request)
        if action: return 'tool_'+str(next(self.ids)),'aw_work',action
        self.events.put({'type':'worker_done'})
        return 'Observed.'


def setup(root,repo,env,fixture):
    start=time.monotonic()
    prepare(root,repo,env,'pi',fixture.automatic)
    if fixture.automatic:del env['AW_MODE']
    fixture.setup=time.monotonic()-start


def exercise(rpc,lanes):
    start=time.monotonic()
    if rpc.fixture.automatic:enable(rpc,True)
    else:rpc.tool('builder_policy',action='request',**SCOPE)
    work=rpc.fixture.work=Workload(rpc.fixture.automatic,rpc.fixture.setup+time.monotonic()-start)
    rpc.tool('aw_work',op='share',path=LIB,kind='contract',note='Use the integer export')
    def launch(agent,role,**fields):
        rpc.tool('subagent',agent=agent,task='workbench:'+role,**{'async':True},**fields)
        deadline=time.monotonic()+35
        while role not in work.done:rpc.receive(deadline,role)
    launch('luna','scout')
    launch('workflow-builder','builder',options={'builderLane':dict(id='private',files=['src/',CASE],**work.lane)})
    deadline=time.monotonic()+20
    while not (lanes/'private/native-retired').exists():rpc.receive(deadline,'retirement',poll_files=True)
    assert (rpc.repo/ENTRY).read_text()==CODE and (lanes/'private/copy'/ENTRY).read_text()==FIXED
    report=json.loads(rpc.tool('builder_handoff',id='private'))
    assert report['changed']==[ENTRY] and report['sourceDrift']==[],report
    rpc.tool('write',path=ENTRY,content=(lanes/'private/copy'/ENTRY).read_text())
    launch('sol','reviewer')
    (rpc.repo/LIB).write_text('export const value = 19;\n')
    assert not json.loads(rpc.tool('aw_work',op='memory'))['findings']
    work.report('Pi')

if __name__=='__main__':
    for Team.automatic in (False,True):main(Team,exercise,setup)
