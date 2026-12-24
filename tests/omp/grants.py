"""Native OMP approval, restart, upgrade, revocation and stale-policy races."""
import json
import os
import subprocess
from host import Host,REPO
from journey import Script,cli,grant


PLAN=dict(goal='Ship a report',artifact='report',inputs=[],criteria=['A report opens'],checks=[''],
          design='Generate the summary',brief={'journey':'Open a report'},newObjective=True,
          intent='deliver',builders=dict(read=['rules'],write=['src/'],create=['src/']))


def run():
    script=Script()
    answers=[]
    def answer(event):
        assert event['method']=='form' and answers,event
        expected,reply=answers.pop(0)
        form=event['html']
        assert ('value="grant"' in form)==bool(expected),form
        assert 'Agree to these product terms' in form
        if expected:
            assert str(h.root) in form and expected in form and 'future sessions' in form and 'Private proposals' in form,form
            if expected=='lib/': assert 'src/' not in form,form
        if callable(reply): return reply()
        return {'data':{'decision':reply}} if reply else {'cancelled':True}
    with Host(script,answer) as h:
        def review(expected,decision,**updates):
            answers.append((expected,decision))
            reply=json.loads(script.tool(rpc,'aw_plan',{**PLAN,**updates}))
            assert not answers
            return reply
        def lane(path='src/main',denied=False,**options):
            request=dict(lanes=[dict(name='Small',write=[path],**options)])
            result=script.tool(rpc,'aw_scope',request,error=denied)
            if not denied: assert json.loads(result)['ready']==['Small']
            return result
        with h.rpc() as rpc:
            assert review(None,'agree',intent='plan')['intent']=='plan'
            script.tool(rpc,'aw_delegate',PLAN['builders'],error=True)
            assert 'No builder grant' in lane(denied=True)
            assert review('src/','agree')['planning']=='agreed'
            lane(denied=True)
            rpc.prompt('/aw-builders off')
        with h.rpc() as rpc:
            review(None,'agree')
            assert 'disabled' in lane(denied=True)
            rpc.prompt('/aw-builders on')
            lane(denied=True)
            correction=review('src/',lambda:{'data':{'decision':'grant','reason':'Narrow access'}})
            assert correction['phase']=='Plan' and correction['correction']=='Narrow access'
            lane(denied=True)
            draft=review('src/',None)
            def supersede():
                current=cli(h,'status',draft['run'])
                cli(h,'flow',data=dict(current['planning']['draft'],op='plan',run=draft['run'],
                    expectedRevision=current['revision'],builders={'write':['src/file']}))
                return {'data':{'decision':'grant'}}
            answers.append(('src/',supersede))
            assert 'revision changed' in script.tool(rpc,'aw_progress',dict(op='review'),error=True)
            lane(denied=True)
            assert review('new/','grant',builders=dict(write=[],create=['new/']))['phase']=='Build'
            script.tool(rpc,'aw_scope',dict(lanes=[dict(name='Create',create=['new/file'])]))
            lane('new/existing',denied=True)
            assert review('src/',None)['phase']=='Plan'
            lane(denied=True)
            session=rpc.session
        with h.rpc(session=session) as rpc:
            answers.append(('src/','grant'))
            approved=json.loads(script.tool(rpc,'aw_progress',dict(op='review')))
            assert approved['phase']=='Build' and 'saved' in approved['builders'] and not approved['passed'],approved
        upgraded=h.tmp/'upgrade'
        record=next((h.package/'projects').glob('*.json'))
        interrupted=record.with_suffix('.json.9cbb6202-5b52-43ec-890a-17bfb805d7a5')
        interrupted.write_text('incomplete replacement')
        subprocess.run(['node',REPO/'scripts/omp/stage.mjs','--upgrade',h.package,os.environ['AW_BINARY'],upgraded],
                       cwd=h.tmp,env=h.env,check=True)
        h.package=upgraded
        assert not (upgraded/'projects'/interrupted.name).exists()
        with h.rpc() as rpc:
            lane(read=['rules'],create=['src/new'])
            lane('src/credentials.json',denied=True)
            lane('outside',denied=True)
            review(None,'agree')
            policy=dict(builders=dict(read=['rules'],write=['src/'],create=['src/'],protect=['src/oracle'],
                tests={'fixed':['/usr/bin/true']}),tester=dict(artifact='book',actions={'read':dict(kind='observe',argv=['/usr/bin/true'])}))
            grant(h,policy)
            expand=dict(write=['src/','lib/'])
            review('lib/','agree',builders=expand)
            lane('lib/main',denied=True)
            review('lib/','grant',builders=expand)
            lane('lib/main',tests=['fixed'])
            lane('src/main',read=['rules'],create=['src/new'])
            lane('src/oracle',denied=True)
            saved=json.loads(next((h.package/'projects').glob('*.json')).read_text())['policy']
            assert saved['tester']==policy['tester'] and saved['builders']['tests']==policy['builders']['tests']
            def replace():
                grant(h,policy)
                return {'data':{'decision':'grant'}}
            stale=review('other/',replace,builders=dict(write=['other/']))
            assert stale['planning']=='agreed' and 'not saved' in stale['builders'],stale
            lane('other/main',denied=True)
            rpc.prompt('/aw-builders revoke')
        with h.rpc() as rpc:
            review(None,'agree')
            lane(denied=True)
            script.tool(rpc,'write',dict(path='unrelated',content='ok'))
            assert (h.root/'unrelated').read_text()=='ok'
        with h.rpc(no_ui=True) as rpc:
            assert json.loads(script.tool(rpc,'aw_plan',PLAN))['phase']=='Plan'
            lane(denied=True)
    print('OMP: one review, plan-only, defer/resume, restart, upgrade, scope delta, stale policy, protected checks, pause and revoke passed.')

if __name__=='__main__': run()
