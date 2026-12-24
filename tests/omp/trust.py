import json
import fcntl
import os
import subprocess
from pathlib import Path
from host import Host,call,text
from journey import Script,grant
from engineering_trial import Team
from workers import Team as ReaderTeam, last


class Worker(Team):
    def __call__(self,req):
        names={t['function']['name'] for t in req.get('tools',[])}
        if 'aw_plan' in names or 'bash' in names: return Script.__call__(self,req) if self.queue else text('Received.')
        assert 'aw_work' in names and 'bash' not in names
        last=req['messages'][-1]
        if last['role']=='user': return call('aw_work',dict(op='edit',path='src/demo.py',oldText='broken',newText='fixed'))
        row=json.loads(last['content'])
        if row.get('edited'):
            if self.private:return text('Proposed.')
            return call('aw_work',dict(op='run',id='python-build'))
        assert row['passed'],row
        self.built=True
        return text('Compiled.')


def reader_transition():
    decisions=iter(['read','development'])
    team=ReaderTeam()
    with Host(team,lambda event: {'data':{'level':next(decisions)}},configured=True) as h:
        (h.root/'app.py').write_text('print(42)')
        with h.rpc() as parent, h.rpc() as operator:
            parent.prompt('/aw-enable')
            completed=[]
            def old_reader():
                yield
                req=yield call('aw_work',dict(op='scope'))
                assert not json.loads(last(req))['commands']
                operator.prompt('/aw-trust')
                req=yield call('aw_work',dict(op='run',id='python-build'))
                assert 'authorization changed' in last(req),last(req)
                completed.append('old')
                yield text('New assignment required.')
            def new_reader():
                yield
                req=yield call('aw_work',dict(op='run',id='python-build'))
                assert json.loads(last(req))['passed'],last(req)
                completed.append('new')
                yield text('Compiled.')
            team.add('Old',old_reader())
            team.launch(parent,[('Old','reviewer')])
            team.add('New',new_reader())
            team.launch(parent,[('New','reviewer')])
            assert completed==['old','new'],completed
    print('OMP: changing access in another session denied the old reviewer; a new assignment compiled.')


def recovery():
    script=Script()
    with Host(script,lambda event: {'data':{'level':'development'}},configured=True) as h:
        del h.env['AW_MODE']
        for file in ['dead.py','live.py']:(h.root/file).write_text('pass')
        reserve=['node','--input-type=module','-e',"""
          const {holdInline}=await import(process.argv[1]);
          const release=holdInline(process.cwd(),'prior',[process.argv[2]]);
          if(process.argv[2]==='live.py'){
            console.log('reserved');
            process.stdin.resume().on('end',release);
          }""",str(h.package/'workspace.mjs')]
        subprocess.run([*reserve,'dead.py'],cwd=h.root,env=h.env,check=True,timeout=5)
        with subprocess.Popen([*reserve,'live.py'],cwd=h.root,env=h.env,stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE,text=True) as owner:
            try:
                assert owner.stdout.readline().strip()=='reserved'
                with h.rpc() as rpc:
                    rpc.prompt('/aw-enable')
                    script.tool(rpc,'write',dict(path='dead.py',content='print(1)'))
                    assert (h.root/'dead.py').read_text()=='print(1)'
                    assert 'conflict' in script.tool(rpc,'write',dict(path='live.py',content='print(2)'),error=True)
                    assert (h.root/'live.py').read_text()=='pass'
            finally:
                owner.stdin.close()
                owner.wait(timeout=5)
    print('OMP: in-session activation released dead reservations and preserved live ones.')


def run():
    team=Worker()
    team.built=False
    decisions=[]
    def answer(event):
        assert event['method']=='form' and 'Project authorization' in event['html'],event
        assert 'Python' in event['html'] and str(expected) in event['html']
        decision=decisions.pop(0)
        return {'data':{'level':decision}} if decision else {'cancelled':True}
    with Host(team,answer,configured=True) as h:
        del h.env['AW_MODE']
        expected=h.tmp/'new'
        expected.mkdir()
        (expected/'app.py').write_text('print(42)')
        with h.rpc(root=expected) as rpc:
            decisions.extend([None,'development','development'])
            rpc.prompt('/aw-trust')
            team.prompt(rpc,'Inspect available tools',text('Seen.'))
            assert 'aw_work' not in {t['function']['name'] for t in h.requests[-1]['tools']}
            state=Path(h.env['XDG_STATE_HOME'])/'architecture-waterfall/engineering'
            state.parent.mkdir(mode=0o700,exist_ok=True)
            state.mkdir(mode=0o700,exist_ok=True)
            fd=os.open(state,os.O_RDONLY)
            try:
                fcntl.flock(fd,fcntl.LOCK_EX)
                rpc.prompt('/aw-trust')
                team.prompt(rpc,'Check failed enrollment',text('Checked.'))
                assert 'aw_work' not in {t['function']['name'] for t in h.requests[-1]['tools']}
            finally:os.close(fd)
            rpc.prompt('/aw-enable')
            assert any(c['id']=='python-app' for c in json.loads(team.tool(rpc,'aw_work',dict(op='scope')))['commands'])
        h.env['AW_MODE']='ordinary'
        with h.rpc(root=expected) as rpc:
            team.prompt(rpc,'Office work',text('Ready.'))
            assert not any(t['function']['name'].startswith('aw_') for t in h.requests[-1]['tools'])
            team.tool(rpc,'write',dict(path='report.txt',content='ready'))
            assert (expected/'report.txt').read_text()=='ready'
        del h.env['AW_MODE']
        with h.rpc(root=expected) as rpc:
            assert any(c['id']=='python-app' for c in json.loads(team.tool(rpc,'aw_work',dict(op='scope')))['commands'])
        h.env['AW_MODE']='project'
        expected=h.root
        (h.root/'src').mkdir()
        (h.root/'src/demo.py').write_text('print("broken")\n')
        (h.root/'src/private.py').write_text('must not leak')
        def choose(mode):
            decisions.append(mode)
            rpc.prompt('/aw-trust')
            assert not decisions
        def scope():return json.loads(team.tool(rpc,'aw_work',dict(op='scope')))
        def lane(file):return dict(lanes=[dict(name='Local',write=[file])])
        with h.rpc() as rpc:
            assert not scope()['commands']
            choose(None)
            assert not scope()['commands']
            choose('read')
            assert scope()['files']==['src/demo.py']
            team.tool(rpc,'write',dict(path='blocked',content='no'),error=True)
            team.tool(rpc,'aw_scope',lane('src/demo.py'),error=True)
            choose('edits')
            team.tool(rpc,'write',dict(path='blocked',content='no'),error=True)
            team.tool(rpc,'bash',dict(command='touch blocked'),error=True)
            team.private=True
            task=dict(name='Local',agent='aw-builder',task='Edit privately',solutionSpace='One edit')
            team.prompt(rpc,'Private work',call('aw_scope',lane('src/demo.py')),call('task',dict(context='Propose',tasks=[task])))
            changes=json.loads(team.tool(rpc,'aw_handoff',dict(name='Local')))['changes']
            assert changes==[dict(path='src/demo.py',content='print("fixed")\n')] and 'broken' in (h.root/'src/demo.py').read_text()
            team.private=False
            assert not scope()['commands']
            choose('checks')
            assert scope()['commands']
            assert json.loads(team.tool(rpc,'aw_work',dict(op='run',id='python-build')))['passed']
            assert 'does not allow' in team.tool(rpc,'task',dict(context='Observe',tasks=[dict(task,agent='aw-tester')]),error=True)
            team.tool(rpc,'aw_scope',lane('src/demo.py'),error=True)
            choose('development')
        del h.env['AW_MODE']
        with h.rpc() as rpc:
            assert any(c['id']=='python-build' for c in scope()['commands'])
            for f in ['src/secret.py','src/test_demo.py','../other.py']:
                team.tool(rpc,'aw_scope',lane(f),error=True)
            task=dict(name='Local',agent='aw-builder',task='Correct the source and compile',solutionSpace='One edit')
            team.prompt(rpc,'Local work',call('aw_scope',lane('src/demo.py')),call('task',dict(context='Propose',tasks=[task])))
            assert team.built and 'broken' in (h.root/'src/demo.py').read_text()
            changes=json.loads(team.tool(rpc,'aw_handoff',dict(name='Local')))['changes']
            assert changes==[dict(path='src/demo.py',content='print("fixed")\n')],changes
            choose('revoked')
            assert not scope()['commands']
            team.tool(rpc,'aw_scope',lane('src/demo.py'),error=True)
        assert not (h.root/'blocked').exists()
        for mode in [None,'ordinary']:
            if mode:h.env['AW_MODE']=mode
            with h.rpc() as rpc:
                assert 'broken' in team.tool(rpc,'read',dict(path='src/demo.py'))
                assert not any(t['function']['name'].startswith('aw_') for t in h.requests[-1]['tools'])
                team.tool(rpc,'write',dict(path='blocked',content='no'),error=True)
                assert not (h.root/'blocked').exists()
        del h.env['AW_MODE']
        grant(h,dict(builders=dict(read=[],write=['src/demo.py'],create=[],protect=['src/other.py'])))
        with h.rpc() as rpc:
            choose('development')
            team.tool(rpc,'aw_scope',lane('src/other.py'),error=True)
            assert scope()['files']==['src/demo.py']
            rpc.prompt('/aw-builders revoke')
            choose('development')
            team.tool(rpc,'aw_scope',lane('src/demo.py'),error=True)
    print('OMP: explicit trust, cancel, custom, restart, autonomous compile, protected scope, revoke and prior denials passed.')

if __name__=='__main__':
    reader_transition()
    recovery()
    run()
