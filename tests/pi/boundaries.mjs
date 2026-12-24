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
  if (source[0]==='--codemode' || source[0]==='--planning') {
    const base=fs.realpathSync(source[1]), copy=path.join(tmp,'custom'), dest=path.join(tmp,'upgrade');
    fs.cpSync(base,copy,{recursive:true,filter:file=>!['node_modules','target','.git'].includes(path.basename(file))});
    const policy=path.join(copy,'SKILL.md');
    const original=fs.readFileSync(policy,'utf8').replaceAll(base,copy);
    const migrate=()=>spawnSync(process.execPath,[stage,source[0],copy,process.env.AW_BINARY,dest],{encoding:'utf8'});
    for (const title of ['### Native role routing','### Default roles and reasoning effort']) {
      const customized=original.replace(title+'\n',title+'\n\nKeep the local read-only restriction.\n');
      fs.writeFileSync(policy,customized);
      const refused=migrate();
      assert.notEqual(refused.status,0);
      assert.match(refused.stderr,/Reconcile local changes to .*role guidance/);
      assert.equal(fs.readFileSync(policy,'utf8'),customized);
      assert(!fs.existsSync(dest));
    }
    fs.writeFileSync(policy,original);
    const workbench=path.join(copy,'factory/workbench'), rules=path.join(workbench,'policy.mjs');
    if (fs.existsSync(rules)) {
      const bytes=fs.readFileSync(rules);
      fs.appendFileSync(rules,'\nthrow Error("Operator disabled this workbench");\n');
      const modified=fs.readFileSync(rules);
      const rejected=migrate();
      assert.notEqual(rejected.status,0);
      assert.match(rejected.stderr,/Reconcile local workbench changes/);
      assert.deepEqual(fs.readFileSync(rules),modified);
      assert(!fs.existsSync(dest));
      fs.writeFileSync(rules,bytes);
      const extra=path.join(workbench,'local-policy.mjs');
      fs.writeFileSync(extra,'export const allowWrites=false;');
      assert.match(migrate().stderr,/Reconcile local workbench changes/);
      assert(!fs.existsSync(dest));
      fs.unlinkSync(extra);
      fs.unlinkSync(rules);
      assert.match(migrate().stderr,/Reconcile local workbench changes/);
      assert(!fs.existsSync(dest));
      fs.writeFileSync(rules,bytes);
      console.log('Pi migration refused changed, added and removed workbench files without changing the source.');
    } else {
      fs.mkdirSync(workbench);
      fs.writeFileSync(path.join(workbench,'local.mjs'),'export const readOnly=true;');
      const refused=migrate();
      assert.notEqual(refused.status,0);
      assert(!fs.existsSync(dest));
      assert(fs.existsSync(path.join(workbench,'local.mjs')));
      fs.rmSync(workbench,{recursive:true});
      console.log('Legacy Pi migration refused a locally added workbench.');
    }
    const clean=migrate();
    assert.equal(clean.status,0,clean.stderr);
    console.log('Pi migration retained custom routing and role restrictions by refusing both upgrades; clean control succeeded.');
  }
  Object.assign(process.env,{HOME:tmp,PI_CODING_AGENT_DIR:tmp+'/agent',PI_WORKFLOW_LANES:tmp+'/lanes',XDG_STATE_HOME:tmp+'/state',JITI_FS_CACHE:'false',PI_OFFLINE:'1'});
  process.env.PI_SUBAGENTS_TEMP_ROOT=tmp+'/runs';
  process.env.AW_MODE='project';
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
  execFileSync(app,['remember','external',['password','not-a-real-credential'].join('='),'Local CLI','After testing','a'],{cwd:project});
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
  const swarm=await call('aw_swarm',{op:'start',size:'small',jobs:[{name:'Read',role:'scout',task:'Read a'}]});
  const update=cli('flow',{op:'plan',run:first.run,...plan,criteria:['Value is NO'],checks:['grep -qx NO a']});
  assert.equal(update.status,0,update.stderr);
  assert.equal((await call('aw_swarm',{op:'status'})).stale,true);
  const old=await runner.emitToolCall(pre('subagent',{agent:'luna',task:swarm.ready[0].task,async:true}));
  assert.ok(old.block && old.reason.includes('objective changed'),old.reason);
  await call('aw_swarm',{op:'close'});
  assert.equal((await call('aw_swarm',{op:'status'})).planned,false);
  const {registerSwarm}=await import(pathToFileURL(path.join(runtime,'factory/swarm.mjs')));
  const {EventEmitter}=await import('node:events');
  const session=runner.createToolContext('retirement');
  const events=new EventEmitter();
  const adapter=()=>registerSwarm({events,on:(name,fn)=>events.on(name,fn),registerTool(){},
    appendEntry:(name,data)=>sm.appendCustomEntry(name,data)},()=>true,()=>1);
  const pool=adapter();
  const wave=pool.control(session,{op:'start',size:'small',limit:1,jobs:[
    {name:'Scout',role:'scout',task:'Check a'},{name:'Follow',role:'scout',task:'Verify',after:['Scout']} ]});
  pool.reserve(session,'logical',wave.ready);
  const receipt={version:1,runId:'native-run',runnerProcessInstanceId:'instance',state:'pending'};
  const save=proof=>fs.writeFileSync(tmp+'/process-terminal.json',JSON.stringify(proof));
  save(receipt);
  events.emit('subagent:async-started',{id:receipt.runId,toolCallId:'logical',asyncDir:tmp});
  events.emit('subagent:async-complete',{runId:receipt.runId,state:'complete',success:true});
  events.emit('subagent:process-terminal',{...receipt,state:'observed',runnerProcessInstanceId:'other'});
  assert.equal(pool.control(session,{op:'status'}).active,1);
  events.emit('subagent:process-terminal',{...receipt,state:'observed'});
  const leaf=pool.control(session,{op:'accept',name:'Scout'}).ready;
  pool.reserve(session,'next',leaf);
  events.emit('subagent:async-started',{id:'other-run',toolCallId:'next',asyncDir:tmp});
  events.removeAllListeners();
  const restored=adapter();
  events.emit('session_start',{},session);
  assert.equal(restored.control(session,{op:'status'}).active,1);
  events.emit('tool_result',{toolName:'subagent_status',details:{runId:'other-run',
    lifecycleStatus:{processTerminal:{...receipt,runId:'other-run',state:'observed'}}}});
  assert.equal(restored.control(session,{op:'status'}).jobs[1].state,'failed');
  restored.control(session,{op:'close'});
  const interrupted=restored.control(session,{op:'start',size:'small',limit:1,jobs:[
    {name:'Missing',role:'scout',task:'Not launched'},{name:'Other',role:'scout',task:'Independent'}]});
  events.emit('tool_call',pre('subagent',{agent:'luna',task:interrupted.ready[0].task}),session);
  assert.equal(restored.control(session,{op:'status'}).active,1);
  events.removeAllListeners();
  const restarted=adapter();
  events.emit('session_start',{},session);
  const available=restarted.control(session,{op:'status'});
  assert.equal(available.active,0);
  assert.deepEqual(available.ready.map(j=>j.name),['Other']);
  restarted.control(session,{op:'close'});
  const detached=restarted.control(session,{op:'start',size:'small',jobs:[{name:'Live',role:'scout',task:'Inspect'}]});
  const launch=pre('subagent',{agent:'luna',task:detached.ready[0].task});
  events.emit('tool_call',launch,session);
  const runId='00909090-0000-4000-9000-000000000123';
  const older='00909090-0000-4000-9000-000000000122';
  for (const [id,instance] of [[older,'older-instance'],[runId,receipt.runnerProcessInstanceId]]) {
    const dir=tmp+'/runs/async-subagent-runs/'+id;
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(dir+'/status.json',JSON.stringify({runId:id,sessionId:sm.getSessionId(),toolCallId:launch.toolCallId}));
    fs.writeFileSync(dir+'/process-terminal.json',JSON.stringify({...receipt,runId:id,runnerProcessInstanceId:instance}));
  }
  events.removeAllListeners();
  const detachedRecovery=adapter();
  events.emit('session_start',{},session);
  const report=(runId,runnerProcessInstanceId)=>events.emit('tool_result',{toolName:'subagent_status',
    details:{runId,toolCallId:launch.toolCallId,lifecycleStatus:{
      processTerminal:{...receipt,runId,runnerProcessInstanceId,state:'observed'}}}});
  report(older,'older-instance');
  report(runId,'older-instance');
  assert.equal(detachedRecovery.control(session,{op:'status'}).active,1);
  report(runId,receipt.runnerProcessInstanceId);
  assert.equal(detachedRecovery.control(session,{op:'close'}).active,0);
  console.log('Swarm rejects stale revision, mismatched retirement and lost-result acceptance');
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
  for (const approve of [false,true]) {
    let shown=false;
    runner.setUIContext({...runner.getUIContext(),async select(title,options) {
      assert.match(title,/Product brief/);
      if (options.includes('Next page')) return 'Next page';
      assert(options.includes('Agree to these product terms'));
      shown=true;
      fs.renameSync(project,project+'.prior');
      fs.mkdirSync(project);
      return approve ? 'Agree to these product terms' : undefined;
    }},'interactive');
    try {
      await begin();
      const reply=await runner.getToolDefinition('aw_progress').execute('dialog',{op:'review'},undefined,undefined,runner.createToolContext('dialog'));
      assert(shown && reply.isError && !JSON.stringify(reply).includes(open.run));
      assert(!JSON.stringify(reply).includes(plan.goal));
    } finally {
      runner.setUIContext(undefined,'print');
      if (shown) {
        fs.rmdirSync(project);
        fs.renameSync(project+'.prior',project);
      }
    }
    const unchanged=await call('aw_progress',{op:'status'});
    assert.equal(unchanged.planning,'proposed');
    assert.equal(unchanged.revision,draft.revision);
  }
  console.log('Checkout replacement during Pi dialog: dismissal and approval withheld stale plans and left the draft unchanged.');
  assert(JSON.stringify(await begin()).includes('Efficiency by design.'));
  fs.renameSync(project,project+'.prior');
  fs.mkdirSync(project);
  try {
    const inspect=pre('aw_inspect',{include:['verification','plans']});
    assert.match((await runner.emitToolCall(inspect)).reason,/Checkout changed/);
    const denied=await runner.getToolDefinition('aw_inspect').execute(inspect.toolCallId,inspect.input,undefined,undefined,runner.createToolContext(inspect.toolCallId));
    assert(denied.isError && !denied.structuredContent && !JSON.stringify(denied).includes(open.run));
    assert(!JSON.stringify(await begin() ?? {}).includes('Efficiency by design.'));
    await runner.emit({type:'session_tree'});
    assert.match((await runner.emitToolCall(inspect)).reason,/Checkout changed/);
  } finally {
    fs.rmdirSync(project);
    fs.renameSync(project+'.prior',project);
  }
  assert.equal((await call('aw_progress',{op:'status'})).run,open.run);
  console.log('Live replacement with the same path withheld the original Pi records and project prompt.');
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
