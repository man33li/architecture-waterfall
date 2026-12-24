"""Run deterministic model turns through real native OMP, the packaged extension and aw."""
import json
import subprocess
from host import Host, call, content, text, REPO


def tools(req):
    return {t['function']['name'] for t in req.get('tools', [])}


def messages(req, role):
    return '\n'.join(content(m) for m in req['messages'] if m['role'] == role)


def response(events, name, error=False):
    event = next((e for e in reversed(events) if e['type'] == 'tool_execution_end' and e['toolName'] == name), None)
    assert event, (name, [e['type'] for e in events])
    assert bool(event.get('isError') or event['result'].get('isError')) == error, (name, content(event)[:500])
    return content(event)


class Script:
    def __init__(self):
        self.queue = []

    def __call__(self, req):
        assert self.queue, f'Unexpected provider request: {content(req["messages"][-1])[-250:]}'
        return self.queue.pop(0)

    def prompt(self, rpc, prompt, *actions):
        self.queue.extend(actions)
        events = rpc.prompt(prompt)
        assert not self.queue, f'Missing model actions: {self.queue}'
        return events

    def tool(self, rpc, name, args, error=False):
        return response(self.prompt(rpc, name, call(name,args),text('Result recorded.')),name,error)


def grant(h, policy):
    file = h.tmp/'operator.json'
    file.write_text(json.dumps({'root':str(h.root),**policy}))
    file.chmod(0o600)
    subprocess.run(['node','scripts/omp/stage.mjs','--project',h.package,h.root,file],cwd=REPO,env=h.env,check=True)


def cli(h, *args, data=None):
    return json.loads(subprocess.check_output([h.package/'bin/aw', *args], input=json.dumps(data),
        cwd=h.root,env=h.env,text=True,timeout=4))


def delivery():
    script = Script()
    with Host(script) as h:
        (h.root/'Makefile').write_text('lint:\n\t@exit 1\n')
        (h.root/'rules').write_text('v1')
        with h.rpc() as rpc:
            script.tool(rpc,'write',{'path':'help','content':'Help text'})
            assert (h.root/'help').read_text() == 'Help text' and not cli(h,'plans')['plans']
            assert messages(h.requests[0],'system').count('Efficiency by design.') == 1
            assert 'make -f Makefile lint' in script.tool(rpc,'aw_lint',{})
            note = {'key':'coverage','fact':'Unique billing fixture memo','why':'Invoice format','revisit':'Version change','files':['rules']}
            script.tool(rpc,'aw_remember',note)
            assert messages(h.requests[-1],'user').count(note['fact']) == 1
            script.tool(rpc,'aw_remember',dict(note,fact='='.join(('api_key','forbidden'))),error=True)
            plan = {'goal':'Ship a working greeting command','artifact':'greet','inputs':['greet.sh'],
                    'design':'Package the shell program','criteria':['Greets Ada'], 'checks':['test "$(./greet Ada)" = "Hello Ada"'],
                    'steps':[{'id':'syntax','kind':'task','title':'Check syntax','check':'sh -n greet.sh'},
                             {'id':'package','kind':'task','after':['syntax'],'title':'Package','check':'install -m 755 greet.sh greet'}]}
            events = script.prompt(rpc,'Deliver greeting',call('aw_plan',plan),
                call('write',{'path':'greet.sh','content':'#!/bin/sh\necho "Hello $1"\n'}),call('bash',{'command':'sh -n greet.sh'}),
                text('Finished the syntax check.'),call('bash',{'command':'install -m 755 greet.sh greet'}),
                call('bash',{'command':plan['checks'][0]}),call('aw_progress',{'op':'status'}),text('Packaged.'))
            status = json.loads(response(events,'aw_progress'))
            assert status['phase']=='Proven' and status['passed']==[0], status
            assert subprocess.check_output(['./greet','Lin'],cwd=h.root,env=h.env)==b'Hello Lin\n'
            session = rpc.session
            assert 'Unique billing fixture memo' in messages(h.requests[-1],'user')
            # OMP can summarize the old history and a split turn separately.
            summary = 'The greeting was verified; retain its product reference.'
            h.respond = lambda req: text(summary)
            rpc.send('compact',customInstructions='Keep the current delivery objective.')
            h.respond = script
            state = json.loads(script.tool(rpc,'aw_progress',{'op':'status'}))
            assert summary in messages(h.requests[-1],'user')
            assert state['run']==status['run'] and messages(h.requests[-1],'user').count(note['fact'])==1
        with h.rpc(session=session) as rpc:
            view = json.loads(script.tool(rpc,'aw_progress',{'op':'status'}))
            assert view['run']==status['run'] and view['phase']=='Proven'
            assert messages(h.requests[-1],'user').count(note['fact']) == 1
            (h.root/'rules').write_text('v2')
            (h.root/'greet').write_text('#!/bin/sh\necho Broken\n')
            view = json.loads(script.tool(rpc,'aw_progress',{'op':'status'}))
            assert view['phase']=='Build' and view['passed']==[], view
            assert note['fact'] not in messages(h.requests[-1],'user')
            script.tool(rpc,'bash',{'command':plan['checks'][0]},error=True)
            assert not cli(h,'status',status['run'])['passed']
            script.tool(rpc,'aw_forget',{'key':note['key']})
            assert not cli(h,'context')['stale']
        other = h.tmp/'other'
        other.mkdir()
        with h.rpc(root=other) as rpc:
            script.prompt(rpc,'Show any previous goal',text('No active objective.'))
            assert not {'aw_plan','aw_inspect'} & tools(h.requests[-1]) and plan['goal'] not in messages(h.requests[-1],'user')
        (h.package/'bin/aw').rename(h.package/'bin/missing')
        with h.rpc() as rpc:
            script.tool(rpc,'write',{'path':'independent','content':'Ready'})
            assert (h.root/'independent').read_text()=='Ready'
    print('OMP: clear edit, lint preview, memo freshness, one-prompt continuation, artifact checks, resume, invalidation, project isolation and missing helper passed.')


def codemode():
    script = Script()
    with Host(script) as h:
        artifact = h.root/'report'
        artifact.write_text('Ready v1\n')
        note = dict(key='format',fact='Billing report uses columns',why='Finance',revisit='Format changes',files=['report'])
        check = "grep '^Ready' report"
        plan = dict(goal='Deliver report',artifact='report',inputs=[],design='Generate one file',
                    criteria=['Report is ready','Opens in client'],checks=[check,''])
        h.env.update(PI_JS='0',PI_PY='0')
        with h.rpc() as rpc:
            script.tool(rpc,'aw_remember',note)
            events = script.prompt(rpc,'Deliver report',call('aw_plan',plan),call('bash',{'command':check}),text('Manual check remains.'))
            run = json.loads(response(events,'aw_plan'))['run']
            snapshot = json.loads(script.tool(rpc,'aw_inspect',{'include':['memory','verification'],'query':'billing'}))
            assert 'eval' not in tools(h.requests[-1])
            assert set(snapshot)=={'memory','verification'} and snapshot['memory']['notes']==[note], snapshot
            assert snapshot['verification']['passed']==[0] and check not in json.dumps(snapshot), snapshot
            session = rpc.session

        # Resume in a new OMP process, not a retained JS kernel. The check would
        # still pass, but the old receipt and source-bound decision are stale.
        h.env.update(PI_JS='1')
        artifact.write_text('Ready v2\n')
        with h.rpc(session=session) as rpc:
            projection = script.tool(rpc,'eval',{'language':'js','code':"""
                const r = await tool.aw_inspect({include:['memory','plans','verification']});
                if (r.isError || r.hasError || !r.details?.structuredContent) throw Error(r.text);
                const {memory,plans,verification:v} = r.details.structuredContent;
                print(JSON.stringify({run:v.run, listed:plans.some(p=>p.run===v.run), passed:v.passed,
                    next:v.remaining.filter(c=>!c.manual).map(c=>c.outcome),
                    stale:memory.stale, current:memory.notes.map(n=>n.key)}));
            """})
            assert json.loads(projection)==dict(run=run,listed=True,passed=[],next=['Report is ready'],
                                               stale=['format'],current=[]), projection
            denied = script.tool(rpc,'eval',{'language':'js','code':"""
                async function attempt(call) {
                    try {
                        const result = await call;
                        return result.isError || result.hasError ? result.text : 'accepted';
                    } catch (e) { return String(e); }
                }
                const forget = await attempt(tool.aw_forget({key:'format'}));
                const candidate = await attempt(tool.aw_progress({op:'candidate'}));
                const grant = await attempt(tool.aw_plan({goal:'Widen scope',design:'Export',artifact:'report',
                    inputs:[],criteria:['Opens'],checks:[''],brief:{journey:'Open report'},intent:'deliver',builders:{write:['src/']}}));
                const spoof = await attempt(tool.aw_inspect({include:['verification'],run:'other',session:'other'}));
                const duplicate = await attempt(tool.aw_inspect({include:['memory','memory']}));
                const nested = await tool.bash({command:"grep '^Ready' report"});
                print(JSON.stringify({forget,candidate,grant,spoof,duplicate,output:nested.text}));
            """})
            denied = json.loads(denied)
            assert all('direct native' in denied[k] for k in ('forget','candidate','grant')), denied
            assert 'Expected include and optional query only' in denied['spoof'], denied
            assert denied['duplicate']!='accepted', denied
            assert 'Ready v2' in denied['output'] and cli(h,'context')['stale']==['format'], denied
            state = cli(h,'status',run)
            assert not state['passed'] and not state.get('candidate'), state
            script.tool(rpc,'bash',{'command':check})
            assert cli(h,'status',run)['passed']==[0]
    print('OMP: direct reads without eval, resumed JS filtering, stale sources, rejected overrides and native-only proof passed.')


def planning():
    script = Script()
    replies = []
    def answer(event):
        assert event['method']=='form', event
        expected, value = replies.pop(0)
        assert expected in event['html'], event['html']
        if callable(value): value = value()
        return value
    with Host(script,answer) as h:
        question = {'topic':'Public export','intent':'plan','questions':[
            {'id':'kind','question':'Which format?','why':'Controls import','recommendation':'CSV'},
            {'id':'delimiter','question':'Which separator?','after':['kind'],'why':'Controls parsing'}]}
        plan = {'goal':'Ship a CSV','artifact':'report.csv','inputs':[], 'criteria':['Comma-separated rows'],
                'checks':['grep -qx a,b report.csv'],'design':'Stream rows','brief':{'journey':'Open in a spreadsheet','avoid':['Hidden columns']}}
        with h.rpc() as rpc:
            replies.append(('Which format?',{'data':{'q0':'recommendation'}}))
            state = json.loads(script.tool(rpc,'aw_discuss',question))
            assert state['answers']==[{'id':'kind','answer':'CSV'}] and state['ready']==['delimiter'],state
            replies.append(('Which separator?',{'cancelled':True}))
            state = json.loads(script.tool(rpc,'aw_discuss',{}))
            assert state['open']==1 and 'Deferred' in state['interaction']
            script.tool(rpc,'write',{'path':'about','content':'Spelling fixed.'})
            assert (h.root/'about').exists() and not (h.root/'report.csv').exists()
            script.tool(rpc,'aw_plan',plan,error=True)
            replies.append(('Which separator?',{'data':{'q0':'custom','text0':'Comma'}}))
            state = json.loads(script.tool(rpc,'aw_discuss',{}))
            assert state['open']==0
            replies.append(('Hidden columns',{'cancelled':True,'timedOut':True}))
            state = json.loads(script.tool(rpc,'aw_plan',plan))
            assert state['planning']=='proposed' and state['phase']=='Plan',state
            script.tool(rpc,'aw_progress',{'op':'resume'},error=True)
            replies.append(('Comma-separated rows',{'data':{'decision':'revise','reason':'Preserve quotes'}}))
            state = json.loads(script.tool(rpc,'aw_progress',{'op':'review'}))
            assert state['correction']=='Preserve quotes'
            plan['criteria'][0]='Comma-separated rows preserving quotes'
            def stale():
                current = cli(h,'status',state['run'])
                cli(h,'flow',data={'op':'revise','run':state['run'],'expectedRevision':current['revision'],'reason':'New scope'})
                return {'data':{'decision':'agree'}}
            replies.append(('preserving quotes',stale))
            script.tool(rpc,'aw_plan',plan,error=True)
            assert cli(h,'status',state['run'])['phase']=='Plan'
            plan['brief']['constraints']=['Offline only']
            replies.append(('Offline only',{'data':{'decision':'agree'}}))
            state = json.loads(script.tool(rpc,'aw_plan',plan))
            assert state['planning']=='agreed' and state['intent']=='plan' and state['phase']=='Build',state
            assert not replies
            assert not (h.root/'report.csv').exists()
            brief = json.loads(script.tool(rpc,'aw_progress',{'op':'brief'}))
            assert 'discussion' not in brief and brief['brief']['avoid']==['Hidden columns']
            session = rpc.session
        with h.rpc(session=session) as rpc:
            state = json.loads(script.tool(rpc,'aw_progress',{'op':'status'}))
            assert state['intent']=='plan'
            script.queue.extend([call('write',{'path':'report.csv','content':'a,b\n'}),
                                 call('bash',{'command':plan['checks'][0]}),text('Fresh delivery complete.')])
            start = len(h.requests)
            rpc.prompt('/aw-build')
            rpc.wait(lambda e: e['type']=='message_end' and 'Fresh delivery complete.' in content(e['message']))
            transferred = messages(h.requests[start],'user')
            assert 'Offline only' in transferred and 'Which separator?' not in transferred, transferred
            assert rpc.session != session and cli(h,'status',state['run'])['phase']=='Proven'
        with h.rpc(no_ui=True) as rpc:
            state = json.loads(script.tool(rpc,'aw_discuss',dict(question,newObjective=True)))
            assert state['phase']=='Plan' and state['ready']==['kind']
    print('OMP: native choices, deferral, independent edit, correction, stale answer, explicit agreement, planning-only resume and headless safeguard passed.')


def activation():
    script = Script()
    answers = iter([False,True])
    def answer(event):
        assert event['method']=='confirm'
        return {'confirmed':next(answers)}
    with Host(script,answer,configured=True) as h:
        other = h.root
        del h.env['AW_MODE']
        with h.rpc(root=other) as rpc:
            script.prompt(rpc,'Before activation',text('Not active.'))
            assert not {'aw_plan','aw_inspect'} & tools(h.requests[-1])
        h.env['AW_MODE']='project'
        with h.rpc(root=other) as rpc:
            assert json.loads(script.tool(rpc,'aw_inspect',{'include':['verification']}))=={'verification':None}
            grant_args = {'read':['rules'],'write':['src/'],'create':[]}
            assert 'declined' in script.tool(rpc,'aw_delegate',grant_args,error=True)
            lane = {'lanes':[{'name':'Candidate','write':['src/code']}]}
            script.tool(rpc,'aw_scope',lane,error=True)
            script.tool(rpc,'aw_delegate',grant_args)
        with h.rpc(root=other) as rpc:
            assert json.loads(script.tool(rpc,'aw_scope',lane))['ready']==['Candidate']
            assert messages(h.requests[0],'system').count('Efficiency by design.')==0
            assert messages(h.requests[-1],'system').count('Efficiency by design.')==1
    print('OMP: configured activation, operator denial and reusable scoped delegation passed.')


if __name__=='__main__':
    delivery()
    codemode()
    planning()
    activation()
