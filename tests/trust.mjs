import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {discover,eligible,inputsFor} from '../scripts/workbench/discovery.mjs';
import {baseline,trustFor,saveTrust,workspaceBuilders,rightsFor} from '../scripts/workbench/policy.mjs';
import {workspace} from '../scripts/workbench/index.mjs';
import {digest} from '../scripts/workbench/source.mjs';
import {projectMode,restriction,registerTrust,workspaceGuard} from '../scripts/workbench/trust.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'workspace-test-'));
process.env.XDG_STATE_HOME=path.join(dir,'private');
process.on('exit',()=>fs.rmSync(dir,{recursive:true,force:true}));
function create(name,files) {
  const root=path.join(dir,name);
  for (const [file,text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
    fs.writeFileSync(path.join(root,file),text);
  }
  return root;
}
function decide(root,host,mode,prior={}) {
  return saveTrust(root,host,baseline(root,host),mode,prior);
}
const inspect=(root,host)=>workspace({root,host,role:'main',session:'s',reject:()=>{}});

test('one decision, no implicit authority or stale/replaced-directory reuse',()=>{
  const root=create('first',{'src/main.ts':'export const value=1','src/test.ts':'protected','src/secret.ts':'private','package.json':JSON.stringify({scripts:{postinstall:'touch '+dir+'/unsafe'}})});
  fs.symlinkSync(dir,path.join(root,'src/outside'));
  const before=baseline(root,'pi');
  assert.equal(rightsFor(root,'pi','main'),undefined);
  const scope=discover(root);
  assert(!fs.existsSync(dir+'/unsafe'));
  assert(scope.language && scope.commands.compile && !scope.commands.postinstall);
  assert(!eligible('src/secrets/config.ts') && !eligible('src/test.ts',true) && !eligible('../outside.ts'));
  assert(!eligible('src/credentials.json') && !eligible('src/deploy/publish.sh'));
  decide(root,'pi','development');
  assert.deepEqual(workspaceBuilders(root,'pi').write,['src/']);
  assert(!rightsFor(root,'omp','main'));
  assert.throws(()=>saveTrust(root,'pi',before,'development',{}),/changed/);
  const limited={read:[],write:['src/main.ts'],create:[],protect:['src/test.ts']};
  assert.equal(workspaceBuilders(root,'pi',limited),limited);
  decide(root,'pi','read');
  assert(!workspaceBuilders(root,'pi',limited));
  assert(!rightsFor(root,'pi','builder').commands);
  assert.match(restriction(trustFor(root,'pi'),{toolName:'bash'}),/does not allow/);
  decide(root,'pi','development',{restricted:true});
  assert(!workspaceBuilders(root,'pi'));
  fs.renameSync(root,root+'-previous');fs.mkdirSync(root);
  assert.equal(trustFor(root,'pi').mode,'revoked');
  assert(!rightsFor(root,'pi','main'));
});

test('ordinary launches preserve host tools and cannot undo a restriction or select a replaced project',()=>{
  const previous=process.env.AW_MODE;
  try {
    for (const host of ['pi','omp']) {
      delete process.env.AW_MODE;
      const root=create('mode-'+host,{'app.py':'print(1)'});
      const ctx={cwd:dir,isProjectTrusted:()=>true};
      assert.equal(projectMode(dir,host,false),false);
      assert.equal(workspaceGuard(ctx,host,{toolName:'write'},false),undefined);
      ctx.cwd=root;
      assert.equal(projectMode(root,host,false),false);
      assert.equal(projectMode(root,host,true),true);
      decide(root,host,'read');
      assert.equal(projectMode(root,host,false),true);
      process.env.AW_MODE='ordinary';
      assert.equal(projectMode(root,host,true),false);
      assert.equal(workspaceGuard(ctx,host,{toolName:'write'},false).block,true);
      decide(root,host,'development');
      fs.renameSync(root,root+'-old');fs.mkdirSync(root);
      process.env.AW_MODE='project';
      assert.equal(projectMode(root,host,true),false);
      assert.equal(workspaceBuilders(root,host),undefined);
    }
  } finally {
    if (previous===undefined) delete process.env.AW_MODE;
    else process.env.AW_MODE=previous;
  }
});

test('a malformed workspace decision is unavailable, not a replacement or a permission grant',async()=>{
  for (const host of ['pi','omp']) {
    const root=create('invalid-'+host,{'app.py':'print(1)'});
    const saved=decide(root,host,'development');
    const file=path.join(process.env.XDG_STATE_HOME,'architecture-waterfall/engineering',host+'-'+digest(root)+'.json.trust');
    const events=new Map();
    let row;
    const ctx={cwd:root,hasUI:true,isProjectTrusted:()=>true,ui:{setWidget:(_,lines)=>{row=lines?.[0];}}};
    registerTrust({on:(name,fn)=>events.set(name,fn),registerCommand(){}},
      {host,active:()=>projectMode(root,host,true)});
    const render=()=>events.get('session_start')({},ctx);
    try {
      render();
      assert.match(row,/ON.*Trusted Development/);
      for (const patch of [{mode:'unsupported'},{version:2},{generation:'replaced'},{identity:null},
        {identity:'0'+saved.identity},{identity:'0:18446744073709551616'},{root:root+'-other'}]) {
        fs.writeFileSync(file,JSON.stringify({...saved,...patch}));
        render();
        assert.match(row,/OFF.*Unavailable/);
        assert.equal(workspaceGuard(ctx,host,{toolName:'write'},false).block,true);
        assert(!rightsFor(root,host,'reviewer') && !workspaceBuilders(root,host));
      }
      fs.writeFileSync(file,'{');
      render();
      assert.match(row,/OFF.*Unavailable/);
      assert.equal(workspaceGuard(ctx,host,{toolName:'write'},false).block,true);
      fs.writeFileSync(file,JSON.stringify(saved));
      fs.renameSync(root,root+'-old');
      fs.mkdirSync(root);
      render();
      assert.match(row,/OFF.*Checkout changed/);
      assert.equal(workspaceGuard(ctx,host,{toolName:'write'},false),undefined);
      assert(!rightsFor(root,host,'reviewer') && !workspaceBuilders(root,host));
    } finally {events.get('session_shutdown')({},ctx);}
  }
});

test('idle decision updates follow a replaced state directory and detach on shutdown',async()=>{
  const previous=process.env.XDG_STATE_HOME;
  const state=path.join(dir,'watch-parent/state'), root=create('watch-root',{'app.py':'pass'});
  process.env.XDG_STATE_HOME=state;
  const events=new Map();
  let row, resolve;
  const ctx={cwd:root,hasUI:true,isProjectTrusted:()=>true,ui:{setWidget:(_,lines)=>{
    row=lines?.[0];
    resolve?.(row);
  }}};
  registerTrust({on:(name,fn)=>events.set(name,fn),registerCommand(){}},{host:'pi',active:()=>false});
  try {
    decide(root,'pi','read');
    events.get('session_start')({},ctx);
    assert.match(row,/OFF.*Read-only/);
    for (const [name,mode,label] of [['architecture-waterfall','development','Trusted Development'],
                                    ['architecture-waterfall/engineering','revoked','Revoked'],
                                    ['','read','Read-only'],['..','checks','Custom: checks']]) {
      const update=new Promise(done=>{resolve=value=>{if (value?.endsWith(label)) done(value);};});
      fs.renameSync(path.join(state,name),path.join(dir,mode+'-prior'));
      decide(root,'pi',mode);
      let timer;
      try {
        const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Idle widget still shows '+row)),4000);});
        assert.equal(await Promise.race([update,timeout]),'/aw-enable: OFF  |  /aw-trust: '+label);
      } finally {clearTimeout(timer);}
    }
  } finally {
    events.get('session_shutdown')({},ctx);
    process.env.XDG_STATE_HOME=previous;
  }
  assert.equal(row,undefined);
});

test('ordinary Pi retains lifecycle controls, not delegation or writes, under existing restrictions',()=>{
  const root=create('controls',{'app.py':'print(1)'});
  const ctx={cwd:root,isProjectTrusted:()=>true};
  const guard=input=>workspaceGuard(ctx,'pi',{toolName:'subagent',input},false);
  for (const mode of ['read','checks','edits','revoked']) {
    decide(root,'pi',mode);
    for (const action of ['status','result','stop']) {
      assert.equal(guard({action,id:'known'}),undefined);
      assert.equal(guard({action,id:'known',task:'launch'}).block,true);
    }
    assert.equal(guard({action:'status',options:{view:'fleet'}}),undefined);
    assert.equal(guard({agent:'sol',task:'launch'}).block,true);
    assert.equal(workspaceGuard(ctx,'pi',{toolName:'write'},false).block,true);
  }
});

test('failed enrollment leaves no new authority, even when a previous decision exists',()=>{
  const root=create('registration',{'app.py':'print(1)'});
  const fail=()=>{throw Error('Registration changed');};
  for(const previous of [undefined,decide]) {
    if(previous) previous(root,'omp','read');
    const before=baseline(root,'omp');
    assert.throws(()=>saveTrust(root,'omp',before,'development',{},fail),/Registration changed/);
    assert.deepEqual(baseline(root,'omp'),before);
    assert(!workspaceBuilders(root,'omp'));
  }
});

test('discover developer stacks without invoking untrusted manifests or wrappers',()=>{
  const root=create('stacks',{'Cargo.toml':'','pubspec.yaml':'','build.gradle.kts':'','go.mod':'','Makefile':'','CMakeLists.txt':'','pyproject.toml':'','src/app.kt':'','src/component.ts':'','gradlew':'touch '+dir+'/executed'});
  const {stacks,commands}=discover(root);
  for (const stack of ['TypeScript','Python','Rust','C/C++','Make','Go','Dart/Flutter','Gradle/Android']) assert(stacks.includes(stack),stack);
  assert(!fs.existsSync(dir+'/executed'));
  assert(!Object.values(commands).some(c=>c.argv[0].includes(root)));
});

test('a stale or plan-only dialog cannot authorize development',async()=>{
  const root=create('dialog',{'app.py':'print(1)'});
  let command,held=true,notice,status;
  const events=new Map();
  registerTrust({on:(name,handler)=>events.set(name,handler),registerCommand:(_,c)=>{command=c;}},
    {host:'pi',enabled:()=>true,active:()=>true,prior:()=>({}),held:()=>held});
  const ctx={cwd:root,hasUI:true,isProjectTrusted:()=>true,hasPendingMessages:()=>false,sessionManager:{getSessionId:()=>1},
    ui:{setWidget:(_,rows)=>{status=rows?.[0];},notify:s=>{notice=s;},select:(_,choices)=>{
      assert.equal(choices.some(c=>c.includes('Trusted Development')), !held);
      if (!held) decide(root,'pi','revoked');
      return 'Waterfall + Trusted Development — remember for this project';
    }}};
  await command.handler('',ctx);
  assert.equal(trustFor(root,'pi'),undefined);
  held=false;
  await command.handler('',ctx);
  assert.match(notice,/changed during review/);
  assert.equal(trustFor(root,'pi').mode,'revoked');
  assert.match(status,/\/aw-enable: ON.*\/aw-trust: Revoked/);
  decide(root,'pi','edits');
  events.get('before_agent_start')({},ctx);
  assert.match(status,/\/aw-trust: Custom: edits/);
  decide(root,'pi','checks');
  events.get('agent_settled')({},ctx);
  assert.match(status,/\/aw-trust: Custom: checks/);
  ctx.isProjectTrusted=()=>false;
  events.get('session_tree')({},ctx);
  assert.match(status,/\/aw-enable: OFF.*\/aw-trust: Host untrusted/);
  events.get('session_shutdown')({},ctx);
  assert.equal(status,undefined);
});

test('new sources, automatic import closure, protected inputs and bounded views',async()=>{
  const root=create('growing',{'vendor/no.ts':'ignored','src/first.ts':'import "./other.js"','src/other.ts':'export {}','src/last.ts':['const auth_token','"not-real"'].join('=')});
  decide(root,'omp','development');
  assert.deepEqual(inputsFor(root,[],['src/first.ts'],workspaceBuilders(root,'omp')),['src/other.ts']);
  assert(!eligible('src/ExampleTest.kt',true));
  assert.throws(()=>inputsFor(root,['src/secret.ts'],['src/first.ts'],workspaceBuilders(root,'omp')),/eligible/);
  const initial=inspect(root,'omp');
  await assert.rejects(initial.execute({op:'read',path:'src/last.ts'}),/Credential/);
  await assert.rejects(initial.execute({op:'run',id:'compile'}),/Credential/);
  for(let i=0;i<260;i++) fs.writeFileSync(root+`/src/foo${i}.py`,'print(42)');
  const grown=inspect(root,'omp');
  const page=await grown.execute({op:'scope',line:257});
  assert.equal(page.total,263);
  assert(page.files.includes('src/other.ts') && page.commands.some(c=>c.id==='python-build'));
  assert.equal((await grown.execute({op:'read',path:'src/other.ts'}))[0].text,'export {}');
  await assert.rejects(grown.execute({op:'run',id:'python-test'}),/partial snapshot/);
});

test('oversized automatic language snapshots cannot return single-file results',async()=>{
  const root=create('language',{'src/main.ts':'import {value} from "./units"; console.log(value);','src/units.ts':'export const value=42;'});
  for (let i=0;i<255;i++) fs.writeFileSync(path.join(root,`src/unrelated${i}.ts`),'export {};');
  decide(root,'pi','development');
  const view=inspect(root,'pi');
  for (const op of ['definition','references','diagnostics'])
    await assert.rejects(view.execute({op,path:'src/main.ts',line:1,column:9}),/Language snapshot exceeds 256/);
});

test('nested review follows the selected root, not folder names, without widening writes or execution',async()=>{
  const source='odd-layout/nested/scripts/sample.mjs', spec='odd-layout/nested/tests/sample.py';
  const blocked=['.hidden/x.js','odd-layout/.git/x.js','odd-layout/dist/x.js','odd-layout/vendor/x.py',
    'odd-layout/generated/x.js','odd-layout/keys/x.py','odd-layout/private/x.js','odd-layout/secret.ts',
    'odd-layout/compiled.generated.ts','odd-layout/node_modules/x.js','odd-layout/coverage/x.js'];
  const root=create('nested',{[source]:'export const count = 2;', [spec]:'assert count == 2',
    'odd-layout/settings.py':['access_token','"not-for-review"'].join('='),...Object.fromEntries(blocked.map(f=>[f,'hidden']))});
  const outside=create('elsewhere',{'external.js':'outside'});
  fs.symlinkSync(outside,path.join(root,'odd-layout/link'));
  fs.linkSync(path.join(outside,'external.js'),path.join(root,'odd-layout/hard.js'));
  fs.symlinkSync(path.join(outside,'external.js'),path.join(root,'odd-layout/soft.js'));
  const view=host=>workspace({root,host,role:'reviewer',session:'review',reject:()=>{}});
  for (const host of ['omp','pi']) {
    assert.deepEqual((await view(host).execute({op:'scope'})).files,[]);
    decide(root,host,'development');
    const reviewer=view(host), scope=await reviewer.execute({op:'scope'});
    assert.deepEqual(scope.files,[source,spec,'odd-layout/settings.py']);
    assert.deepEqual(scope.commands,[]);
    assert.equal((await reviewer.execute({op:'read',path:source}))[0].text,'export const count = 2;');
    assert.deepEqual(await reviewer.execute({op:'search',path:'odd-layout/nested/',query:'assert count'}),
      [{path:spec,line:1,text:'assert count == 2',truncated:false}]);
    for (const file of [...blocked,'odd-layout/link/external.js','odd-layout/hard.js','odd-layout/soft.js','../elsewhere/external.js'])
      await assert.rejects(reviewer.execute({op:'read',path:file}),/Outside authorized/);
    await assert.rejects(reviewer.execute({op:'read',path:'odd-layout/settings.py'}),/Credential/);
    await assert.rejects(reviewer.execute({op:'edit',path:source,oldText:'2',newText:'0'}),/private write/);
    const builders=workspaceBuilders(root,host);
    assert.deepEqual(builders.write,['src/']);
    assert.deepEqual(builders.read,[]);
    assert(!eligible(spec,true));
    decide(root,host,'read',{builders:{read:['odd-layout/nested/tests/'],write:[]},restricted:true});
    await assert.rejects(reviewer.execute({op:'read',path:source}),/grant changed/);
    const restricted=view(host);
    assert.deepEqual((await restricted.execute({op:'scope',path:'odd-layout/'})).files,[spec]);
    await assert.rejects(restricted.execute({op:'read',path:source}),/Outside authorized/);
    assert.equal((await restricted.execute({op:'read',path:spec}))[0].text,'assert count == 2');
    decide(root,host,'revoked');
    await assert.rejects(restricted.execute({op:'read',path:spec}),/grant changed/);
    assert.deepEqual((await view(host).execute({op:'scope'})).files,[]);
  }
});

test('scoped reads do not traverse unrelated oversized trees or supply extra check inputs',async()=>{
  const source='other/outer/units.py';
  const root=create('wide',{'src/app.py':'print(1)',[source]:'not valid python!', 'extra/0.txt':''});
  decide(root,'pi','development');
  for(let i=1;i<=8192;i++) fs.writeFileSync(path.join(root,`extra/${i}.txt`),'');
  const main=inspect(root,'pi');
  await assert.rejects(main.execute({op:'scope'}),/Narrow discovery/);
  assert.deepEqual((await main.execute({op:'scope',path:'other/outer/'})).files,[source]);
  assert.equal((await main.execute({op:'read',path:source}))[0].text,'not valid python!');
  const result=await main.execute({op:'run',id:'python-build'});
  assert(result.passed && result.files===1);
  await assert.rejects(main.execute({op:'run',id:'python-build',path:source}),/No matching/);
});

test('targeted checks isolate exact paths and subtrees regardless of project size',async()=>{
  const root=create('targeted',{'src/a.py':'print(1)','src/b.py':'print(2)','lib/unsafe.py':['auth_token','"do-not-copy"'].join('=')});
  decide(root,'pi','development');
  for (const large of [false,true]) {
    if (large) for(let i=0;i<255;i++) fs.writeFileSync(root+`/lib/other${i}.py`,'pass');
    const main=inspect(root,'pi');
    for (const [path,n] of [['src/',2],['src/a.py',1]]) {
      const result=await main.execute({op:'run',id:'python-build',path});
      assert(result.passed && result.files===n,JSON.stringify(result));
    }
    await assert.rejects(main.execute({op:'run',id:'python-build',path:'lib/unsafe.py'}),/Credential/);
    await assert.rejects(main.execute({op:'run',id:'python-build',path:'../'}),/No matching/);
  }
});

test('revoking a running private check stops execution without publishing logs',{timeout:3500},async()=>{
  const root=create('active',{'package.json':JSON.stringify({scripts:{smoke:'node src/job.js'}}),
    'src/job.js':'console.log("x".repeat(5000)); setTimeout(()=>{},10000)'});
  decide(root,'omp','development');
  const lane={files:['src/job.js','package.json'],write:[],create:[],commands:['npm-smoke'],cwd:root,dir:root,
    read:f=>fs.readFileSync(path.join(root,f),'utf8'),generation:rightsFor(root,'omp','builder').generation};
  const view=workspace({root,host:'omp',session:'active',role:'builder',lane,reject:()=>{}});
  const check=view.execute({op:'run',id:'npm-smoke'});
  setTimeout(()=>decide(root,'omp','revoked'),500);
  await assert.rejects(check,/grant changed/);
  assert(!fs.readdirSync(root).some(f=>f.startsWith('log-')));
});

test('offline dependency setup, app, test and debug run on disposable files, never the checkout',async()=>{
  const dep={name:'aw-local',version:'1.0.0'},pkg={name:'demo',version:'1.0.0',dependencies:{'aw-local':'file:deps/lib'}};
  const root=create('offline',{'src/main.js':'console.log(require("aw-local"));','package.json':JSON.stringify({...pkg,scripts:{smoke:'node src/main.js && touch generated'}}),
    'deps/lib/package.json':JSON.stringify(dep),'deps/lib/index.js':'module.exports="application-ready";',
    'package-lock.json':JSON.stringify({...pkg,lockfileVersion:3,packages:{'':pkg,'deps/lib':dep,'node_modules/aw-local':{resolved:'deps/lib',link:true}}}),
    'app.py':'print("demo usage")','test_app.py':'import unittest\nclass Example(unittest.TestCase):\n def test_output(self): self.assertEqual(6*7,42)\n'});
  decide(root,'omp','development');
  const main=inspect(root,'omp');
  for (const [id,pattern] of [['dependencies',/added 1 package/],['npm-smoke',/application-ready/],['python-build',/^$/],['python-test',/Ran 1 test/],['python-app',/demo usage/],['python-debug',/Ran 1 test/]]) {
    const out=await main.execute({op:'run',id});
    assert.equal(out.passed,true,id+': '+out.output);
    assert.match(out.output,pattern);
  }
  assert(!fs.existsSync(root+'/generated') && !fs.existsSync(root+'/node_modules'));
  decide(root,'omp','revoked');
  await assert.rejects(main.execute({op:'run',id:'npm-smoke'}),/changed/);
});
