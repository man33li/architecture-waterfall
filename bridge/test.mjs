import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {createWaterfall} from '../scripts/capabilities.mjs';

const binary = fs.realpathSync(process.env.AW_BINARY ?? path.resolve(import.meta.dirname,'../scripts/target/release/aw'));
const server = path.join(import.meta.dirname,'server.mjs');
async function fixture(t, options=[]) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'waterfall bridge '));
  const project = path.join(home,'app');
  fs.mkdirSync(project);
  const source = path.join(project,'invoice');
  fs.writeFileSync(source,'100');
  const env = {HOME:home,XDG_STATE_HOME:path.join(home,'state')};
  const aw = (args,body) => {
    const out = execFileSync(binary,['--root',project,...args],{env,input:JSON.stringify(body),encoding:'utf8'});
    return out && JSON.parse(out);
  };
  const client = new Client({name:'test',version:'1'});
  t.after(async () => {
    try { await client.close(); } finally { fs.rmSync(home,{recursive:true,force:true}); }
  });
  const args = [server,'--binary',binary,'--project',project,...options];
  await client.connect(new StdioClientTransport({command:process.execPath,args,env,cwd:home}));
  const {tools} = await client.listTools();
  const call = (name,input) => client.callTool({name,arguments:input});
  const request = async (name,input) => {
    const r = await call(name,input);
    assert(!r.isError,r.content[0].text);
    assert.deepEqual(JSON.parse(r.content[0].text),r.structuredContent);
    return r.structuredContent;
  };
  const api = createWaterfall(input => request('aw_inspect',input));
  const code = async source => (await request('aw_code',{code:source})).value;
  return {client,project,source,aw,api,tools,call,code};
}

test('bound product and session: compact views, no raw authority, live invalidation', async t => {
  const {api,aw,source} = await fixture(t,['--run','sales','--session','operators']);
  aw(['remember','sum','Round each invoice once','Tax','New policy','invoice']);
  const flow = payload => aw(['flow'],{run:'sales',...payload});
  flow({op:'plan',artifact:'invoice',inputs:[],goal:'Deliver totals',design:'Integers',
    criteria:['Correct amount','Readable receipt'],checks:['secret-check','']});
  const {candidate} = flow({op:'candidate'});
  for (const criterion of [1,0]) flow({op:'check',candidate,criterion,passed:true,evidence:'private-evidence'});
  const reserve = run => aw(['swarm'],{op:'acquire',run,worker:run,read:['invoice'],write:[]});
  const grant = reserve('operators');
  reserve('sales');
  const first = await api.inspect({include:['verification','workers','memory','plans'],query:'tax'});
  assert.deepEqual(first.plans,[]);
  assert.equal(first.verification.phase,'Proven');
  assert.deepEqual(first.verification.passed,[0,1]);
  assert.deepEqual(first.workers.map(w=>w.worker),['operators']);
  assert.equal(first.memory.notes[0].fact,'Round each invoice once');
  for (const hidden of [grant.token,grant.reservation,candidate,'private-evidence','secret-check'])
    assert(!JSON.stringify(first).includes(hidden));
  fs.writeFileSync(source,'101');
  const second = await api.inspect({include:['plans','verification']});
  assert.deepEqual(Object.keys(second).sort(),['plans','verification']);
  assert.deepEqual(second.verification.remaining,[{criterion:0,manual:false,outcome:'Correct amount'},
    {criterion:1,manual:true,outcome:'Readable receipt'}]);
  assert.deepEqual(second.plans,[{run:'sales',goal:'Deliver totals',phase:'Build'}]);
  assert.deepEqual((await api.workers.status())[0].drift,['invoice']);
  assert.deepEqual((await api.recall('invoice')).stale,['sum']);
  assert.deepEqual(flow({op:'status'}).passed,[]);
});

test('unbound client and malformed requests cannot choose authority or reach a different checkout',async t => {
  const {client,call,api,aw,project,tools} = await fixture(t);
  assert.deepEqual(tools.map(t=>t.name),['aw_inspect']);
  assert.equal(await api.verification.status(),null);
  assert.equal(await api.workers.status(),null);
  await assert.rejects(client.callTool({name:'aw_code',arguments:{code:'return 1'}}),/Unknown Waterfall tool/);
  for (const invalid of [{include:[]},{include:['plans','plans']},{include:['flow']},{include:['memory'],query:'ü'.repeat(129)},
    {include:['workers'],query:'tax'},{include:['plans'],session:'other'},{include:['verification'],run:'other'},
    {include:['plans'],op:'approve'},{include:['memory'],project:'/tmp'}]) {
    const r = await call('aw_inspect',invalid);
    assert.equal(r.isError,true,JSON.stringify(invalid));
    assert.equal(r.structuredContent,undefined);
  }
  aw(['remember','private','password=should-not-escape','reason','change','invoice']);
  const withheld = await call('aw_inspect',{include:['memory']});
  assert(withheld.isError && !JSON.stringify(withheld).includes('should-not-escape'));
  fs.renameSync(project,project+'.old');
  fs.mkdirSync(project);
  await assert.rejects(api.plans(),/Project changed/);
});

test('portable JavaScript returns only its reduction; data and authority stay scoped per call',async t => {
  const {aw,code,call} = await fixture(t,['--code']);
  aw(['remember','sum','Long private intermediate','Totals','Change','invoice']);
  assert.deepEqual(await code(`
    const {memory,plans} = await tools.aw_inspect({include:['memory','plans']});
    store('private', memory.notes);
    return {keys:memory.notes.map(n=>n.key), open:plans.length};`),{keys:['sum'],open:0});
  assert.deepEqual(await code(`return [typeof load('private'), typeof process, typeof fetch, typeof require,
    ALL_TOOLS.map(t=>t.name)]`),['undefined','undefined','undefined','undefined',['aw_inspect']]);
  for (const bad of ["return tools.aw_inspect({include:['plans'],op:'check',passed:true})",
    "return tools.aw_inspect({include:['verification'],run:'foreign'})",
    "return tools.aw_progress({op:'candidate'})", "return 'a'.repeat(17000)",
    "for(let i=0;i<9;i++) await tools.aw_inspect({include:['workers']}); return true"])
    assert.equal((await call('aw_code',{code:bad})).isError,true,bad);
  const timeout = await call('aw_code',{code:'while(true){}'});
  assert(timeout.isError && timeout.content[0].text.includes('timeout'),JSON.stringify(timeout));
  assert.equal(await code(`return (await tools.aw_inspect({include:['plans']})).plans.length`),0);
});
