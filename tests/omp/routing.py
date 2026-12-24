"""Inspect real provider requests, including when a stale profile selects a different model."""
import json
from host import Host, call, text
from journey import messages, tools, grant
from workers import Team


def check(team, rpc, role, label, model, effort, prefix=''):
    def child():
        req = yield
        assert (req['model'], req.get('reasoning_effort')) == (model, effort), (label, req['model'], req.get('reasoning_effort'))
        yield text('Reviewed.')
    team.add(label, child())
    item = dict(agent='aw-'+role, task=prefix+'Only-'+label+'-work', name=label, solutionSpace='bounded')
    team.queue.append(call('task',{'tasks':[item],'context':'Inspect the current project.'}))
    rpc.prompt(label)
    assert label in team.seen, messages(rpc.host.requests[-1],'user')[-700:]


def main():
    team=Team()
    with Host(team,configured=True) as h:
        h.model_flags=[]
        agent=h.home/'.omp/agent'
        (agent/'agents').mkdir(exist_ok=True)
        (agent/'agents/cross-researcher.md').write_text('---\nname: cross-researcher\ndescription: Legacy researcher\nmodel: fixture/fixture\ntools: read\n---\nLegacy route.')
        config=agent/'config.yml'
        data=json.loads(config.read_text())
        data['todo'].pop('backend')
        data['task']['enableEffort']=True
        roles = data['modelPresets']['architecture-waterfall']['modelRoles']
        data['modelPresets']['custom']={'modelRoles':dict(roles,default='fixture/gpt-6-luna:medium',
            aw_scout='fixture/gpt-6.1-terra:high', aw_architect='fixture/gpt-6-luna:medium',
            aw_complex_builder='fixture/gpt-6.3-astra:xhigh',aw_reviewer='fixture/gpt-6.3-astra:medium')}
        data['retry']['fallbackChains']={'aw_scout':['fixture/gpt-6-luna:low']}
        config.write_text(json.dumps(data))
        (h.root/'code').write_text('initial')
        grant(h,{'builders':{'read':[],'write':['code'],'create':[]}})
        with h.rpc() as rpc:
            team.prompt(rpc,'Identify objective',text('Ready.'))
            main=h.requests[0]
            assert (main['model'],main.get('reasoning_effort'))==('gpt-6.3-astra','high'),(main['model'],main.get('reasoning_effort'))
            desc=next(t['function']['description'] for t in main['tools'] if t['function']['name']=='task')
            assert 'cross-researcher' not in desc and 'aw-researcher' in desc and 'fixture/fixture' not in desc,desc[-700:]
            for item in [{'agent':'cross-researcher'}, {}, {'agent':'aw-architect','effort':'lo'}]:
                result=team.tool(rpc,'task',dict(context='Review',tasks=[dict(item,task='legacy',solutionSpace='one')]),error=True)
                assert 'Waterfall' in result,result
            for args in [('architect','Plan','gpt-6.3-astra','high'),('scout','Locate','gpt-6-luna','low'),
                         ('researcher','Bounded','gpt-6.1-terra','medium'),('researcher','Hard','gpt-6.2-sol','high','[hard] '),
                         ('critic','Challenge','gpt-6.2-sol','xhigh'),('reviewer','Baseline','gpt-6.2-sol','high')]:
                check(team,rpc,*args)
            team.tool(rpc,'aw_plan',dict(goal='Edit code',artifact='code',inputs=[],design='Change',criteria=['updated'],checks=['']))
            def builder():
                req=yield
                assert req['model']=='gpt-6.2-sol' and req['reasoning_effort']=='high'
                yield call('aw_write',{'path':'code','content':'proposal'})
                yield text('Done.')
            team.add('Implement',builder())
            team.queue.append(call('aw_scope',{'lanes':[{'name':'Implement','write':['code']}]}))
            team.launch(rpc,[('Implement','complex-builder')])
            assert json.loads(team.tool(rpc,'aw_handoff',{'name':'Implement'}))['changes'][0]['content']=='proposal'
            session=rpc.session
        with h.rpc(session=session) as rpc:
            check(team,rpc,'reviewer','AfterResume','gpt-6.3-astra','high')
        with h.rpc(flags=['--preset','custom']) as rpc:
            team.prompt(rpc,'Changed native preset',text('Custom.'))
            assert (h.requests[-1]['model'],h.requests[-1]['reasoning_effort'])==('gpt-6-luna','medium')
            check(team,rpc,'scout','CustomScout','gpt-6.1-terra','high')
            check(team,rpc,'researcher','CustomHard','gpt-6.3-astra','xhigh','[hard] ')
            check(team,rpc,'reviewer','CustomReviewer','gpt-6.3-astra','medium')
            check(team,rpc,'reviewer','OtherAuthor','gpt-6-luna','medium','[author:gpt-6.3-astra] ')
        data['task']['agentModelOverrides']={'aw-scout':'fixture/gpt-6.2-sol:medium',
                                            'aw-complex-builder':'fixture/gpt-6-luna:low'}
        config.write_text(json.dumps(data))
        with h.rpc() as rpc:
            check(team,rpc,'scout','Override','gpt-6.2-sol','medium')
            check(team,rpc,'researcher','BorrowRole','gpt-6.2-sol','high','[hard] ')
        assert json.loads(config.read_text())['retry']==data['retry']
        models=agent/'models.yml'
        catalog=json.loads(models.read_text())
        catalog['providers']['fixture']['models']=[row for row in catalog['providers']['fixture']['models'] if row['id']!='gpt-6.2-sol']
        models.write_text(json.dumps(catalog))
        with h.rpc() as rpc:
            check(team,rpc,'reviewer','Available','gpt-6.3-astra','high')
            item=dict(name='NoSol',agent='aw-researcher',task='[hard] Only-NoSol-work',solutionSpace='one')
            team.queue.append(call('task',dict(context='Inspect',tasks=[item])))
            rpc.prompt('Do not silently substitute an older model')
            assert 'No legacy substitution' in messages(h.requests[-1],'user') and 'NoSol' not in team.seen
        def legacy(req):
            assert 'aw_work' not in tools(req) and 'aw_plan' not in tools(req)
            if 'task' in tools(req):
                if team.queue: return team.queue.pop(0)
            else:
                assert req['model']=='fixture', req['model']
                team.seen.add('Legacy')
            return text('Done.')
        h.respond=legacy
        del h.env['AW_MODE']
        for flags in [[], ['--no-extensions']]:
            team.seen.discard('Legacy')
            with h.rpc(flags=flags) as rpc:
                team.queue.append(call('task',{'context':'Only read', 'tasks':[{'agent':'cross-researcher','name':'Legacy','task':'Read','solutionSpace':'one'}]}))
                rpc.prompt('Use old profile')
                assert 'Legacy' in team.seen
    print('OMP provider: preset and custom effort edits, task override, dynamic research and reviewer, resume, unavailable model, legacy denial and opt-out passed.')

if __name__=='__main__': main()
