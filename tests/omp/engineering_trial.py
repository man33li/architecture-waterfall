import sys
import time
import json
from pathlib import Path
from host import Host,call,text
from journey import grant,tools,messages,Script
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from engineering import ENTRY,LIB,CASE,CODE,FIXED,SCOPE,Workload,prepare

class Team(Script):
    def __call__(self,req):
        if 'aw_plan' in tools(req): return super().__call__(req) if self.queue else text('Pending handoff.')
        role=next(r for r in self.work.steps if 'workbench:'+r in messages(req,'user'))
        action=self.work.respond(role,req)
        return call('aw_work',action) if action else text('Observed.')


def run(automatic):
    team=Team()
    def answer(event):
        assert automatic and event['method']=='form' and 'Project authorization' in event['html']
        return {'data':{'level':'development'}}
    with Host(team,answer,configured=True) as h:
        started=time.monotonic()
        prepare(h.tmp,h.root,h.env,'omp',automatic)
        if not automatic:grant(h,{'builders':SCOPE})
        else:del h.env['AW_MODE']
        setup=time.monotonic()-started
        with h.rpc() as rpc:
            started=time.monotonic()
            if automatic:rpc.prompt('/aw-enable')
            team.work=Workload(automatic,setup+time.monotonic()-started)
            def launch(role,*before):
                row=dict(name=role.title(),agent='aw-'+role,task='workbench:'+role,solutionSpace='One source')
                events=team.prompt(rpc,'Assign '+role,*before,call('task',dict(context='Report evidence only',tasks=[row])))
                assert role in team.work.done,[(e['toolName'],str(e['result'])[:300]) for e in events if e['type']=='tool_execution_end']
            team.tool(rpc,'aw_work',dict(op='share',path=LIB,kind='contract',note='Use the integer export'))
            launch('scout')
            launch('builder',call('aw_scope',dict(lanes=[dict(name='Builder',read=['src/',CASE],**team.work.lane)])))
            assert (h.root/ENTRY).read_text()==CODE
            proposal=json.loads(team.tool(rpc,'aw_handoff',dict(name='Builder')))
            assert proposal['changes']==[dict(path=ENTRY,content=FIXED)] and not proposal['drift'],proposal
            team.tool(rpc,'write',proposal['changes'][0])
            launch('reviewer')
            (h.root/LIB).write_text('export const value = 19;\n')
            assert not json.loads(team.tool(rpc,'aw_work',dict(op='memory')))['findings']
            team.work.report('OMP')

if __name__=='__main__':
    for mode in (False,True):run(mode)
