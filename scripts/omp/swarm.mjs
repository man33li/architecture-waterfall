import { fanout, instructions, schema } from './fanout.mjs';
import { clean, rejectSecrets } from './service.mjs';

export function registerSwarm(pi,host) {
  const pool = fanout(pi,{
    enabled:ctx=>host.enabled(ctx),check:rejectSecrets,
    binding:()=>JSON.stringify([host.root,host.run,host.run ? host.flow('status').revision : null]),
    external:(ctx,native)=>ctx.getAsyncJobSnapshot()?.running.filter(j=>j.type==='task' && !native.has(j.id)).length ?? 0,
  });
  function reconcile(ctx) {
    const snapshot=ctx.getAsyncJobSnapshot();
    if (!snapshot) return;
    if (!snapshot.running.some(j=>j.type==='task')) pool.retireUnknown(()=>true);
    for (const id of pool.active()) {
      if (snapshot.running.some(j=>j.type==='task' && j.id===id) ||
          snapshot.delivery.delivering || snapshot.delivery.pendingJobIds.includes(id)) continue;
      const row=snapshot.recent.find(j=>j.type==='task' && j.id===id);
      // A wait or session switch can consume a notification. Never invent a split.
      pool.complete(id,row?.status==='completed' && !pool.lead(id));
    }
  }
  host.tool('aw_swarm',instructions,schema,(ctx,args)=>{
    reconcile(ctx);
    return pool.control(ctx,args);
  });
  pi.on('tool_call',(event,ctx)=>{
    if (event.toolName!=='task' || !host.enabled(ctx)) return;
    try {
      reconcile(ctx);
      const items=event.input.tasks ?? [event.input];
      pool.reserve(ctx,event.toolCallId,items.map(item=>({name:item.name,role:item.agent.slice(3),task:item.task})));
    } catch (e) { return {block:true,reason:clean(e.message)}; }
  });
  function dispatched(event,details,ctx) {
    if (event.toolName!=='task' || !pool.has(event.toolCallId)) return;
    const results=[];
    for (const [i,row] of (details?.results ?? []).entries()) {
      results[row.index ?? i]={success:!event.isError && row.exitCode===0 && !row.error && !row.aborted,output:row.output};
    }
    if (details?.async) {
      const ids=details.async.jobIds ?? [details.async.jobId];
      const progress=details.progress ?? [];
      if (ids.length===progress.length) {
        for (const [i,id] of ids.entries()) results[progress[i].index]={id};
      } else {
        // Failed schedules leave holes in progress but not in jobIds.
        const snapshot=ctx.getAsyncJobSnapshot();
        const jobs=snapshot ? [...snapshot.running,...snapshot.recent] : [];
        for (const id of ids) {
          const agent=jobs.find(j=>j.type==='task' && j.id===id)?.agentId ?? id;
          const row=progress.find(p=>p.id===agent);
          if (row) results[row.index]={id};
        }
      }
    }
    pool.launched(event.toolCallId,results);
  }
  pi.on('tool_result',(event,ctx)=>dispatched(event,event.details,ctx));
  pi.on('tool_execution_end',(event,ctx)=>dispatched(event,event.result?.details,ctx));
  pi.on('message_end',({message})=>{
    if (message.role!=='custom' || message.customType!=='async-result') return;
    const text=typeof message.content==='string' ? message.content : message.content[0]?.text ?? '';
    const jobs=message.details?.jobs ?? [];
    const envelopes=[...text.matchAll(/^<task-result id="([^"]+)" [^>\n]*>\n([\s\S]*?)^<\/task-result>$/gm)];
    const complete=envelopes.length===jobs.filter(j=>j.type==='task').length &&
      envelopes.length===(text.match(/^<task-result /gm) ?? []).length &&
      envelopes.length===(text.match(/^<\/task-result>$/gm) ?? []).length;
    for (const job of jobs) if (job.type==='task') {
      const parts=complete && pool.lead(job.jobId) ? envelopes.filter(m=>m[1]===(job.agentId ?? job.jobId)) : [];
      pool.complete(job.jobId,job.status==='completed',parts.length===1 ? parts[0][2] : undefined);
    }
  });
  for (const event of ['session_start','session_switch','session_branch','session_clear'])
    pi.on(event,(_e,ctx)=>{ if (host.enabled(ctx)) pool.restore(ctx); });
  return pool;
}
