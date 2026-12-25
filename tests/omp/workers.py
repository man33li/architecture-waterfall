"""Exercise native task agents, private files, scoped evidence and the manual tester."""
import json
import threading
from host import Host, call, content, text
from journey import Script, cli, grant, messages, response, tools


class Team(Script):
    def __init__(self):
        super().__init__()
        self.children = {}
        self.seen = set()
        self.started = threading.Barrier(2,timeout=8)
        self.shared = threading.Event()

    def __call__(self, req):
        names = tools(req)
        if 'aw_plan' in names:
            if self.queue: return super().__call__(req)
            # Job completion notices are independent of the RPC client.
            return text('Received.')
        system = messages(req,'system')
        assert system.count('Efficiency by design.')==1 and 'Main is the orchestrator.' not in system
        assert not names.intersection({'bash','eval','edit','write','task','aw_remember','aw_progress','aw_inspect'}), names
        assert 'owner-only-fact' not in messages(req,'user')
        role = next((role for role in self.children if f'Only-{role}-work' in messages(req,'user')),None)
        assert role, (names, messages(req,'user')[-250:])
        if role in ('Left','Right','Witness'):
            expected={'Left':('claude-sonnet-5-6','medium'),'Right':('claude-opus-5-6','high'),'Witness':('claude-opus-5-6','medium')}
            assert (req['model'],req.get('reasoning_effort'))==expected[role], (role,req['model'],req.get('reasoning_effort'))
        self.seen.add(role)
        return self.children[role].send(req)

    def add(self, key, script):
        self.children[key] = script
        next(script)

    def launch(self, rpc, jobs):
        args = {'context':'Use the granted project files only. Return observed evidence.',
                'tasks':[{'name':name,'agent':'aw-'+role,'task':f'Only-{name}-work',
                          'solutionSpace':'One fixed local change or observation'} for name,role in jobs]}
        self.queue.append(call('task',args))
        events = rpc.prompt('Perform the assigned work')
        assert not self.queue
        return events


def last(req):
    return content(next(m for m in reversed(req['messages']) if m['role']=='tool'))


def actor(team, name):
    req = yield
    assert 'scoped invoice rule' in messages(req,'user'), messages(req,'user')[:400]
    # OMP surfaces its intrinsic report_issue command in shell-less sessions.
    assert tools(req) - {'report_issue','yield'} == ({'aw_read','aw_write','aw_test','aw_work'} if name == 'Left' else {'aw_read','aw_write','aw_work'}), tools(req)
    team.started.wait()
    if name == 'Left':
        req = yield call('aw_read',{'path':'rule','highlight':1})
        assert 'aggregate' in last(req),last(req)
        team.shared.set()
        req = yield call('aw_write',{'path':'other','content':'not allowed'})
        assert 'not a proposal' in last(req).lower(),last(req)
        req = yield call('aw_write',{'path':'left','content':'changed-left\n'})
        assert 'source unchanged' in last(req)
        req = yield call('aw_test',{'id':'unknown'})
        assert 'not assigned' in last(req),last(req)
        req = yield call('aw_test',{'id':'check-left'})
        assert json.loads(last(req))['passed'],last(req)
    else:
        assert team.shared.wait(8)
        req = yield call('aw_read',{'path':'rule'})
        assert 'check line 1 of this input' in messages(req,'user'),messages(req,'user')[:700]
        assert 'aw_test' not in tools(req)
        req = yield call('aw_write',{'path':'right','content':'changed-right\n'})
        assert 'source unchanged' in last(req)
    yield text(f'{name} finished')


def reader():
    req = yield
    assert 'read' in tools(req) and 'aw_read' not in tools(req)
    req = yield call('read',{'path':'../operator.json'})
    assert 'project paths' in last(req),last(req)
    req = yield call('read',{'path':'rule'})
    assert 'aggregate' in last(req),last(req)
    yield text('Observed the rule.')


def proposals():
    team = Team()
    with Host(team) as h:
        for name,value in [('left','initial'),('other','unchanged'),('rule','aggregate'),('private','personal')]:
            (h.root/name).write_text(value+'\n')
        grant(h,{'builders':{'read':['rule'],'write':['left','other'],'create':['right'],
              'tests':{'check-left':['/usr/bin/grep','-qx','changed-left','left']}}})
        with h.rpc() as rpc:
            for key,fact in [('rule','scoped invoice rule'),('private','owner-only-fact')]:
                team.tool(rpc,'aw_remember',dict(key=key,fact=fact,why='Project behavior',revisit='Change',files=[key]))
            plan={'goal':'Integrate two columns','design':'Use one input','artifact':'right','inputs':['left','rule'],
                'criteria':['Both columns work'],'checks':[''],
                'contracts':[{'id':'billing','rule':'One combined price','files':['left','other']}]}
            team.tool(rpc,'aw_plan',plan)
            scopes = {'lanes':[{'name':'Left','read':['rule'],'write':['left'],'tests':['check-left']},
                               {'name':'Right','read':['rule'],'create':['right']}]}
            rpc.prompt('/aw-builders off')
            assert 'disabled' in team.tool(rpc,'aw_scope',scopes,error=True)
            rpc.prompt('/aw-builders on')
            team.tool(rpc,'aw_scope',{'lanes':[{'name':'Bad','read':['private'],'write':['left']}]},error=True)
            team.add('Left',actor(team,'Left'))
            team.add('Right',actor(team,'Right'))
            team.queue.append(call('aw_scope',scopes))
            events=team.launch(rpc,[('Left','builder'),('Right','complex-builder')])
            assert team.seen == {'Left','Right'}, [(e['type'],str(e.get('error','')),content(e)[:400]) for e in events if e['type']=='tool_execution_end']
            assert (h.root/'left').read_text()=='initial\n' and not (h.root/'right').exists()
            assert len(cli(h,'swarm',data={'op':'reservations'})['workers'])==2
            team.tool(rpc,'write',{'path':'other','content':'conflict'},error=True)
            assert (h.root/'other').read_text()=='unchanged\n'
            team.tool(rpc,'write',{'path':'help','content':'independent'})
            assert (h.root/'help').read_text()=='independent'
            report=json.loads(team.tool(rpc,'aw_handoff',{'name':'Left'}))
            assert not report['drift'] and report['changes']==[{'path':'left','content':'changed-left\n'}],report
            team.tool(rpc,'write',report['changes'][0])
            assert (h.root/'left').read_text()=='changed-left\n'
            (h.root/'rule').write_text('aggregate revised\n')
            drift = team.tool(rpc,'eval',{'language':'js','code':"""
                const r = await tool.aw_inspect({include:['workers','memory']});
                if (r.isError || r.hasError || !r.details?.structuredContent) throw Error(r.text);
                const {workers,memory} = r.details.structuredContent;
                print(JSON.stringify({drift:workers.filter(w=>w.write.includes('right')).flatMap(w=>w.drift),
                    stale:memory.stale, private:workers.some(w=>'token' in w || 'reservation' in w)}));
            """})
            assert json.loads(drift)=={'drift':['rule'],'stale':['rule'],'private':False}, drift
            stale=json.loads(team.tool(rpc,'aw_handoff',{'name':'Right'}))
            assert 'rule' in stale['drift'] and not (h.root/'right').exists()
            assert not cli(h,'swarm',data={'op':'reservations'})['workers']
            for who in ['Architect','Reviewer','Critic','Scout','Researcher']: team.add(who,reader())
            team.launch(rpc,[(who,who.lower()) for who in ['Architect','Reviewer','Critic','Scout','Researcher']])
            assert len(team.seen)==7,team.seen
            rpc.prompt('/aw-builders revoke')
            assert 'No builder grant' in team.tool(rpc,'aw_scope',scopes,error=True)
    print('OMP native task: two simultaneous private builders, approved test, one shared signal, denied accesses, contract conflict, current/stale handoffs and five read roles passed.')


def tester():
    req = yield
    assert 'aw_observe' in tools(req) and 'aw_verdict' in tools(req),tools(req)
    req = yield call('aw_work',{'op':'scope'})
    assert json.loads(last(req))['role']=='tester'
    req = yield call('aw_verdict',{'criterion':0,'passed':True,'evidence':'No action yet'})
    assert 'operate' in last(req),last(req)
    for action, visible in [('show','empty'),('add','updated'),('show','Ada')]:
        req = yield call('aw_observe',{'action':action})
        assert visible in last(req),last(req)
    req = yield call('aw_verdict',{'criterion':0,'passed':True,'evidence':'Observed empty, added Ada, saw Ada'})
    assert json.loads(last(req))['passed']
    req = yield call('aw_work',{'op':'scope'})
    assert 'No active independent tester' in last(req),last(req)
    yield text('Verified the saved entry.')


def witness():
    team = Team()
    with Host(team) as h:
        app=h.root/'book'
        app.write_text('#!/bin/sh\ncase "$1" in\n show) cat entries 2>/dev/null || echo empty;;\n add) echo "$2" > entries; echo updated;;\nesac\n')
        app.chmod(0o700)
        actions={k:{'kind':k=='show' and 'observe' or 'act','argv':['/bin/sh',str(app),k,'Ada']} for k in ['show','add']}
        grant(h,{'tester':{'artifact':'book','actions':actions}})
        with h.rpc() as rpc:
            state=json.loads(team.tool(rpc,'aw_plan',dict(goal='Save an entry',artifact='book',inputs=[],
                design='Address book CLI',criteria=['Save and see Ada'],checks=[''])))
            refused = team.tool(rpc,'eval',{'language':'js','code':"""
                try {
                    const r = await tool.task({context:'Manual check',tasks:[{agent:'aw-tester',name:'Nested',
                        task:'Verify the book',solutionSpace:'One local CLI'}]});
                    print(r.text);
                } catch (e) { print(String(e)); }
            """})
            assert 'direct native tester' in refused and not cli(h,'status',state['run'])['passed'], refused
            team.add('Witness',tester())
            events=team.launch(rpc,[('Witness','tester')])
            assert 'Witness' in team.seen, response(events,'task')
            status=cli(h,'status',state['run'])
            assert status['phase']=='Proven' and 'Independent OMP tester' in status['receipts'][0]['evidence'],status
            app.write_text('#!/bin/sh\necho stale\n')
            assert cli(h,'status',state['run'])['phase']=='Build'
    print('OMP: independent tester used the real CLI, observed the change and bound a verdict; replacing the artifact invalidated it.')


if __name__=='__main__':
    proposals()
    witness()
