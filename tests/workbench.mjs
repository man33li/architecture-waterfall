import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {expand,sourceText,replaceOnce,excerpt} from '../scripts/workbench/source.mjs';
import {workspace} from '../scripts/workbench/index.mjs';
import {rightsFor} from '../scripts/workbench/policy.mjs';
import {fanout} from '../scripts/fanout.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aw-tools-'));
const root=path.join(dir,'project');
process.env.XDG_STATE_HOME=path.join(dir,'state');
fs.mkdirSync(path.join(root,'src'),{recursive:true});
const policy=fileURLToPath(new URL('../scripts/workbench/policy.mjs',import.meta.url));
const file=path.join(dir,'rules.json');
function approve(roles) {
  fs.writeFileSync(file,JSON.stringify({root,roles}),{mode:0o600});
  execFileSync(process.execPath,[policy,'approve','omp',root,file],{stdio:'pipe'});
}
function view(role) {
  return workspace({root,host:'omp',session:'test',role,reject:()=>{}});
}
process.on('exit',()=>fs.rmSync(dir,{recursive:true,force:true}));

test('tree and transitive import snapshots respect permits and exclude links, hidden inputs and credentials',()=>{
  for (const [name,data] of Object.entries({'a.ts':'import "./b"','b.ts':'import "./a";import "./c"','c.ts':'export const n=9',
    'd.ts':'import \"./b.js\"','secret.key':'private','.env':'private'})) fs.writeFileSync(path.join(root,'src',name),data);
  fs.writeFileSync(file,'private policy',{mode:0o600});
  fs.symlinkSync(file,path.join(root,'src/link'));
  assert.deepEqual(expand(root,['src/'],['src/a.ts'],['src/'],'imports'),['src/b.ts','src/c.ts']);
  assert.deepEqual(expand(root,['src/'],['src/d.ts'],['src/'],'imports'),['src/a.ts','src/b.ts','src/c.ts']);
  assert.deepEqual(expand(root,['src/'],['src/a.ts'],['src/']),['src/b.ts','src/c.ts','src/d.ts']);
  assert.throws(()=>expand(root,['src/'],[],['src/a.ts']),/outside/);
  assert.throws(()=>sourceText(root,'src/link'),/linked/);
  assert.throws(()=>sourceText(root,'../rules.json'),/relative/);
  assert.throws(()=>replaceOnce('aaaa','aaa','b'),/unique/);
  assert.equal(replaceOnce('one\r\ntwo','two','$&'),'one\r\n$&');
  assert.deepEqual(excerpt('one\ntwo\nthree',2,1),[{line:2,text:'two',truncated:false}]);
});

test('fixed engineering commands fail closed, no cross-role access, no host files or network, timeout and revoke',async()=>{
  const cmd=(code,seconds=3)=>({kind:'debug',argv:['/usr/bin/node','-e',code],seconds});
  const commands={test:cmd('const fs=require("fs");console.log([fs.existsSync("src/a.ts"),fs.existsSync("src/b.ts"),fs.existsSync("/home"),Object.keys(require("os").networkInterfaces()).filter(n=>n!=="lo").length].join(","))'),
    hang:cmd('setTimeout(()=>{},10000)',1),bad:cmd('process.exit(9)'),large:cmd('console.log(\"hidden\".repeat(800))')};
  assert.throws(()=>approve({scout:{read:['src/'],commands}}));
  approve({reviewer:{read:['src/a.ts'],commands}});
  const reviewer=view('reviewer');
  await assert.rejects(view('builder').execute({op:'run',id:'test'}),/not approved/);
  await assert.rejects(reviewer.execute({op:'run',id:'arbitrary'}),/approved/);
  const result=await reviewer.execute({op:'run',id:'test'});
  assert.equal(result.output.trim(),'true,false,false,0');
  assert.equal((await reviewer.execute({op:'run',id:'bad'})).exit,9);
  await assert.rejects(reviewer.execute({op:'run',id:'hang'}),/timed out/);
  const inFlight=reviewer.execute({op:'run',id:'test'});
  execFileSync(process.execPath,[policy,'revoke','omp',root]);
  await assert.rejects(inFlight,/grant changed/);
  await assert.rejects(reviewer.execute({op:'run',id:'test'}),/grant changed/);
  const rule={builder:{read:['src/a.ts'],commands}};
  approve(rule);
  const lane={files:['src/a.ts'],write:[],create:[],commands:[],cwd:root,dir,read:f=>sourceText(root,f),
    generation:rightsFor(root,'omp','builder').generation};
  const local=()=>workspace({root,host:'omp',session:'local',role:'builder',lane,reject:()=>{}});
  await assert.rejects(local().execute({op:'run',id:'large'}),/not approved/);
  lane.commands.push('large');
  const log=await local().execute({op:'run',id:'large'});
  assert.equal(log.log,'large');
  assert.match((await local().execute({op:'log',id:'large'}))[0].text,/hidden/);
  approve(rule);
  await assert.rejects(local().execute({op:'run',id:'large'}),/not approved/);
  lane.generation=rightsFor(root,'omp','builder').generation;
  await assert.rejects(local().execute({op:'log',id:'large'}),/ENOENT/);
});

test('approved document IDs are independent of the source snapshot size',async t=>{
  const docs=fs.mkdtempSync(path.join(root,'documents-'));
  t.after(()=>fs.rmSync(docs,{recursive:true,force:true}));
  for (let i=0;i<257;i++) fs.writeFileSync(path.join(docs,i+'.js'),'');
  const url='https://example.org/reference';
  approve({reviewer:{read:[path.basename(docs)+'/'],documents:{guide:url}}});
  const fetch=t.mock.method(globalThis,'fetch',async (target,options)=>{
    assert.equal(target,url);assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
    return new Response('reference text',{headers:{'content-type':'text/plain'}});
  });
  const reviewer=view('reviewer');
  await assert.rejects(reviewer.execute({op:'document',id:'other'}),/No approved document/);
  const doc=await reviewer.execute({op:'document',id:'guide'});
  assert.equal(doc.rows[0].text,'reference text');assert.equal(fetch.mock.callCount(),1);
});

test('approved build can use declared system modules but not host-local paths',async()=>{
  const version=execFileSync('/usr/bin/cmake',['--version'],{encoding:'utf8'}).match(/cmake version (\d+\.\d+)/)[1];
  const modules='cmake-'+version;
  const script='check.cmake';
  fs.writeFileSync(path.join(root,script),`include(CMakePrintHelpers)
if(EXISTS /usr/local)
  message(FATAL_ERROR "unrelated local files")
endif()
message(STATUS "module loaded")
`);
  const reviewer={read:[script],assets:['/usr/share/'+modules],commands:{
    probe:{kind:'build',argv:['/usr/bin/cmake','-P',script],seconds:10}}};
  approve({reviewer:{...reviewer,assets:[]}});
  const missing=await view('reviewer').execute({op:'run',id:'probe'});
  assert.equal(missing.passed,false);
  assert.match(missing.output,/CMAKE_ROOT|CMakePrintHelpers/);
  approve({reviewer});
  const result=await view('reviewer').execute({op:'run',id:'probe'});
  assert.equal(result.exit,0,result.output);
  assert.match(result.output,/module loaded/);
  assert.throws(()=>approve({reviewer:{...reviewer,assets:['/usr/local']}}));
});

test('explicit scopes narrow reads, search and checks before expansion without truncating language inputs',async()=>{
  const base=path.join(root,'large');
  fs.mkdirSync(path.join(base,'part'),{recursive:true});
  fs.writeFileSync(path.join(base,'part/main.ts'),'import {value} from "../units"; console.log(value);');
  fs.writeFileSync(path.join(base,'units.ts'),'export const value=42;');
  for (let i=0;i<255;i++) fs.writeFileSync(path.join(base,`other${i}.ts`),'export {};');
  fs.symlinkSync(path.join(root,'src'),path.join(base,'alias'));
  approve({reviewer:{read:['large/'],commands:{check:{kind:'test',argv:['/usr/bin/test','-f','large/part/main.ts'],seconds:3}},
    language:{protocol:'tsserver',argv:['/usr/bin/tsserver']}}});
  const review=view('reviewer');
  const target='large/part/main.ts';
  assert.equal((await review.execute({op:'scope'})).total,257);
  assert.deepEqual((await review.execute({op:'scope',path:'large/part/'})).files,[target]);
  assert.equal((await review.execute({op:'read',path:target}))[0].text,'import {value} from "../units"; console.log(value);');
  assert.equal((await review.execute({op:'search',path:'large/part/',query:'value'}))[0].path,target);
  const check=await review.execute({op:'run',id:'check',path:target});
  assert(check.passed && check.files===1);
  await assert.rejects(review.execute({op:'read',path:'src/a.ts'}),/Outside/);
  await assert.rejects(review.execute({op:'read',path:'large/alias/a.ts'}),/Outside/);
  await assert.rejects(review.execute({op:'read',path:'large/../src/a.ts'}),/relative/);
  for (const op of ['definition','references','diagnostics'])
    await assert.rejects(review.execute({op,path:target,line:1,column:9}),/Language snapshot exceeds 256/);
  fs.unlinkSync(path.join(base,'other254.ts'));
  const result=await review.execute({op:'definition',path:target,line:1,column:9});
  assert(result.answer.some(row=>row.file==='/work/large/units.ts'),JSON.stringify(result.answer));
});

test('pull diagnostics cannot be replaced by an early empty push',async()=>{
  const protocol=`
    let buffer='';
    function reply(frame) {
      const data=JSON.stringify({jsonrpc:'2.0',...frame});
      process.stdout.write('Content-Length: '+Buffer.byteLength(data)+'\\r\\n\\r\\n'+data);
    }
    process.stdin.on('data',data=>{
      buffer+=data;
      while (buffer.includes('\\r\\n\\r\\n')) {
        const start=buffer.indexOf('\\r\\n\\r\\n')+4;
        const end=start+Number(buffer.match(/Content-Length: (\\d+)/)[1]);
        if (end>buffer.length) return;
        const msg=JSON.parse(buffer.slice(start,end));
        buffer=buffer.slice(end);
        if(msg.id===1) reply({id:1,result:{capabilities:{diagnosticProvider:{}}}});
        if(msg.method==='textDocument/didOpen') reply({method:'textDocument/publishDiagnostics',params:{uri:msg.params.textDocument.uri,diagnostics:[]}});
        if(msg.id===2) reply({id:2,result:{kind:'full',items:[{message:'Pull diagnosis'}]}});
      }
    });`;
  approve({scout:{read:['src/a.ts'],language:{protocol:'lsp',languageId:'typescript',argv:['/usr/bin/node','-e',protocol]}}});
  const response=await view('scout').execute({op:'diagnostics',path:'src/a.ts'});
  assert.deepEqual(response.answer,[{message:'Pull diagnosis'}]);
});

test('server startup failures never disclose credential-like diagnostics',async()=>{
  for (const error of [['access_token','diagnostic-canary'].join('='),' '.repeat(282)+['ghp','diagnosticcanary123456789'].join('_')]) {
    approve({scout:{read:['src/a.ts'],language:{protocol:'lsp',languageId:'typescript',
      argv:['/usr/bin/node','-e',`console.error(${JSON.stringify(error)}); process.exit(1)`]}}});
    await assert.rejects(view('scout').execute({op:'diagnostics',path:'src/a.ts'}),
      e=>/Credential/.test(e.message) && !e.message.includes('diagnostic'));
  }
});

test('scheduler overhead on one 12-job dependency wave',()=>{
  const ctx={sessionManager:{getSessionId:()=>'bench',getEntries:()=>[]}};
  const jobs=Array.from({length:12},(_,i)=>({name:'J'+i,role:'scout',task:'Inspect '+i}));
  const samples=[];
  for (let repeat=0;repeat<51;repeat++) {
    const pool=fanout({appendEntry(){}},{enabled:()=>true,binding:()=>1,check:()=>{}});
    const start=performance.now();
    const batch=pool.control(ctx,{op:'start',size:'large',jobs}).ready;
    pool.reserve(ctx,'dispatch',batch);
    pool.launched('dispatch',batch.map(j=>({id:j.name})));
    for (const j of jobs) {pool.complete(j.name,true);pool.control(ctx,{op:'accept',name:j.name});}
    samples.push(performance.now()-start);
    assert.equal(pool.control(ctx,{op:'close'}).active,0);
  }
  samples.sort((a,b)=>a-b);
  console.log('12-job scheduling only, excluding host I/O: median',samples[25].toFixed(3),'ms');
});
