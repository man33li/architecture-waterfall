// Exercise the actual Pi extension runner and native helper without provider calls.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const home = os.homedir();
const stage = fileURLToPath(new URL('../../scripts/pi/stage.mjs',import.meta.url));
const version = fs.readFileSync(`${home}/.pi/agent/install/current-version`,'utf8').trim();
const sdk = name => import(pathToFileURL(`${home}/.pi/agent/install/releases/${version}/node_modules/@earendil-works/pi-coding-agent/dist/core/${name}.js`));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'aw-host-'));
const project = path.join(tmp,'project'), runtime = path.join(tmp,'runtime');
const app = path.join(runtime,'bin/aw');
try {
  fs.mkdirSync(project);
  const source = process.env.AW_EFFICIENCY_BASE ? ['--codemode',process.env.AW_EFFICIENCY_BASE] :
    process.env.AW_ROLES_BASE ? ['--planning',process.env.AW_ROLES_BASE] :
    [`${home}/.local/share/pi-architecture-waterfall/releases/standing-delegation-v1`];
  execFileSync(process.execPath,[stage,...source,process.env.AW_BINARY,runtime]);
  Object.assign(process.env,{HOME:tmp,PI_CODING_AGENT_DIR:tmp+'/agent',PI_WORKFLOW_LANES:tmp+'/lanes',XDG_STATE_HOME:tmp+'/state',JITI_FS_CACHE:'false',PI_OFFLINE:'1'});
  const {loadExtensions} = await sdk('extensions/loader');
  const {SessionManager} = await sdk('session-manager');
  const {ExtensionRunner} = await sdk('extensions/runner');
  const sm = SessionManager.inMemory(project);
  const loaded = await loadExtensions([path.join(runtime,'extension.mjs')],project);
  assert.deepEqual(loaded.errors,[]);
  const runner = new ExtensionRunner(loaded.extensions,loaded.runtime,project,sm,{});
  const errors = [];
  runner.onError(e=>errors.push(e));
  let trusted = true;
  runner.bindCore({appendEntry:(name,data)=>sm.appendCustomEntry(name,data)}, {isProjectTrusted:()=>trusted, getSignal:()=>undefined, getModel:()=>undefined, isIdle:()=>true, hasPendingMessages:()=>false, getContextUsage:()=>undefined});
  runner.setUIContext(undefined,'print');
  await runner.emit({type:'session_start',reason:'startup'});
  let i=0;
  const begin = (messageType='user') => runner.emitBeforeAgentStart(messageType==='user'?{messageType,prompt:'Deliver'}:{messageType,message:{}},{cwd:project,contextFiles:[],selectedTools:[],skills:[],sections:{}});
  const call = async (name,args) => {
    const id=String(++i);
    const result=await runner.getToolDefinition(name).execute(id,args,undefined,undefined,runner.createToolContext(id));
    assert.ok(!result.isError,result.content[0]?.text);
    return JSON.parse(result.content[0].text);
  };
  const pre = (toolName,input) => ({type:'tool_call',toolName,input,toolCallId:String(++i)});
  const finish = (e,isError=false) => runner.emitToolResult({...e,type:'tool_result',content:[],isError});
  const settle = (outcome='completed',pendingMessages=[]) => runner.emitBoundary({type:'agent_before_settle',outcome},()=>({contextEntries:[],contextMessages:[],llmMessages:[],pendingMessages,canContinue:false}));
  const cli = (tool,payload) => spawnSync(app,[tool],{cwd:project,encoding:'utf8',input:JSON.stringify(payload)});
  const claim = {op:'acquire',run:'other',worker:'competitor',read:[],write:['a']};
  await begin();
  const write=pre('write',{path:'a',content:'yes'});
  assert.ok(!(await runner.emitToolCall(write))?.block);
  const conflict = cli('swarm',claim);
  assert.match(conflict.stderr,/conflict/);
  fs.writeFileSync(project+'/a','yes');
  await finish(write);
  const lease=JSON.parse(cli('swarm',claim).stdout);
  assert.ok((await runner.emitToolCall(pre('edit',{path:'a'}))).block);
  assert.equal(cli('swarm',{op:'release',run:'other',worker:'competitor',token:lease.token}).status,0);
  console.log('Exclusive inline operation lasts through tool result and excludes a cross-session builder');

  const plan={goal:'Save yes',artifact:'a',inputs:[],design:'Single file',criteria:['Value is yes'],checks:['grep -qx yes a']};
  const first = await call('aw_plan',plan);
  trusted = false;
  const refused = await runner.getToolDefinition('aw_inspect').execute('untrusted', {include:['verification']},
    undefined, undefined, runner.createToolContext('untrusted'));
  assert.ok(refused.isError && !refused.structuredContent);
  assert.ok(!refused.content[0].text.includes(first.run));
  trusted = true;
  for (const name of ['aw_plan','aw_remember','builder_policy','prepare_builder_lane','subagent_stop']) {
    const nested = {...pre(name, {}), parentToolCallId:'script'};
    assert.ok((await runner.emitToolCall(nested))?.block, name);
  }
  assert.deepEqual((await call('aw_inspect',{include:['verification']})).verification.passed,[]);
  execFileSync(app,['remember','external','password=not-a-real-credential','Local CLI','After testing','a'],{cwd:project});
  const unsafe = await runner.getToolDefinition('aw_inspect').execute('external', {include:['memory']},
    undefined, undefined, runner.createToolContext('external'));
  assert.ok(unsafe.isError && !unsafe.structuredContent);
  assert.ok(!unsafe.content[0].text.includes('not-a-real-credential'));
  execFileSync(app,['forget','external'],{cwd:project});
  assert.ok(!(await settle('completed',[{role:'user',content:'new request'}])).continue);
  assert.ok(!(await settle('aborted')).continue);
  await runner.emit({type:'agent_settled',aborted:true});
  await begin('custom');
  await call('aw_progress',{op:'fix',reason:'New handoff'});
  assert.ok(!(await settle()).continue);
  await begin();
  const update=cli('flow',{op:'plan',run:first.run,...plan,criteria:['Value is NO'],checks:['grep -qx NO a']});
  assert.equal(update.status,0,update.stderr);
  const stale = pre('bash',{command:plan.checks[0]});
  await runner.emitToolCall(stale);
  execFileSync('sh',['-c',stale.input.command],{cwd:project});
  await finish(stale);
  assert.deepEqual((await call('aw_progress',{op:'status'})).passed,[]);
  await runner.emit({type:'session_tree'});
  const saved=await call('aw_progress',{op:'status'});
  assert.equal(saved.run,first.run);
  assert.match(saved.next,/Value is NO/);
  console.log('Queued input, abort and wake respected; after a replan a real green old command cannot certify the new criterion');

  const before = pre('bash',{command:'grep -qx NO a'});
  await runner.emitToolCall(before);
  const open = await call('aw_discuss',{topic:'Change export format',
    questions:[{id:'format',question:'CSV or JSON?',why:'Affects clients'}]});
  assert.equal(open.phase,'Plan');
  assert.deepEqual(open.ready,['format']);
  await finish(before);
  const candidate = await runner.getToolDefinition('aw_progress').execute('not-ready',{op:'candidate'},undefined,undefined,runner.createToolContext('not-ready'));
  assert.ok(candidate.isError);
  await runner.emit({type:'session_tree'});
  await begin('custom');
  const pending = await call('aw_progress',{op:'status'});
  assert.equal(pending.planning,'exploring');
  assert.ok(!(await settle()).continue);
  const answer=cli('flow',{op:'answer',run:open.run,expectedRevision:open.revision,id:'format',answer:'JSON'});
  assert.equal(answer.status,0,answer.stderr);
  await begin();
  const draft = await call('aw_plan',{...plan,brief:{journey:'Read a JSON report'}});
  assert.equal(draft.planning,'proposed');
  assert.equal((await call('aw_progress',{op:'review'})).phase,'Plan');
  const forged=await runner.getToolDefinition('aw_progress').execute('approve',{op:'approve'},undefined,undefined,runner.createToolContext('approve'));
  assert.ok(forged.isError);
  assert.equal((await call('aw_progress',{op:'status'})).planning,'proposed');
  console.log('A non-interactive proposal survives resume; no worker wake, resume or model verdict can agree to it');
  fs.renameSync(app,app+'.disabled');
  await begin();
  const inline=pre('write',{path:'inline',content:'still authorized'});
  assert.ok(!(await runner.emitToolCall(inline))?.block);
  fs.writeFileSync(project+'/inline',inline.input.content);
  await finish(inline);
  assert.equal(fs.readFileSync(project+'/inline','utf8'),'still authorized');
  assert.deepEqual(errors,[]);
  console.log('Missing optional helper and no worker: ordinary authorized edit still completes');
} finally { fs.rmSync(tmp,{recursive:true,force:true}); }
