import { randomUUID } from 'node:crypto';
import { availableParallelism,freemem } from 'node:os';

// The root owns admission. Branch leads return data, never native launch authority.
export const ceilings = Object.freeze({trivial:0,small:3,medium:6,large:12,application:20,investigation:32});
const roles = ['architect','scout','researcher','builder','complex-builder','reviewer','tester','critic'];
const allowed = {
  architect:new Set(['scout','researcher','builder','complex-builder','critic']),
  reviewer:new Set(['scout','researcher','reviewer','tester']),
};
const maxJobs = 64;
const name = {type:'string',pattern:'^[A-Za-z][A-Za-z0-9_]{0,31}$'};
const jobSchema = {type:'object',additionalProperties:false,required:['name','role','task'],properties:{
  name,role:{type:'string',enum:roles},task:{type:'string',minLength:1,maxLength:1024},
  lead:{type:'boolean'},after:{type:'array',items:name,maxItems:16},
  heavy:{type:'boolean',description:'Local CPU or memory intensive checks, e.g. a compiler or debugger'},
}};
export const schema = {type:'object',additionalProperties:false,required:['op'],properties:{
  op:{type:'string',enum:['start','status','accept','reject','close']},
  size:{type:'string',enum:Object.keys(ceilings)},limit:{type:'integer',minimum:1,maximum:32},
  jobs:{type:'array',items:jobSchema,maxItems:maxJobs},name,
}};
export const instructions = `For parallel work use aw_swarm start with size and independent jobs {name,role,task,after?,lead?}. Roles omit aw-. A limit can lower the shared ceiling. Use lead:true only for subsystem architects or a verification reviewer. Launch ready jobs by native tools with the exact returned task, role and name. Review native results and accept or reject each returned name with aw_swarm. Accepting a lead admits its proposed leaves to the queue, not to tools. Never grant access based on a proposal. Check status after notifications, not by polling. Close when idle. Work inline for trivial work. No swarm action counts as product proof.`;
const key = 'architecture-waterfall.swarm.v1';
const validName = new RegExp(name.pattern);
const busy = job => job.state==='launching' || job.state==='running';

function validate(rows,existing,parent,check) {
  if (!Array.isArray(rows) || !rows.length || rows.length+existing.length>maxJobs) throw Error('Use 1–64 jobs total');
  check(rows);
  const names = new Set(existing.map(j=>j.name.toLowerCase()));
  const local = new Map();
  const jobs = rows.map(row=>{
    if (!row || Object.keys(row).some(k=>!Object.hasOwn(jobSchema.properties,k))) throw Error('Unknown job field');
    const {name,role,task,after=[],lead=false,heavy=false} = row;
    if (typeof heavy!=='boolean') throw Error('Invalid workload');
    if (typeof name!=='string' || !validName.test(name) || names.has(name.toLowerCase())) throw Error('Use distinct short job names');
    if (!roles.includes(role) || typeof lead!=='boolean' || (lead && !Object.hasOwn(allowed,role)) ||
        (parent && (lead || !allowed[parent.role].has(role)))) throw Error('Role outside branch or excessive depth');
    if (typeof task!=='string' || !task.trim() || task.length>1024 || /\[aw:|AW_SPLIT/.test(task)) throw Error('Supply a bounded job task without control markers');
    if (!Array.isArray(after) || after.length>16 || after.some(n=>typeof n!=='string')) throw Error('Invalid prerequisites');
    names.add(name.toLowerCase());
    const job = {name,role,task,after,lead,heavy,parent:parent?.name,state:'queued'};
    if (lead) job.ticket=randomUUID();
    local.set(name,job);
    return job;
  });
  const seen = new Set(), path = new Set();
  function visit(id) {
    if (!local.has(id) || path.has(id)) throw Error('Unknown or cyclic dependency in this branch');
    if (seen.has(id)) return;
    path.add(id);
    for (const prior of local.get(id).after) visit(prior);
    path.delete(id);
    seen.add(id);
  }
  for (const id of local.keys()) visit(id);
  return jobs;
}

function assignment(j) {
  const branch = j.lead ? `\nSplit this branch into independent leaves. Do not launch them. Return exactly one line: AW_SPLIT ${j.ticket} [{"name":"UniqueName","role":"scout","task":"Concrete assignment"}]. Allowed roles: ${[...allowed[j.role]].join(', ')}. Optional after names siblings only. No grants, credentials, commands to execute or nested leads.` : '';
  return {name:j.name,role:j.role,task:`${j.task}${branch}\n[aw:${j.name}]`};
}

function localSlots() {
  return Math.max(1,Math.min(availableParallelism(),Math.floor(freemem()/(2*1024**3))));
}

export function fanout(pi,{enabled,binding,check,maximum=32,external=()=>0,heavySlots=localSlots}) {
  let plan, activeSession;
  const calls = new Map();
  const native = new Map();
  const session = ctx=>ctx.sessionManager.getSessionId();
  function persist() {
    const direct=plan ? undefined : [...native.values()].map(({native,receipt})=>({native,receipt}));
    pi.appendEntry(key,{session:activeSession,plan:plan && structuredClone(plan),direct});
  }
  function restore(ctx) {
    const id = session(ctx);
    if (id===activeSession) return;
    activeSession=id;
    calls.clear(); native.clear();
    // A detached native job outlives navigation to another conversation branch.
    const last=ctx.sessionManager.getEntries().findLast(e=>e.type==='custom' && e.customType===key && e.data?.session===id);
    plan=last?.data.plan;
    for (const row of last?.data.direct ?? []) native.set(row.native,{...row,state:'running'});
    if (plan) {
      plan=structuredClone(plan);
      for (const j of plan.jobs) if (busy(j)) {
        if (j.native) native.set(j.native,j);
        else j.state='uncertain';
      }
    }
  }
  function live(ctx) {
    if (!enabled(ctx)) throw Error('Swarm requires a trusted main session');
    restore(ctx);
  }
  function used(ctx) {
    let pending=0;
    for (const jobs of calls.values()) pending+=jobs.length;
    return pending+native.size+external(ctx,native)+(plan?.jobs.filter(j=>j.state==='uncertain').length ?? 0);
  }
  function ready(j) {
    return j.state==='queued' && j.after.every(n=>{
      const prior=plan.jobs.find(p=>p.name===n);
      return prior.state==='accepted' && (!prior.lead || plan.jobs.every(k=>k.parent!==n || k.state==='accepted'));
    });
  }
  function changed(ctx) {
    return Boolean(plan && plan.binding!==binding(ctx));
  }
  function status(ctx) {
    const active=used(ctx);
    if (!plan) return {active,limit:Math.min(maximum,ceilings.medium),planned:false};
    const stale=changed(ctx);
    const capacity=Math.max(0,plan.limit-active);
    const groups=new Map();
    const intensive=plan.jobs.filter(j=>j.heavy);
    const localLimit=intensive.length ? Math.min(plan.limit,heavySlots()) : undefined;
    let localFree=(localLimit ?? 0)-intensive.filter(j=>busy(j) || j.state==='uncertain').length;
    for (const j of plan.jobs) if (!stale && ready(j)) {
      const branch=j.parent ?? '';
      if (!groups.has(branch)) groups.set(branch,[]);
      groups.get(branch).push(j);
    }
    // One leaf per ready branch per round before filling spare capacity.
    const next=[];
    for (let i=0;next.length<capacity;i++) {
      const before=next.length;
      for (const group of groups.values()) {
        while (group[i]?.heavy && localFree<=0) group.splice(i,1);
        const job=group[i];
        if (job && next.length<capacity) {
          if (job.heavy) localFree--;
          next.push(assignment(job));
        }
      }
      if (before===next.length) break;
    }
    return {size:plan.size,limit:plan.limit,localLimit,active,stale,ready:next,
      jobs:plan.jobs.map(({name,role,parent,after,state,proposal,problem,native,heavy,elapsedMs})=>({name,role,parent,after,state,proposal,problem,native,heavy,elapsedMs}))};
  }
  function control(ctx,{op,size,limit,jobs,name}) {
    live(ctx);
    if (op==='status') return status(ctx);
    if (op==='start') {
      if (plan || used(ctx)) throw Error('Finish current launches and close the previous swarm first');
      if (!Object.hasOwn(ceilings,size) || (limit!==undefined && (!Number.isInteger(limit) || limit<1 || limit>32))) throw Error('Choose a task size and optional lower cap');
      const cap=Math.min(maximum,ceilings[size],limit ?? maximum);
      if (!cap && jobs?.length) throw Error('Trivial work is inline');
      const rows=cap ? validate(jobs,[],null,check) : [];
      if (size==='investigation' && rows.some(j=>j.lead || ['builder','complex-builder','tester'].includes(j.role))) throw Error('Investigation waves are read-only leaves');
      plan={binding:binding(ctx),size,limit:cap,jobs:rows};
    } else if (op==='close') {
      if (used(ctx)) throw Error('Wait for active jobs or reconcile uncertain launches; closing is not cancellation');
      plan=undefined; persist();
      return status(ctx);
    } else {
      if (!plan || changed(ctx)) throw Error('No current swarm for this objective revision');
      const job=plan.jobs.find(j=>j.name===name);
      if (!job || !['accept','reject'].includes(op)) throw Error('Select a known job and decision');
      if (op==='reject' && ['returned','queued'].includes(job.state)) job.state='rejected';
      else if (op==='accept' && job.state==='returned') {
        if (job.lead) plan.jobs.push(...validate(job.proposal,plan.jobs,job,check));
        job.state='accepted';
      } else throw Error('Only a successful native return can be accepted');
      delete job.proposal;
    }
    persist();
    return status(ctx);
  }
  function reserve(ctx,call,items,origin) {
    live(ctx);
    if (calls.has(call)) throw Error('Duplicate dispatch');
    const view=status(ctx);
    if (view.stale) throw Error('Swarm objective changed; finish active work and close');
    if (items.length+view.active>view.limit) throw Error(`Swarm capacity ${view.limit}; dispatch only ready work as slots free`);
    const batch=items.map(({name,role,task})=>{
      if (!plan) return {role,state:'launching'};
      const slot=view.ready.find(s=>s.name===name);
      if (!slot || slot.role!==role || slot.task!==task) throw Error('Use the exact ready job from aw_swarm status');
      return plan.jobs.find(j=>j.name===name);
    });
    if (new Set(batch).size!==batch.length) throw Error('Duplicate job');
    for (const job of batch) { job.state='launching';job.call=call;job.origin=origin;job.started=Date.now(); }
    calls.set(call,batch);
    if (plan) persist();
  }
  function finish(job,success,output) {
    if (job.started) job.elapsedMs=Math.max(0,Date.now()-job.started);
    job.state=success?'returned':'failed';
    if (success && job.lead) {
      try {
        // OMP can group several agents' outputs in one delivery.
        const prefix=`AW_SPLIT ${job.ticket} `;
        const lines=String(output).split('\n').filter(line=>line.startsWith(prefix));
        if (lines.length!==1 || lines[0].length>16384) throw Error('Expected one bounded AW_SPLIT proposal');
        const rows=JSON.parse(lines[0].slice(prefix.length));
        validate(rows,plan.jobs,job,check);
        job.proposal=rows;
      } catch { job.state='failed';job.problem='Invalid or missing branch proposal'; }
    }
  }
  function launched(call,results) {
    const batch=calls.get(call);
    if (!batch) return;
    calls.delete(call);
    batch.forEach((j,i)=>{
      const result=results[i];
      delete j.origin;
      if (!result?.id) finish(j,result?.success===true,result?.output);
      else if (native.has(result.id)) j.state='uncertain';
      else {
        j.native=result.id;
        j.receipt=result.receipt;
        j.state='running';
        native.set(result.id,j);
      }
    });
    if (plan || results.some(r=>r?.id)) persist();
  }
  function complete(id,success,output) {
    const job=native.get(id);
    if (!job) return;
    native.delete(id);
    delete job.receipt;
    finish(job,success,output);
    persist();
  }
  // Only a native observer can retire an interrupted admission. Lost output is failure.
  function retireUnknown(match) {
    if (!plan) return;
    let retired=false;
    for (const job of plan.jobs) if (job.state==='uncertain' && match(job.call,job.origin)) {
      job.state='failed';
      retired=true;
    }
    if (retired) persist();
  }
  return {control,reserve,launched,complete,restore,changed,retireUnknown,used,has:call=>calls.has(call),running:id=>native.has(id),
    active:()=>native.keys(),lead:id=>native.get(id)?.lead,receipt:id=>native.get(id)?.receipt,
    unknown:origin=>new Set(plan?.jobs.filter(j=>j.state==='uncertain' && j.origin===origin).map(j=>j.call)),
    summary:ctx=>plan ? `Swarm ${plan.size} · ${used(ctx)}/${plan.limit} active · ${plan.jobs.filter(j=>j.state==='returned').length} awaiting review` : ''};
}
