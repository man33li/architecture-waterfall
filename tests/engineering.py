"""Same visible correction, source board, compiler and language service on both hosts."""
import json
import subprocess
import tempfile
import time
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
ENTRY='src/app.ts'
LIB='src/units.ts'
CASE='src/app.test.ts'
NESTED='work/subproject/odd-layout/total.ts'
NESTED_CASE='work/subproject/tests/total.test.ts'
CODE='import { value } from "./units.js";\nexport const answer: number = "wrong";\n'
FIXED=CODE.replace('"wrong"','value')
SCOPE=dict(read=['src/'],write=[ENTRY],create=[])
ROLES=['scout','builder','reviewer']


def prepare(root,repo,env,host,automatic=False):
    (repo/'src').mkdir(exist_ok=True)
    (repo/ENTRY).write_text(CODE)
    (repo/LIB).write_text('export const value = 42;\n')
    (repo/'src/unrelated.ts').write_text('throw Error("unrelated");')
    (repo/'src/key.pem').write_text('not an input')
    (repo/'src/link.ts').symlink_to(repo/'outside')
    (repo/'outside').write_text('private-outside-canary')
    for name,body in [(NESTED,'export const total = 41 + 1;'),
                      (NESTED_CASE,'if (total !== 42) throw Error("bad total");'),
                      ('work/subproject/.git/config.ts','private-outside-canary'),
                      ('work/subproject/dist/result.ts','private-outside-canary')]:
        (repo/name).parent.mkdir(parents=True,exist_ok=True)
        (repo/name).write_text(body)
    (repo/CASE).write_text('''import { answer } from "./app.js";
declare const process: { getBuiltinModule(name: string): any; env: { HOME: string } };
const fs=process.getBuiltinModule("fs");
if (answer!==42 || fs.existsSync("/work/outside") || fs.existsSync("/work/src/key.pem") || process.env.HOME!=="/tmp") throw Error("incorrect or unsafe");
console.log("checked-answer",answer);
''')
    if automatic:return
    build='tsc --skipLibCheck --outDir /tmp/js src/app.test.ts; cd /tmp/js; '
    commands={'compile':dict(kind='build',argv=['/usr/bin/tsc','--noEmit','--skipLibCheck',CASE],seconds=90),
        'ts-debug':dict(kind='debug',argv=['/usr/bin/bash','-ec',build+'node --trace-uncaught --test'],seconds=90),
        'ts-test':dict(kind='test',argv=['/usr/bin/bash','-ec',build+'node --test'],seconds=90)}
    program={'read':[ENTRY,LIB,CASE],'language':{'protocol':'tsserver','argv':['/usr/bin/tsserver','--disableAutomaticTypingAcquisition']},'commands':commands}
    builder={**program,'commands':{**commands,'unassigned':commands['ts-test']}}
    policy=root/'engineering.json'
    policy.write_text(json.dumps({'root':str(repo),'roles':{'main':{'read':[LIB]},'builder':builder,'scout':{'read':[LIB]},'reviewer':program}}))
    policy.chmod(0o600)
    subprocess.run(['node',ROOT/'scripts/workbench/policy.mjs','approve',host,repo,policy],env=env,check=True)


class Workload:
    def __init__(self,automatic,setup_seconds):
        self.automatic=automatic
        self.setup_seconds=setup_seconds
        self.lane=dict(write=[ENTRY],discovery='imports')
        if not automatic:self.lane['commands']=['compile','ts-test','ts-debug']
        self.calls=[]
        self.wire=[]
        self.runs=[]
        self.started=time.monotonic()
        self.steps={name:self.actions(name) for name in ROLES}
        self.done=set()
        self.searches=[]

    def respond(self,role,request):
        names={t['function']['name'] for t in request['tools']}
        assert 'aw_work' in names and not names.intersection({'bash','write','edit','eval','subagent','task','aw_verdict'}),names
        self.wire.append(json.dumps({k:request[k] for k in ['messages','tools']},separators=(',',':')))
        assert 'private-outside-canary' not in self.wire[-1]
        last=request['messages'][-1]
        payload=last['content']
        if isinstance(payload,list): payload=''.join(p.get('text','') for p in payload)
        try:
            action=self.steps[role].send(payload if last['role']=='tool' else None)
        except StopIteration:
            self.done.add(role)
            return None
        self.calls.append(action)
        if action['op']=='search': self.searches.append(action['query'])
        return action

    def actions(self,role):
        if role=='scout':
            rows=json.loads((yield dict(op='search',query='export const value')))
            assert rows[0]['path']==LIB and rows[0]['line']==1,rows
            assert json.loads((yield dict(op='share',kind='dependency',path=LIB,line=1)))['posted']
            denied=yield dict(op='run',id='compile')
            assert 'not approved' in denied,denied
            return
        memory=json.loads((yield dict(op='memory')))
        assert any(f['role']=='scout' and f['kind']=='dependency' and f['path']==LIB for f in memory['findings']),memory
        assert any(f['role']=='main' and 'integer' in f['note'] for f in memory['findings']),memory
        scope=json.loads((yield dict(op='scope')))
        expected=[ENTRY,LIB,CASE]
        if role=='reviewer' and self.automatic:expected.extend(['src/unrelated.ts',NESTED,NESTED_CASE])
        assert sorted(scope['files'])==sorted(expected),scope
        if role=='reviewer':
            if self.automatic:
                source=json.loads((yield dict(op='read',path=NESTED)))
                assert source[0]['text']=='export const total = 41 + 1;',source
                tests=json.loads((yield dict(op='search',query='total !==',path='work/subproject/tests/')))
                assert [(row['path'],row['line']) for row in tests]==[(NESTED_CASE,1)],tests
                assert 'private write target' in (yield dict(op='edit',path=NESTED,oldText='41',newText='42'))
            else:
                assert 'Outside' in (yield dict(op='read',path=NESTED))
            refused=yield dict(op='edit',path=ENTRY,oldText='value;',newText='0;')
            assert 'private write target' in refused,refused
        else:
            assert 'not approved' in (yield dict(op='run',id='unassigned'))
            assert 'Outside' in (yield dict(op='read',path='src/unrelated.ts'))
            assert 'Outside' in (yield dict(op='read',path=NESTED))
            assert 'Outside' in (yield dict(op='read',path='../outside'))
            assert 'private write target' in (yield dict(op='edit',path=LIB,oldText='42',newText='0'))
            assert 'unique match' in (yield dict(op='edit',path=ENTRY,oldText='wrong-text',newText='0'))
            check=json.loads((yield dict(op='run',id='compile')))
            assert check['passed'] is False and '2322' in check['output'],check
            before=json.loads((yield dict(op='diagnostics',path=ENTRY)))
            assert any(r.get('code')==2322 for r in before['answer']),before
            assert json.loads((yield dict(op='edit',path=ENTRY,oldText='"wrong"',newText='value')))['private']
        for op in ['definition','references']:
            result=json.loads((yield dict(op=op,path=ENTRY,line=2,column=32)))
            assert LIB in json.dumps(result['answer']),result
        after=json.loads((yield dict(op='diagnostics',path=ENTRY)))
        assert not after['answer'],after
        for test in ['compile','ts-test','ts-debug']:
            row=json.loads((yield dict(op='run',id=test)))
            assert row['exit']==0 and row['passed'],row
            if test!='compile':assert 'checked-answer 42' in row['output'],row
            self.runs.append(row)

    def report(self,host):
        elapsed=time.monotonic()-self.started
        assert self.done==set(ROLES) and len(self.runs)==6,self.done
        with tempfile.TemporaryDirectory() as d:
            file=Path(d)/'frames.txt'
            file.write_text('\n'.join(self.wire))
            data=json.loads(subprocess.check_output(['omp','toks',file,'--json'],timeout=10))
            tokens=next(e['tokens'] for e in data['encodings'] if e['name']=='o200k_base')
        print(json.dumps(dict(host=host,mode='development' if self.automatic else 'manual',setup_seconds=round(self.setup_seconds,3),
            delivery_seconds=round(elapsed,3),worker_requests=len(self.wire),
            worker_input_o200k=tokens,tool_calls=len(self.calls),duplicate_searches=len(self.searches)-len(set(self.searches)),
            searches=len(self.searches),successful_check_setup_ms=round(sum(r['setupMs'] for r in self.runs),2),
            successful_check_wall_ms=round(sum(r['elapsedMs'] for r in self.runs),2))))
