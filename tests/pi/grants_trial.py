"""Exercise approval in native Pi RPC, then a real builder in a fresh session."""
import json
import time
from worker_trial import EXTRA, Fixture, OUTPUTS, SHARED, main

AGREE='Agree to these product terms'
GRANT='Agree and save project builder access'
PLAN=dict(goal='Ship a report',artifact='',inputs=[SHARED],criteria=['A report opens'],checks=[''],
          design='Use approved inputs',brief={'journey':'Open the report'},newObjective=True,
          intent='deliver',builders=dict(write=['src/'],create=['src/']))


class Approval(Fixture):
    def select(self,event):
        self.pages.append(event['title'])
        if 'Next page' in event['options']:
            assert GRANT not in event['options']
            return {'value':'Next page'}
        title='\n'.join(self.pages)
        assert (GRANT in event['options'])==bool(self.expected_path),event
        assert AGREE in event['options'] and 'Open the report' in title
        if self.expected_path:
            assert self.expected_path in title and 'future sessions' in title and 'Private proposals' in title,title
            assert str(self.repo) in title.replace('\n',''),title
            if self.expected_path=='lib/': assert 'src/' not in title,title
        if callable(self.decision): self.decision=self.decision()
        return {'value':self.decision} if self.decision else {'cancelled':True}


def review(rpc,path,decision,**updates):
    fx=rpc.fixture
    fx.pages,fx.repo,fx.expected_path,fx.decision=[],rpc.repo,path,decision
    result=json.loads(rpc.tool('aw_plan',**{**PLAN,**updates}))
    assert fx.pages,result
    return result


def toggle(rpc,mode):
    rpc.send(type='prompt',id=mode,message='/builders '+mode)
    deadline=time.monotonic()+10
    while True:
        event=rpc.receive(deadline,'builders '+mode)
        if event.get('method')=='notify' and 'Builder launches '+mode in event.get('message',''): return


def approve(rpc,lanes):
    def no_grant():
        assert 'No approved project' in rpc.tool('builder_policy',action='inspect')
    toggle(rpc,'off')
    review(rpc,None,AGREE)
    no_grant()
    toggle(rpc,'on')
    assert review(rpc,None,AGREE,intent='plan')['intent']=='plan'
    rpc.tool('builder_policy',action='request',write=['src/'],expected_error='planning only')
    no_grant()
    assert review(rpc,'src/',AGREE)['planning']=='agreed'
    no_grant()
    assert review(rpc,'src/',None)['phase']=='Plan'
    no_grant()
    rpc.fixture.pages=[]
    rpc.fixture.decision=GRANT
    state=json.loads(rpc.tool('aw_progress',op='review'))
    assert 'saved' in state['builders'] and state['phase']=='Build' and not state['passed'],state
    assert not rpc.approved,'unexpected second confirmation'
    assert 'Implementation only' in rpc.tool('builder_policy',action='inspect')
    toggle(rpc,'off')


def restart(rpc,lanes):
    path,proposal=OUTPUTS['alpha']
    rpc.tool('subagent',agent='workflow-builder',task='No launch while paused',
             options={'builderLane':dict(id='paused',write=[path])},expected_error='off',**{'async':True})
    toggle(rpc,'on')
    rpc.launch('alpha',[SHARED,EXTRA],path)
    assert (lanes/'alpha/copy'/path).read_text()==proposal+'\n' and (rpc.repo/path).read_text()=='original\n'
    rpc.fixture.release.set()
    deadline=time.monotonic()+25
    while not (lanes/'alpha/native-retired').exists():
        rpc.receive(deadline,'private builder retirement',poll_files=True)
    assert json.loads(rpc.tool('builder_handoff',id='alpha'))['changed']==[path]
    assert 'covers' in review(rpc,None,AGREE,builders=dict(read=[SHARED],write=['src/']))['builders']
    assert 'saved' in review(rpc,'guide.txt',GRANT,builders=dict(read=['guide.txt'],write=['src/']))['builders']
    assert 'guide.txt' in rpc.tool('builder_policy',action='inspect')
    (rpc.repo/'src/check.sh').write_text('test -f src/left.txt\n')
    rpc.tool('builder_policy',action='request',write=['src/'],protect=[EXTRA],checks=[dict(id='fixed',script='src/check.sh')])
    expansion=dict(write=['src/','lib/'],create=['lib/'])
    review(rpc,'lib/',AGREE,builders=expansion)
    assert 'lib/' not in rpc.tool('builder_policy',action='inspect')
    assert 'saved' in review(rpc,'lib/',GRANT,builders=expansion)['builders']
    info=rpc.tool('builder_policy',action='inspect')
    assert all(k in info for k in ['lib/','src/',EXTRA,'fixed:','src/check.sh']),info
    for i,file in enumerate([EXTRA,'src/check.sh','outside']):
        rpc.tool('prepare_builder_lane',id=f'denied{i}',write=[file],expected_error='outside')
    assert 'copy' in rpc.tool('prepare_builder_lane',id='valid',write=['lib/new'],create=['lib/new'],tests=['fixed'])
    policy,=lanes.with_name('lanes.projects').glob('*.json')
    def revoke():
        data=json.loads(policy.read_text())
        data.update(status='revoked',generation='changed-by-operator')
        policy.write_text(json.dumps(data))
        return GRANT
    stale=review(rpc,'other/',revoke,builders={'write':['other/']})
    assert 'not saved' in stale['builders'] and stale['planning']=='agreed',stale
    assert 'revoked' in rpc.tool('builder_policy',action='inspect')
    review(rpc,None,AGREE)
    rpc.tool('write',path='independent',content='ok')
    assert (rpc.repo/'independent').read_text()=='ok'
    print('Pi: combined approval, plan-only, defer, restart, private worker without a plan, scope expansion, protection and revocation passed.')

if __name__=='__main__': main(Approval,approve,restart=restart)
