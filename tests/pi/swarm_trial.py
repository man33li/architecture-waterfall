"""Real Pi direct async launches sharing one main-session Waterfall budget."""
import json
import re
import time
import threading
from worker_trial import Fixture, main, text, SHARED


class Swarm(Fixture):
    def __init__(self):
        super().__init__()
        self.gate=threading.Barrier(2,timeout=18)
        self.leads=threading.Event()
        self.seen=[]

    def answer(self,request):
        tools={t['function']['name'] for t in request.get('tools',[])}
        if 'aw_plan' in tools: return super().answer(request)
        assert not tools.intersection({'subagent','aw_plan','aw_swarm','write','bash','edit','tester_ui'})
        body='\n'.join(text(m) for m in request['messages'] if m['role']=='user')
        name=next(n for n in ('Core','Quality','Locate','Review','Join') if '[aw:'+n+']' in body)
        self.seen.append(name)
        if name!='Join': self.gate.wait()
        if name in ('Core','Quality'):
            self.leads.set(); self.events.put({'type':'lead'})
            assert self.release.wait(25)
            prefix=re.search(r'AW_SPLIT \S+ ',body)[0]
            if name=='Core': return prefix+'[{"name":"Locate","role":"scout","task":"Trace caller"}]'
            return prefix+'[{"name":"Review","role":"reviewer","task":"Audit recovery"}]'
        return 'Checked the assignment.'


def exercise(rpc,_lanes):
    def control(op,**fields):return json.loads(rpc.tool('aw_swarm',op=op,**fields))
    def launch(row,**extra):
        agent={'architect':'astra','reviewer':'sol','scout':'luna'}[row['role']]
        rpc.tool('subagent',agent=agent,task=row['task'],**{'async':True},**extra)
    def terminal(count):
        deadline=time.monotonic()+30
        while True:
            event=rpc.receive(deadline,'native completion')
            if event.get('type')=='agent_settled':
                status=control('status')
                if status['active']==0:
                    assert sum(j['state']=='returned' for j in status['jobs'])==count,status
                    return status
    rpc.tool('aw_plan',goal='Check source',artifact='',inputs=[SHARED],criteria=['Check app'],checks=[''],design='Review only')
    start=control('start',size='application',limit=2,jobs=[dict(name='Core',role='architect',lead=True,task='Split the subsystem'),
            dict(name='Quality',role='reviewer',lead=True,task='Assign verification'),dict(name='Join',role='scout',task='Observe join',after=['Core','Quality'])])
    assert start['limit']==2
    for job in start['ready']: launch(job)
    assert rpc.fixture.leads.wait(18)
    assert control('status')['active']==2
    launch(start['ready'][0],expected_error='capacity')
    rpc.tool('aw_swarm',op='accept',name='Core',expected_error='successful native return')
    rpc.fixture.release.set()
    terminal(2)
    control('accept',name='Core');ready=control('accept',name='Quality')['ready']
    assert {j['name'] for j in ready}=={'Locate','Review'}
    for job in ready:launch(job)
    terminal(2)
    assert not control('accept',name='Review')['ready']
    join=control('accept',name='Locate')['ready']
    assert [j['name'] for j in join]==['Join']
    launch(join[0])
    terminal(1)
    control('close')
    denied=control('start',size='small',limit=1,jobs=[dict(name='Denied',role='builder',task='No grant'),
            dict(name='Blocked',role='scout',task='Depends on denied',after=['Denied']),dict(name='Free',role='scout',task='Independent')])
    rpc.tool('subagent',agent='workflow-builder',task=denied['ready'][0]['task'],
             options={'builderLane':dict(id='denied',files=[SHARED],write=[SHARED])},
             expected_error='not admitted',**{'async':True})
    status=control('status')
    assert status['active']==0 and [j['name'] for j in status['ready']]==['Free'],status
    assert status['jobs'][0]['state']=='failed',status
    control('close')
    assert not json.loads(rpc.tool('aw_progress',op='status'))['passed']
    print('Pi swarm: concurrent leads and two leaves, cap enforced across calls, protected dependency join and no acceptance proof.')

if __name__=='__main__': main(Swarm,exercise)
