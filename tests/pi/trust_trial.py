import json
import time
from worker_trial import Fixture,main,text

class Trust(Fixture):
    def select(self,event):
        assert 'Waterfall project authorization' in event['title'] and 'Python' in event['title'],event
        assert event['options'][0].startswith('Cancel')
        return {'value':next(v for v in event['options'] if self.choice in v)} if self.choice else {'cancelled':True}

    def answer(self,req):
        tools={t['function']['name'] for t in req.get('tools',[])}
        if 'aw_plan' in tools:return super().answer(req)
        assert 'builder_write' in tools and 'aw_work' in tools and 'bash' not in tools
        last=req['messages'][-1]
        if last['role']=='user':return 'edit','aw_work',dict(op='edit',path='src/demo.py',oldText='broken',newText='fixed')
        row=json.loads(text(last))
        if row.get('edited'):
            if getattr(self,'choice',None)=='private edits':return 'Proposed.'
            return 'compile','aw_work',dict(op='run',id='python-build')
        assert row['passed'],row
        self.built=True
        return 'Compiled.'


def choose(rpc,mode):
    rpc.fixture.choice=mode
    rpc.send(type='prompt',id='trust',message='/aw-trust')
    deadline=time.monotonic()+15
    while True:
        event=rpc.receive(deadline,'trust dialog')
        if event.get('method')=='notify':
            assert ('Workspace saved:' if mode else 'access unchanged') in event['message'],event
            return


def scope(rpc):return json.loads(rpc.tool('aw_work',op='scope'))


def start(rpc,lanes):
    (rpc.repo/'src/demo.py').write_text('print("broken")\n')
    (rpc.repo/'src/secret.py').write_text('must not leak')
    assert not scope(rpc)['commands']
    choose(rpc,None)
    assert not scope(rpc)['commands']
    choose(rpc,'Read-only')
    assert scope(rpc)['files']==['src/demo.py'],scope(rpc)
    rpc.tool('write',path='blocked',content='no',expected_error='does not allow')
    choose(rpc,'private edits')
    rpc.tool('write',path='blocked',content='no',expected_error='does not allow')
    rpc.tool('bash',command='touch blocked',expected_error='does not allow')
    rpc.tool('prepare_builder_lane',id='denied',write=['src/demo.py'],tests=['legacy'],expected_error='exclude check execution')
    assert not scope(rpc)['commands']
    rpc.tool('subagent',agent='workflow-builder',task='Edit privately',**{'async':True},
        options={'builderLane':{'id':'edit','write':['src/demo.py']}})
    deadline=time.monotonic()+30
    while not (lanes/'edit/native-retired').exists():rpc.receive(deadline,'builder',poll_files=True)
    assert '+print("fixed")' in json.loads(rpc.tool('builder_handoff',id='edit'))['changes'][0]['diff']
    assert 'broken' in (rpc.repo/'src/demo.py').read_text()
    choose(rpc,'isolated checks')
    assert scope(rpc)['commands']
    assert json.loads(rpc.tool('aw_work',op='run',id='python-build'))['passed']
    rpc.tool('subagent',agent='workflow-tester',task='Use driver',expected_error='does not allow',**{'async':True})
    rpc.tool('prepare_builder_lane',id='no',write=['src/demo.py'],expected_error='does not allow')
    choose(rpc,'Trusted Development')


def restart(rpc,lanes):
    assert any(c['id']=='python-build' for c in scope(rpc)['commands'])
    for i,file in enumerate(['src/secret.py','src/test_demo.py','../other.py']):
        rpc.tool('prepare_builder_lane',id='bad'+str(i),write=[file],expected_error='eligible')
    rpc.tool('subagent',agent='workflow-builder',task='Fix and compile privately',**{'async':True},
        options={'builderLane':{'id':'local','write':['src/demo.py']}})
    deadline=time.monotonic()+30
    while not (lanes/'local/native-retired').exists():rpc.receive(deadline,'builder',poll_files=True)
    assert rpc.fixture.built and 'broken' in (rpc.repo/'src/demo.py').read_text()
    diff=json.loads(rpc.tool('builder_handoff',id='local'))['changes'][0]['diff']
    assert '+print("fixed")' in diff,diff
    choose(rpc,'Revoke')
    assert not scope(rpc)['commands']
    rpc.tool('prepare_builder_lane',id='no',write=['src/demo.py'],expected_error='does not allow')
    assert not (rpc.repo/'blocked').exists()
    print('Pi: single native authorization, cancellation, read-only and custom limits, automatic compile, restart and revocation passed.')

if __name__=='__main__': main(Trust,start,restart=restart)
