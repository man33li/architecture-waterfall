import json
from pathlib import Path
import sys
import time
from worker_trial import Fixture,main,text
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from engineering import ENTRY,LIB,CODE,FIXED,SCOPE,Workload,prepare

class Team(Fixture):
    def answer(self,request):
        tools={t['function']['name'] for t in request['tools']}
        if 'aw_plan' in tools:return super().answer(request)
        prompt='\n'.join(text(m) for m in request['messages'] if m['role']=='user')
        role=next(r for r in self.work.steps if 'workbench:'+r in prompt)
        action=self.work.respond(role,request)
        if action: return 'tool_'+str(next(self.ids)),'aw_work',action
        self.events.put({'type':'worker_done'})
        return 'Observed.'


def setup(root,repo,env,fixture): prepare(root,repo,env,'pi')


def exercise(rpc,lanes):
    work=rpc.fixture.work=Workload()
    rpc.tool('builder_policy',action='request',**SCOPE)
    rpc.tool('aw_work',op='share',path=LIB,kind='contract',note='Use the integer export')
    def launch(agent,role,**fields):
        rpc.tool('subagent',agent=agent,task='workbench:'+role,**{'async':True},**fields)
        deadline=time.monotonic()+35
        while role not in work.done:rpc.receive(deadline,role)
    launch('luna','scout')
    launch('workflow-builder','builder',options={'builderLane':dict(id='private',files=['src/'],write=[ENTRY],discovery='imports',commands=['compile','case','inspect'])})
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

if __name__=='__main__': main(Team,exercise,setup)
