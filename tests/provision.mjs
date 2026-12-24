import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {baseline,rightsFor,saveTrust} from '../scripts/workbench/policy.mjs';
import {workspace} from '../scripts/workbench/index.mjs';
import {slot,resource,stamp,publish,declarationsFor} from '../scripts/workbench/resources.mjs';
import {digest} from '../scripts/workbench/source.mjs';
import {repositoryProxy} from '../scripts/workbench/repositories.mjs';
import net from 'node:net';

const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'aw-preparation-'));
process.on('exit',()=>fs.rmSync(tmp,{recursive:true,force:true}));
process.env.XDG_STATE_HOME=path.join(tmp,'state');
const program=fileURLToPath(new URL('../scripts/workbench/prepare.mjs',import.meta.url));
function decide(root,host,mode,previous={}) {saveTrust(root,host,baseline(root,host),mode,previous);}
function view(root,host,role='main',lane) {return workspace({root,host,role,lane,session:'prepare',reject:()=>{}});}
function prepare(root,host,args,extra={}) {
  return spawnSync(process.execPath,[program,host,...args],{cwd:root,encoding:'utf8',env:{HOME:tmp,PATH:'/usr/bin:/bin',XDG_STATE_HOME:process.env.XDG_STATE_HOME,...extra},timeout:15000});
}
function write(root,file,body) {
  const name=path.join(root,file);fs.mkdirSync(path.dirname(name),{recursive:true});fs.writeFileSync(name,body);
}
function bundle(root,host,stack) {
  const dir=slot(root,host,stack);
  return path.join(dir,JSON.parse(fs.readFileSync(path.join(dir,'current.json'))).id);
}

for (const host of ['omp','pi']) test(host+': prepare only a locked package, share offline, reject stale or unauthorized resources',async()=>{
  const root=path.join(tmp,host), cache=path.join(tmp,host+'-cache');
  const pkg={name:'example',version:'1.0.0',dependencies:{'aw-number':'1.0.0'},scripts:{smoke:'node check.js'}};
  const dep={name:'aw-number',version:'1.0.0',scripts:{postinstall:'touch /tmp/unexpected'}};
  write(cache,'package/package.json',JSON.stringify(dep));write(cache,'package/index.js','module.exports=42;');
  const tar=execFileSync('/usr/bin/tar',['-czf','-','package'],{cwd:cache});
  const hash=createHash('sha512').update(tar).digest();const hex=hash.toString('hex');
  const entry='_cacache/content-v2/sha512/'+hex.slice(0,2)+'/'+hex.slice(2,4)+'/'+hex.slice(4);
  write(cache,entry,tar);write(cache,'_cacache/content-v2/other','unrelated');write(cache,'private.txt','unrelated');
  write(root,'package.json',JSON.stringify(pkg));
  write(root,'package-lock.json',JSON.stringify({name:pkg.name,version:pkg.version,lockfileVersion:3,packages:{'':pkg,
    'node_modules/aw-number':{version:dep.version,resolved:'https://registry.npmjs.org/aw-number/-/aw-number-1.0.0.tgz',integrity:'sha512-'+hash.toString('base64')}}}));
  write(root,'check.js',`const fs=require('node:fs');if(require('aw-number')!==42 || process.env.HOME!=='/tmp' ||
    fs.existsSync('/tmp/unexpected') || fs.existsSync('/prepared/cache/_cacache/content-v2/other') || fs.existsSync('/prepared/cache/private.txt') ||
    fs.existsSync('/work/private.txt') || Object.keys(require('node:os').networkInterfaces()).some(n=>n!=='lo'))process.exit(3);
    try {fs.writeFileSync('/prepared/cache/bad','bad');process.exit(4)} catch(e) {if(e.code!=='EROFS')throw e;}
    console.log('isolated-package',require('aw-number'));`);
  write(root,'private.txt','not a build input');
  write(root,'src/package.json','{"type":"commonjs"}');
  const args=['npm','--cache',cache];
  for(const mode of [undefined,'read','checks','edits','revoked']) {
    if(mode)decide(root,host,mode);
    assert.notEqual(prepare(root,host,args).status,0);
    assert.equal(slot(root,host,'npm'),undefined);
  }
  decide(root,host,'development',{restricted:true});
  assert.notEqual(prepare(root,host,args).status,0);
  decide(root,host,'development');
  assert.notEqual(prepare(root,host,args,{PI_SUBAGENT_CHILD:'1'}).status,0);
  if (host==='pi') assert.notEqual(prepare(root,host,args,{PI_WORKFLOW_BUILDER_POLICY:'restricted'}).status,0);
  assert.notEqual(prepare(root,host,args,{AW_MODE:'ordinary'}).status,0);
  const main=view(root,host), cmd={op:'run',id:'npm-smoke'};
  assert.equal((await main.execute({op:'scope'})).preparation.program,program);
  assert.notEqual(prepare(root,host,['npm']).status,0);
  const ready=prepare(root,host,args);assert.equal(ready.status,0,ready.stderr);
  const first=bundle(root,host,'npm');
  const lease=resource(root,host,rightsFor(root,host,'main'),{stack:'npm'},
    new Map(['package.json','package-lock.json'].map(f=>[f,digest(fs.readFileSync(path.join(root,f)))])));
  assert.equal(prepare(root,host,args).status,0);
  assert(fs.existsSync(first));
  assert.throws(lease.current,/resources changed/);
  lease.release();
  assert(!fs.existsSync(first));
  const directory=bundle(root,host,'npm');
  assert(!fs.existsSync(path.join(directory,'cache/private.txt')));
  fs.writeFileSync(path.join(cache,entry),'wrong archive');
  const rejected=prepare(root,host,args);assert.match(rejected.stderr,/integrity mismatch/);
  assert.equal(bundle(root,host,'npm'),directory);
  const result=await main.execute(cmd);assert(result.passed,result.output);assert.match(result.output,/isolated-package 42/);
  assert(!fs.existsSync(path.join(root,'node_modules')));
  const files=['package.json','package-lock.json','check.js'];
  const lane={files,write:['check.js'],create:[],generation:rightsFor(root,host,'builder').generation,commands:['npm-smoke'],dir:root,cwd:root,
    read:file=>fs.readFileSync(path.join(root,file),'utf8')};
  const worker=view(root,host,'builder',lane);
  await assert.rejects(worker.execute({op:'run',id:'node-test'}),/not approved/);
  await assert.rejects(view(root,host,'builder',{...lane,commands:[]}).execute(cmd),/not approved/);
  assert.equal((await worker.execute({op:'scope'})).preparation,undefined);
  await assert.rejects(worker.execute({op:'prepare'}),/Invalid/);
  const reused=await worker.execute(cmd);assert(reused.passed,reused.output);assert.match(reused.output,/isolated-package 42/);
  await assert.rejects(view(root,host,'builder',{...lane,files:['check.js']}).execute(cmd),/Include/);
  const other=host==='pi'?'omp':'pi';decide(root,other,'development');
  assert.equal((await view(root,other).execute({op:'scope'})).preparation.targets[0].state,'missing');
  const lock=fs.readFileSync(path.join(root,'package-lock.json'));
  fs.appendFileSync(path.join(root,'package-lock.json'),' ');
  await assert.rejects(worker.execute(cmd),/resources changed/);
  fs.writeFileSync(path.join(root,'package-lock.json'),lock);
  write(directory,'cache/stale','stale');
  assert.equal((await main.execute({op:'scope'})).preparation.targets[0].state,'stale');
  await assert.rejects(main.execute(cmd),/resources changed/);
  decide(root,host,'revoked');await assert.rejects(worker.execute(cmd),/grant changed/);
  decide(root,host,'development');await assert.rejects(view(root,host).execute(cmd),/resources changed/);
});

test('workspace declarations invalidate reuse even if an older lane omits them',async()=>{
  const root=path.join(tmp,'workspace');
  write(root,'package.json','{"name":"demo","version":"1.0.0","workspaces":["packages/*"]}');
  write(root,'packages/a/package.json','{"name":"a","version":"1.0.0"}');
  execFileSync('/usr/bin/npm',['install','--offline','--package-lock-only','--ignore-scripts','--no-audit','--no-fund'],
    {cwd:root,env:{HOME:tmp,PATH:'/usr/bin:/bin'}});
  decide(root,'omp','development');
  const ready=prepare(root,'omp',['npm']);assert.equal(ready.status,0,ready.stderr);
  const main=view(root,'omp');
  assert.equal((await main.execute({op:'scope'})).preparation.targets[0].state,'prepared');
  const lane={files:(await main.execute({op:'scope'})).files,create:[],write:[],cwd:root,dir:root,
    generation:rightsFor(root,'omp','builder').generation,read:f=>fs.readFileSync(path.join(root,f),'utf8')};
  const worker=view(root,'omp','builder',lane), cmd={op:'run',id:'dependencies'};
  const result=await worker.execute(cmd);assert(result.passed,result.output);
  write(root,'packages/b/package.json','{"name":"b","version":"1.0.0"}');
  assert.equal((await main.execute({op:'scope'})).preparation.targets[0].state,'stale');
  await assert.rejects(worker.execute(cmd),/resources changed/);
  fs.rmSync(path.join(root,'packages/b'),{recursive:true});
  write(root,'packages/a/package.json','{"name":"a","version":"2.0.0"}');
  assert.equal((await main.execute({op:'scope'})).preparation.targets[0].state,'stale');
  await assert.rejects(worker.execute(cmd),/resources changed/);
});

test('changed Gradle wrapper or selected properties cannot replace a usable pointer',()=>{
  const root=path.join(tmp,'replacement'),host='omp',stack='gradle';
  write(root,'gradlew','wrapper');write(root,'gradle/wrapper/gradle-wrapper.jar','approved');
  write(root,'gradle/wrapper/gradle-wrapper.properties','distributionUrl=local');
  write(root,'gradle.properties','android.useAndroidX=true');
  decide(root,host,'development');
  const rights=rightsFor(root,host,'main'),{files}=declarationsFor(root,stack,rights);
  const parent=slot(root,host,stack,true),pending=path.join(parent,'pending');
  function candidate() {
    const dir=fs.mkdtempSync(path.join(parent,'bundle-'));
    write(dir,'project.properties','android.useAndroidX=true');
    const item={version:1,stack,files,generation:rights.generation,id:path.basename(dir),jar:digest('approved'),stamp:stamp(dir)};
    fs.writeFileSync(pending,JSON.stringify(item),{mode:0o600});
    return ()=>publish(root,host,rights,item,dir,pending,()=>assert.equal(rightsFor(root,host,'main',true).generation,rights.generation));
  }
  candidate()();
  const original=bundle(root,host,stack);
  for (const file of ['gradle/wrapper/gradle-wrapper.jar','gradle.properties']) {
    const finish=candidate(),before=fs.readFileSync(path.join(root,file));
    write(root,file,'changed');
    assert.throws(finish,/resources changed/);
    write(root,file,before);
    assert.equal(bundle(root,host,stack),original);
    assert(fs.existsSync(original));
  }
});

test('a private create is included before the checkout has its first src directory',async()=>{
  const root=path.join(tmp,'create'), cwd=path.join(tmp,'lane');
  const pkg=JSON.stringify({scripts:{smoke:'node src/new.js'}});
  write(root,'package.json',pkg);write(cwd,'package.json',pkg);write(cwd,'src/new.js','console.log("private-new-file")');
  decide(root,'omp','development');
  const lane={files:['package.json','src/new.js'],create:['src/new.js'],write:[],cwd,dir:cwd,
    generation:rightsFor(root,'omp','builder').generation,read:f=>fs.readFileSync(path.join(cwd,f),'utf8')};
  const result=await view(root,'omp','builder',lane).execute({op:'run',id:'npm-smoke'});
  assert(result.passed,result.output);assert.match(result.output,/private-new-file/);
  assert(!fs.existsSync(path.join(root,'src')));
});

test('resolver refuses plain requests and tunnels to non-repositories or other ports',async()=>{
  const socket=path.join(tmp,'proxy');
  const close=await repositoryProxy(socket);
  try {
    for (const request of ['GET http://repo.maven.apache.org/','CONNECT 127.0.0.1:443','CONNECT example.org:443',
      'CONNECT repo.maven.apache.org:80','CONNECT dl.google.com.other.example:443']) {
      const client=net.connect(socket);
      client.write(request+' HTTP/1.1\r\n\r\n');
      let response='';
      for await (const chunk of client) response+=chunk;
      assert.match(response,/^HTTP\/1.1 403 /);
    }
  } finally {close();}
});

test('a complete wrapper is discoverable without installed Gradle; unprepared code never runs',async()=>{
  const root=path.join(tmp,'android');
  write(root,'settings.gradle.kts','rootProject.name="Demo"');write(root,'app/build.gradle.kts','plugins {}');
  write(root,'gradlew','echo should-not-run');write(root,'gradle/wrapper/gradle-wrapper.jar','not-an-archive');
  write(root,'gradle/wrapper/gradle-wrapper.properties','distributionUrl=https\\://services.gradle.org/distributions/gradle-8.11.1-bin.zip');
  decide(root,'omp','checks');
  assert(!(await view(root,'omp').execute({op:'scope'})).commands.some(c=>c.id==='gradle-assembleDebug'));
  decide(root,'omp','development');
  const main=view(root,'omp'),scope=await main.execute({op:'scope'});
  assert(scope.commands.some(c=>c.id==='gradle-assembleDebug'));
  assert(!scope.files.some(f=>f.endsWith('.jar')));
  assert.equal(scope.preparation.targets[0].stack,'gradle');
  await assert.rejects(main.execute({op:'run',id:'gradle-test'}),/must prepare/);
  const result=prepare(root,'omp',['gradle','--wrapper-sha256','0'.repeat(64)]);
  assert.match(result.stderr,/checksum mismatch/);
  assert.equal((await main.execute({op:'scope'})).preparation.targets[0].state,'missing');
});
