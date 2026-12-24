"""Real OMP with a default profile; no live config, checkout, session or provider."""
import json
import subprocess
from host import Host, REPO, text
from journey import Script, messages, tools
from workers import Team


def stage(h, mode, root):
    subprocess.run(['node', REPO/'scripts/omp/stage.mjs', mode, h.package, root],
                   env=h.env, check=True, timeout=5, stdout=subprocess.DEVNULL)


def active(script, h, rpc, expected):
    script.prompt(rpc, 'Which work is open?', text('Checked.'))
    req = h.requests[-1]
    assert messages(req,'system').count('Efficiency by design.') == int(expected)
    assert ('aw_inspect' in tools(req)) == expected
    assert ('aw_plan' in tools(req)) == expected
    if not expected:
        assert {'bash','write','task'} <= tools(req)
        assert not any(name.startswith('aw_') for name in tools(req))
        assert 'aw-builder' not in json.dumps(req['tools'])
    return messages(req,'user')


def automatic():
    script = Script()
    with Host(script, configured=True) as h:
        # Match a normal profile with no extension-dependent todo backend.
        profile = h.home/'.omp/agent/config.yml'
        config = json.loads(profile.read_text())
        config['todo'].pop('backend')
        profile.write_text(json.dumps(config))
        parent = h.home/'Projects'
        parent.mkdir(mode=0o700)
        stage(h, '--trust-parent', parent)
        left, right = parent/'First', parent/'Second app'
        for root in (left,right):
            root.mkdir(mode=0o700)
            (root/'rules').write_text('identical source')
        note = {'key':'decision','fact':'First project only','why':'Coverage','revisit':'Change','files':['rules']}
        del h.env['AW_MODE']
        before=set((h.package/'projects').iterdir())
        with h.rpc(root=left) as rpc:
            active(script,h,rpc,False)
            script.tool(rpc,'write',{'path':'homework.txt','content':'finished'})
            assert (left/'homework.txt').read_text()=='finished'
        assert before==set((h.package/'projects').iterdir())
        with h.rpc() as rpc:
            active(script,h,rpc,False)
        h.env['AW_MODE']='project'
        with h.rpc(root=left) as rpc:
            active(script,h,rpc,True)
            script.tool(rpc,'aw_remember',note)
            plan = json.loads(script.tool(rpc,'aw_plan',dict(goal='Build first report',artifact='out',inputs=['rules'],
                design='Use rules',criteria=['First report loads'],checks=[''])))
            session = rpc.session
            assert 'No builder grant' in script.tool(rpc,'aw_scope',{'lanes':[{'name':'Denied','write':['rules']}]},error=True)
            team = Team()
            h.respond = team
            team.launch(rpc,[('NoGrant','tester')])
            assert not team.seen and 'No approved test driver' in messages(h.requests[-1],'user')
            h.respond = script
        with h.rpc(root=right) as rpc:
            context = active(script,h,rpc,True)
            assert note['fact'] not in context and plan['run'] not in context
            data = json.loads(script.tool(rpc,'aw_inspect',{'include':['memory','plans','verification']}))
            assert not data['memory']['notes'] and not data['plans'] and data['verification'] is None
            script.tool(rpc,'aw_remember',dict(note,fact='Second project only'))
        del h.env['AW_MODE']
        with h.rpc(root=left) as rpc:
            assert note['fact'] not in active(script,h,rpc,False)
        with h.rpc(root=left,session=session) as rpc:
            context = active(script,h,rpc,True)
            assert context.count(note['fact']) == 1 and 'Second project only' not in context
            assert json.loads(script.tool(rpc,'aw_progress',{'op':'status'}))['run'] == plan['run']
        with h.rpc(root=left,flags=['--continue']) as rpc:
            assert plan['run'] in active(script,h,rpc,True)
        h.env['AW_MODE']='ordinary'
        with h.rpc(root=left) as rpc:
            assert plan['run'] not in active(script,h,rpc,False)
        h.env['AW_MODE']='project'
        with h.rpc(root=right,flags=['--extension',h.package,'--skill',REPO]) as rpc:
            assert active(script,h,rpc,True).count('Second project only') == 1
            assert 'skill://architecture-waterfall' not in messages(h.requests[-1],'system')
        with h.rpc(root=left,flags=['--no-extensions']) as rpc:
            assert note['fact'] not in active(script,h,rpc,False)
            assert not any(c['name'].startswith('aw-') for c in rpc.send('get_available_commands')['data']['commands'])
            assert 'aw-builder' not in json.dumps(h.requests[-1]['tools'])
        outside = h.tmp/'outside'
        outside.mkdir()
        link = parent/'escape'
        link.symlink_to(outside, target_is_directory=True)
        nested = left/'subdir'
        nested.mkdir()
        unsafe = parent/'shared'
        unsafe.mkdir()
        unsafe.chmod(0o777)
        stage(h,'--remove',right)
        left.rename(parent/'previous')
        left.mkdir(mode=0o700)
        (left/'rules').write_text('identical source')
        for root in (link, parent/'previous/subdir', unsafe, right, left):
            with h.rpc(root=root) as rpc:
                context = active(script,h,rpc,False)
                assert note['fact'] not in context and 'Second project only' not in context
        parent.rename(h.home/'old-parent')
        parent.mkdir(mode=0o700)
        fresh = parent/'fresh'
        fresh.mkdir(mode=0o700)
        with h.rpc(root=fresh) as rpc:
            active(script,h,rpc,False)
    print('OMP: ordinary startup, explicit project launch, --continue, resume, isolated memory, exclusions, identity checks and --no-extensions passed.')


if __name__ == '__main__':
    automatic()
