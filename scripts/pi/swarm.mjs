import { fanout, instructions, schema } from './fanout.mjs';
import { piRoles } from './roles.mjs';
import { rejectSecrets } from './coordination.mjs';
import { clean } from './service.mjs';
import { checkedText } from '../builder/lane.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// pi-subagents 0.91 publishes status.json before allowing an async runner
// to proceed. Only interrupted admissions lack the native ID for a direct lookup.
const runs=path.join(path.resolve(process.env.PI_SUBAGENTS_TEMP_ROOT?.trim() ||
  path.join(os.tmpdir(),`pi-subagents-uid-${process.getuid()}`)),'async-subagent-runs');
function interruptedRuns(ctx,calls) {
  const found=new Map();
  const sessions=[ctx.sessionManager.getSessionId(),ctx.sessionManager.getSessionFile()].filter(Boolean);
  let dir;
  try {
    dir=fs.opendirSync(runs);
    try {
      let entry;
      while ((entry=dir.readSync())) {
        if (!/^[a-f0-9-]{36}$/.test(entry.name)) continue;
        if (!entry.isDirectory()) return;
        const root=path.join(runs,entry.name);
        const file=checkedText(root,'status.json',true);
        if (!file) continue;
        const row=JSON.parse(file.text);
        if (!calls.has(row.toolCallId) || !sessions.includes(row.sessionId)) continue;
        if (row.runId!==entry.name) return;
        if (!found.has(row.toolCallId)) found.set(row.toolCallId,[]);
        found.get(row.toolCallId).push(root);
      }
    } finally { dir.closeSync(); }
  } catch (e) {
    if (dir || e.code!=='ENOENT') return;
  }
  return found;
}

export function registerSwarm(pi,enabled,binding) {
  const pool=fanout(pi,{enabled,binding,check:rejectSecrets,maximum:20});
  pi.registerTool({name:'aw_swarm',label:'Coordinate Waterfall swarm',parameters:schema,
    description:instructions+' Use direct async subagent calls, one per ready job; translate role to the native Pi profile. Copy task including its trailing [aw:Name] tag.',
    exposure:'model-only',executionMode:'sequential',
    async execute(_id,args,signal,_update,ctx) {
      try {
        signal?.throwIfAborted();
        return {content:[{type:'text',text:JSON.stringify(pool.control(ctx,args))}]};
      } catch(e) { return {content:[{type:'text',text:clean(e.message,400)}],isError:true}; }
    },
  });
  const interruptedByRun=new Map();
  pi.on('session_start',(_event,ctx)=>{
    interruptedByRun.clear();
    terminal.clear();
    if (!enabled(ctx)) return;
    pool.restore(ctx);
    const missing=pool.unknown(runs);
    const interrupted=missing.size && interruptedRuns(ctx,missing);
    if (interrupted) pool.retireUnknown((call,origin)=>{
      if (origin!==runs) return false;
      // A provider may reuse a call ID. Keep the slot until every possible
      // runner is terminal, even if the oldest result arrives last.
      const pending=new Map();
      for (const dir of interrupted.get(call) ?? []) {
        const proof=readProof(dir,path.basename(dir));
        if (!proof) return false;
        if (!['not-started','observed'].includes(proof.state))
          pending.set(proof.runId,proof.runnerProcessInstanceId);
      }
      for (const id of pending.keys()) interruptedByRun.set(id,{call,pending});
      return !pending.size;
    });
    for (const id of pool.active()) {
      const receipt=pool.receipt(id);
      if (!receipt) continue;
      terminal.set(id,{instance:receipt.instance});
      const proof=readProof(receipt.dir,id);
      if (proof) closed(proof,true);
    }
  });
  pi.on('tool_call',(event,ctx)=>{
    if (event.toolName!=='subagent' || !event.input.task || event.parentToolCallId!==undefined || !enabled(ctx)) return;
    const {task,agent}=event.input;
    try {
      const name=/\[aw:([A-Za-z][A-Za-z0-9_]*)\]$/.exec(task)?.[1];
      pool.reserve(ctx,event.toolCallId,[{name,role:piRoles[agent],task}],runs);
    } catch (e) { return {block:true,reason:clean(e.message,400)}; }
  });
  const terminal=new Map();
  function settle(id,fields) {
    if (!pool.running(id)) return;
    const state={...terminal.get(id),...fields};
    if (state.proof?.state==='not-started') {
      terminal.delete(id); pool.complete(id,false); return;
    }
    if (state.proof?.state!=='observed' || state.success===undefined) {
      terminal.set(id,state); return;
    }
    terminal.delete(id);
    pool.complete(id,state.success,state.output);
  }
  function readProof(dir,id) {
    try {
      const proof=JSON.parse(checkedText(dir,'process-terminal.json').text);
      if (proof.version===1 && proof.runId===id && typeof proof.runnerProcessInstanceId==='string') return proof;
    } catch { /* A missing receipt does not prove retirement. */ }
  }
  function closed(proof,recover=false) {
    if (proof?.version!==1 || !['observed','not-started'].includes(proof.state)) return;
    const interrupted=interruptedByRun.get(proof.runId);
    if (interrupted && interrupted.pending.get(proof.runId)===proof.runnerProcessInstanceId) {
      interruptedByRun.delete(proof.runId);
      interrupted.pending.delete(proof.runId);
      if (!interrupted.pending.size) pool.retireUnknown((call,origin)=>origin===runs && call===interrupted.call);
    }
    const state=terminal.get(proof.runId);
    if (state?.instance && proof.runnerProcessInstanceId!==state.instance) return;
    if (recover && state?.success===undefined) settle(proof.runId,{proof,success:false});
    else settle(proof.runId,{proof});
  }
  function launched(call,id,dir) {
    const proof=readProof(dir,id);
    const receipt=proof && {dir,instance:proof.runnerProcessInstanceId};
    pool.launched(call,[{id,receipt}]);
    if (receipt) {
      terminal.set(id,{instance:receipt.instance});
      closed(proof);
    }
  }
  pi.events.on('subagent:async-started',e=>{
    if (e?.toolCallId && e.id && pool.has(e.toolCallId)) launched(e.toolCallId,e.id,e.asyncDir);
  });
  pi.events.on('subagent:process-terminal',proof=>closed(proof));
  pi.events.on('subagent:async-complete',data=>{
    const id=data.runId ?? data.id;
    const output=pool.lead(id) ? data.results?.[0]?.output ?? data.summary : undefined;
    settle(id,{success:data.success===true && data.state==='complete',output:output?.slice(0,16385)});
  });
  function finish(e,details) {
    if (e.toolName!=='subagent' || !pool.has(e.toolCallId)) return;
    const id=details?.asyncId;
    const row=details?.results?.[0];
    if (id) launched(e.toolCallId,id,details.asyncDir);
    else pool.launched(e.toolCallId,[{success:!e.isError && row?.exitCode===0 && !row.error,output:row?.output}]);
  }
  pi.on('tool_result',e=>{
    finish(e,e.details);
    if (e.isError || !(e.toolName==='subagent_status' || e.toolName==='subagent' && e.input.action==='status')) return;
    const proof=e.details?.lifecycleStatus?.processTerminal;
    if (proof?.version!==1 || proof.runId!==e.details.runId || !['observed','not-started'].includes(proof.state)) return;
    closed(proof,true);
  });
  pi.on('tool_execution_end',e=>finish(e,e.result?.details));
  return pool;
}
