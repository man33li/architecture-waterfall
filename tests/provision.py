"""Prepare from a dedicated npm cache in the main shell, then use it in native workers."""
import base64
import hashlib
import io
import json
from pathlib import Path
import shlex
import sys
import tarfile
import time

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE/'omp'), str(HERE/'pi')]
from host import Host, call, text
from journey import Script, tools, messages
from worker_trial import Fixture, main, text as pi_text
from activation_trial import enable


def project(root, cache):
    pkg = {'name':'native-demo', 'version':'1.0.0', 'dependencies':{'demo-dep':'1.0.0'}, 'scripts':{'smoke':'node app.js'}}
    archive = io.BytesIO()
    with tarfile.open(mode='w:gz', fileobj=archive) as tar:
        for name,data in [('package.json', b'{"name":"demo-dep","version":"1.0.0"}'), ('index.js', b'module.exports=73;')]:
            entry = tarfile.TarInfo('package/'+name)
            entry.size = len(data)
            tar.addfile(entry, io.BytesIO(data))
    content = archive.getvalue()
    digest = hashlib.sha512(content)
    key = digest.hexdigest()
    file = cache/'_cacache/content-v2/sha512'/key[:2]/key[2:4]/key[4:]
    file.parent.mkdir(parents=True)
    file.write_bytes(content)
    (cache/'unrelated').write_text('not an input')
    dep = dict(version='1.0.0', resolved='https://registry.npmjs.org/demo-dep/-/demo-dep-1.0.0.tgz',
               integrity='sha512-'+base64.b64encode(digest.digest()).decode())
    (root/'package.json').write_text(json.dumps(pkg))
    (root/'package-lock.json').write_text(json.dumps(dict(lockfileVersion=3, packages={'':pkg,'node_modules/demo-dep':dep})))
    (root/'helper.js').write_text('module.exports = require("demo-dep");')
    (root/'helper.d.ts').write_text('export const unused: string;')
    (root/'tests').mkdir(exist_ok=True)
    (root/'tests/app.test.js').write_text('require("node:test")("real check",()=>{throw Error("intentional failure")});')
    (root/'app.js').write_text('''const fs=require('node:fs');
if (fs.existsSync('/prepared/cache/unrelated') || fs.existsSync('/home') ||
    Object.keys(require('node:os').networkInterfaces()).some(n=>n!=='lo')) process.exit(3);
console.log('offline-value',require('./helper.js'));
''')


def command(scope, host, cache):
    prep = json.loads(scope)['preparation']
    assert prep['host'] == host and {'stack':'npm','state':'missing'} in prep['targets'], prep
    return shlex.join(['node',prep['program'],host,'npm','--cache',str(cache)])


def verify(result):
    row=json.loads(result)
    assert row['passed'] and 'offline-value 73' in row['output'],row


class Omp(Script):
    checked=False
    def __call__(self,req):
        if 'aw_plan' in tools(req):return super().__call__(req) if self.queue else text('Received.')
        assert 'aw_work' in tools(req) and 'bash' not in tools(req)
        if req['messages'][-1]['role']=='user':return call('aw_work',{'op':'run','id':'npm-smoke'})
        rows=[m for m in req['messages'] if m['role']=='tool']
        if len(rows)==1:
            verify(messages(req,'tool'))
            return call('aw_work',{'op':'run','id':'node-test'})
        assert 'intentional failure' in messages(req,'tool') and not json.loads(rows[-1]['content'])['passed']
        self.checked=True
        return text('Verified.')


def omp():
    team=Omp()
    with Host(team,lambda e:{'data':{'level':'development'}},configured=True) as h:
        del h.env['AW_MODE']
        cache=h.tmp/'cache'
        project(h.root,cache)
        with h.rpc() as rpc:
            rpc.prompt('/aw-enable')
            cmd=command(team.tool(rpc,'aw_work',{'op':'scope'}),'omp',cache)
            assert 'Prepared npm' in team.tool(rpc,'bash',{'command':cmd})
        with h.rpc() as rpc:
            item=dict(name='Package',agent='aw-builder',task='Check prepared package',solutionSpace='one')
            team.prompt(rpc,'Check dependency',call('aw_scope',{'lanes':[dict(name='Package',write=['app.js'])]}),
                        call('task',dict(context='Offline only',tasks=[item])))
            assert team.checked and not (h.root/'node_modules').exists()
            team.tool(rpc,'aw_handoff',{'name':'Package'})
    print('OMP: main prepared a locked dependency; a fresh private builder consumed it offline.')


class Pi(Fixture):
    checked=False
    def select(self,event):
        return {'value':next(v for v in event['options'] if 'Trusted Development' in v)}
    def answer(self,req):
        if 'aw_plan' in tools(req):return super().answer(req)
        assert 'aw_work' in tools(req) and 'bash' not in tools(req)
        last=req['messages'][-1]
        if last['role']=='user':return 'offline','aw_work',{'op':'run','id':'npm-smoke'}
        if last['tool_call_id']=='offline':
            verify(pi_text(last))
            return 'denied','aw_work',{'op':'run','id':'node-test'}
        assert 'not approved' in pi_text(last),pi_text(last)
        self.checked=True
        return 'Verified.'


def setup(root,repo,env,fixture):
    del env['AW_MODE']
    project(repo,root/'cache')


def prepare(rpc,lanes):
    enable(rpc,True)
    cmd=command(rpc.tool('aw_work',op='scope'),'pi',lanes.parent/'cache')
    assert 'Prepared npm' in rpc.tool('bash',command=cmd)


def restart(rpc,lanes):
    rpc.tool('subagent',agent='workflow-builder',task='Check prepared package',**{'async':True},
             options={'builderLane':{'id':'package','write':['app.js'],'commands':['npm-smoke']}})
    deadline=time.monotonic()+35
    while not (lanes/'package/native-retired').exists():rpc.receive(deadline,'retirement',poll_files=True)
    assert rpc.fixture.checked and not (rpc.repo/'node_modules').exists()
    rpc.tool('builder_handoff',id='package')
    print('Pi: main prepared a locked dependency; a fresh private builder consumed it offline.')


if __name__=='__main__':
    if 'omp' in sys.argv or len(sys.argv)==1:omp()
    if 'pi' in sys.argv or len(sys.argv)==1:main(Pi,prepare,setup,restart)
