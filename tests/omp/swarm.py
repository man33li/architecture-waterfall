"""Exercise real OMP native fan-out, with only the loopback model scripted."""
import json
import re
import threading
from host import Host,call,text
from journey import Script,messages,tools,cli,response


class Swarm(Script):
    def __init__(self):
        super().__init__()
        self.gate=threading.Barrier(2,timeout=12)
        self.seen=[]

    def __call__(self,req):
        names=tools(req)
        if 'aw_swarm' in names:
            return super().__call__(req) if self.queue else text('Review pending.')
        assert not names.intersection({'task','aw_plan','aw_scope','aw_swarm','aw_verdict','bash','write','eval'}), names
        prompt=messages(req,'user')
        name=next(n for n in ('Core','Quality','Implement','Review','Join') if '[aw:'+n+']' in prompt)
        if name=='Implement' and req['messages'][-1]['role']=='tool': return text('Proposal complete.')
        self.seen.append(name)
        if name!='Join': self.gate.wait()
        if name in ('Core','Quality'):
            prefix=re.search(r'AW_SPLIT \S+ ',prompt)[0]
            if name=='Core': return text(prefix+'[{"name":"Implement","role":"builder","task":"Update title"}]')
            return text(prefix+'[{"name":"Review","role":"reviewer","task":"Review failure paths"}]')
        if name=='Implement': return call('aw_write',{'path':'title','content':'New title'})
        return text('Read-only assessment.')


def task(rows):
    return call('task',{'context':'Work only within your grant.', 'wake':'all','tasks':[dict(name=row['name'],task=row['task'],agent='aw-'+row['role'],solutionSpace='one') for row in rows]})


def run():
    team=Swarm()
    def approve(event):
        assert event['method']=='form' and 'value="grant"' in event['html'] and 'title' in event['html']
        return {'data':{'decision':'grant'}}
    with Host(team,answer=approve,configured=True) as h:
        (h.root/'title').write_text('Old title')
        with h.rpc() as rpc:
            def control(op,**fields): return json.loads(team.tool(rpc,'aw_swarm',dict(op=op,**fields)))
            plan=json.loads(team.tool(rpc,'aw_plan',dict(goal='Ship title',artifact='title',inputs=[],design='Use text',
              criteria=['User sees title'],checks=[''],brief={'journey':'Read the title'},intent='deliver',builders={'write':['title']})))
            assert 'saved' in plan['builders']
            start=control('start',size='large',limit=2,jobs=[dict(name='Core',role='architect',lead=True,task='Split implementation'),
              dict(name='Quality',role='reviewer',lead=True,task='Split verification'),dict(name='Join',role='scout',task='Check title',after=['Core','Quality'])])
            assert start['limit']==2 and len(start['ready'])==2,start
            extra=dict(name='Other',role='scout',task='Excess')
            events=team.prompt(rpc,'Too many',task(start['ready']+[extra]),text('Held.'))
            assert 'capacity' in response(events,'task',True) and not team.seen
            team.prompt(rpc,'Plan branches',task(start['ready']))
            returned=control('status')
            assert all(j['state']=='returned' for j in returned['jobs'][:2]),returned
            control('accept',name='Core'); ready=control('accept',name='Quality')['ready']
            assert {j['name'] for j in ready}=={'Implement','Review'}
            denied=team.prompt(rpc,'No lane',task([ready[0]]),text('Held.'))
            assert 'aw_scope' in response(denied,'task',True)
            assert control('status')['active']==0 and 'Implement' not in team.seen
            team.prompt(rpc,'Launch leaves',call('aw_scope',{'lanes':[{'name':'Implement','write':['title']}]}),task(ready))
            assert control('status')['active']==0
            assert (h.root/'title').read_text()=='Old title'
            proposal=json.loads(team.tool(rpc,'aw_handoff',{'name':'Implement'}))
            assert proposal['changes']==[{'path':'title','content':'New title'}],proposal
            team.tool(rpc,'write',proposal['changes'][0])
            assert not control('accept',name='Implement')['ready']
            join=control('accept',name='Review')['ready']
            assert [j['name'] for j in join]==['Join']
            team.prompt(rpc,'Check join',task(join))
            assert control('accept',name='Join')['active']==0
            assert not cli(h,'status',plan['run'])['passed']
            control('close')
            assert (h.root/'title').read_text()=='New title' and len(team.seen)==5
            refused=control('start',size='small',jobs=[dict(name='NoDriver',role='tester',task='Test without approval'),
                dict(name='Blocked',role='scout',task='Requires tester',after=['NoDriver'])])
            team.prompt(rpc,'No approved driver',task(refused['ready']))
            failed=control('status')
            assert failed['active']==0 and not failed['ready'] and failed['jobs'][0]['state']=='failed',failed
            assert not cli(h,'status',plan['run'])['passed']
            control('close')
            queued=control('start',size='small',jobs=[dict(name='Superseded',role='scout',task='Old plan')])
            def replan(req):
                if team.queue:
                    cli(h,'flow',data=dict(op='plan',run=plan['run'],expectedRevision=plan['revision'],
                        goal='Revised title',artifact='title',inputs=[],brief={'journey':'Read the revised title'},
                        design='Revised',criteria=['Updated title'],checks=['']))
                return team(req)
            h.respond=replan
            team.queue.append(task(queued['ready']))
            events=rpc.prompt('Replan before dispatch')
            assert 'objective changed' in response(events,'task',True)
            h.respond=team
            control('close')
    print('OMP swarm: concurrent leads and leaves, protected integration, stale and unauthorized launches denied, no proof.')

if __name__=='__main__': run()
