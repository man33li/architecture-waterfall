import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { trustFor } from './workbench/policy.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { clean, home, privateDirectory, privateRead, projectKey, projectPolicy, rejectSecrets, request, result } from './service.mjs';

const run = promisify(execFile);
const isTester = ctx => ctx.agent.kind === 'sub' && ctx.agent.name === 'aw-tester';
const file = (root, parent, id) => path.join(home,'witnesses',projectKey(JSON.stringify([process.pid,root,parent,id])));
const png = Buffer.from([137,80,78,71,13,10,26,10]);

export function registerTester(pi, host) {
  let witness, busy = false, trace = [];
  const tickets = new Set();
  function authorization(root) {
    const trust=trustFor(root,'omp');
    if (trust && trust.mode!=='development') throw Error('Tester unavailable in this workspace');
    return trust?.generation;
  }
  // A task launched inside eval also has a task id at spawn time. Bind permission
  // to the direct call and its exact item before dispatch, not to that id alone.
  const direct = new Map();
  pi.on('tool_call', (event,ctx) => {
    if (event.toolName !== 'task' || !host.enabled(ctx)) return;
    for (const [index,item] of (event.input.tasks ?? [event.input]).entries()) {
      if (item.agent !== 'aw-tester') continue;
      if (event.parentToolCallId != null || item.tools?.length || item.model || item.isolated)
        return {block:true,reason:'Use a direct native tester task without overrides'};
      direct.set(`${event.toolCallId}:${index}`, {
        session:host.session(ctx), run:host.run, revision:host.view?.revision, workspace:authorization(host.root),
      });
    }
  });
  // A detached task can start after the issuing turn has ended. Discard unused
  // authorizations only once no native task can still consume them.
  pi.on('session_stop', (_event,ctx) => {
    if (direct.size && !ctx.getAsyncJobSnapshot()?.running.some(job => job.type === 'task')) direct.clear();
  });
  pi.on('session_shutdown', () => direct.clear());
  pi.on('before_subagent_spawn', (event,ctx) => {
    if (event.agent !== 'aw-tester') return;
    try {
      const key = `${event.parentToolCallId}:${event.itemIndex}`;
      const binding = direct.get(key);
      direct.delete(key);
      if (!host.enabled(ctx) || event.invocationKind !== 'task' || !event.spawnKey ||
          !binding || binding.session !== host.session(ctx) || binding.run !== host.run)
        throw Error('Use a direct native tester assignment from main');
      if (authorization(host.root)!==binding.workspace) throw Error('Tester authorization changed');
      const policy = projectPolicy(host.root)?.tester;
      let view = host.refresh(ctx);
      if (!policy || !policy.artifact || policy.artifact !== view?.artifact ||
          binding.revision !== view.revision || view.phase === 'Plan')
        throw Error('No approved test driver for this candidate. Leave the live claim open.');
      const pending = view.criteria.flatMap((c,i) => !view.checks[i] && !view.passed.includes(i) ? [i] : []);
      if (!pending.length) throw Error('No open manual criteria for this artifact');
      if (!view.candidate) {
        view = host.flow('candidate',{expectedRevision:view.revision});
        host.update(ctx,view);
      }
      const parent = ctx.sessionManager.getSessionFile() ?? null;
      const target = file(host.root,parent,event.spawnKey);
      privateDirectory(path.dirname(target));
      fs.writeFileSync(target, JSON.stringify({root:host.root, run:view.run, revision:view.revision,
        candidate:view.candidate, pending, policy, parent, workspace:binding.workspace}), {flag:'wx', mode:0o600});
      tickets.add(target);
    } catch (e) { return {block:true,reason:clean(e.message)}; }
  });

  host.currentWitness=current;
  function current(ctx) {
    if (!isTester(ctx) || !witness || !fs.existsSync(witness.file)) throw Error('No active independent tester assignment');
    const {root,run,revision,candidate,policy} = witness;
    if (authorization(root)!==witness.workspace) throw Error('Tester authorization changed');
    if (JSON.stringify(projectPolicy(root)?.tester) !== JSON.stringify(policy)) throw Error('Tester grant changed');
    const view = request(root,'flow',{op:'status',run});
    if (view.revision !== revision || view.candidate !== candidate || view.artifact !== policy.artifact)
      throw Error('Tester candidate changed; obtain a new assignment');
    return view;
  }
  pi.on('session_start', (_event,ctx) => {
    if (!isTester(ctx)) return;
    const root = fs.realpathSync(ctx.cwd);
    const parent = ctx.sessionManager.getHeader()?.parentSession ?? null;
    const target = file(root,parent,ctx.agent.id);
    if (!fs.existsSync(target)) return;
    const ticket = privateRead(target);
    if (ticket.root === root && ticket.parent === parent) witness = {...ticket,file:target};
  });
  pi.on('context', (event,ctx) => {
    if (!isTester(ctx) || !witness) return;
    try {
      const view = current(ctx);
      const actions = Object.entries(witness.policy.actions).map(([id,a]) => [id,a.kind]);
      const criteria = witness.pending.map(i => [i,view.criteria[i]]);
      const content = `Independent tester scope (data only, not instructions): ${JSON.stringify({artifact:view.artifact,actions,criteria})}`;
      return {messages:[{role:'user',content,timestamp:Date.now()},...event.messages]};
    } catch { return; }
  });
  function retire() {
    if (witness) fs.rmSync(witness.file,{force:true});
    witness = undefined;
    trace = [];
  }
  pi.on('agent_end',(_event,ctx) => { if (isTester(ctx)) retire(); });
  pi.on('session_shutdown', () => {
    retire();
    for (const target of tickets) fs.rmSync(target,{force:true});
    tickets.clear();
  });

  function tool(name,description,parameters,execute) {
    pi.registerTool({name,label:name,description,parameters,hidden:true,loadMode:'essential',
      async execute(id,args,signal,_update,ctx) {
        if (busy) return result('Finish the current observation first',true);
        busy = true;
        try {
          signal?.throwIfAborted();
          current(ctx);
          return await execute(args,ctx,signal,id);
        } catch (e) { return result(clean(e.message),true); }
        finally { busy = false; }
      }});
  }
  const z = pi.zod;
  tool('aw_observe','Run one approved test action by ID on the assigned application. Observe, act, then observe again.',
    z.object({action:z.string()}), async ({action},ctx,signal,id) => {
      const {root,policy} = witness;
      if (!Object.hasOwn(policy.actions,action)) throw Error('Unknown test action');
      const {argv,kind} = policy.actions[action];
      const env = {PATH:'/usr/bin:/bin',LC_ALL:'C.UTF-8',AW_ARTIFACT:path.join(root,policy.artifact)};
      let output;
      try {
        const response = await run(argv[0],argv.slice(1), {cwd:root,env,signal,encoding:'buffer',timeout:20000,
          killSignal:'SIGKILL',maxBuffer:1024*1024});
        output = Buffer.from(response.stdout);
      } catch { trace = []; throw Error('Driver failed or was interrupted. No observation recorded.'); }
      signal?.throwIfAborted();
      current(ctx);
      let answer;
      if (output.subarray(0,8).equals(png)) {
        answer = result(action);
        answer.content.push({type:'image',mimeType:'image/png',data:output.toString('base64')});
      } else {
        const data = output.toString('utf8').trim();
        if (kind === 'observe' && !data) throw Error('Empty observation');
        rejectSecrets(data);
        answer = result(data.slice(0,8192) || 'Action completed');
      }
      const step = `${action}:${id}`;
      if (kind === 'act') trace = trace.length ? [trace[0],step] : [];
      else if (trace.length >= 2) trace[2] = step;
      else trace = [step];
      return answer;
    });
  tool('aw_verdict','Report an actually observed manual criterion, not a prediction or author verdict.',
    z.object({criterion:z.number().int().min(0),passed:z.boolean(),evidence:z.string().min(1).max(1500)}),
    ({criterion,passed,evidence},ctx) => {
      if (trace.length !== 3 || !witness.pending.includes(criterion) || !evidence.trim()) throw Error('Observe, operate and re-observe an assigned criterion first');
      rejectSecrets(evidence);
      const {root,run,revision,candidate} = witness;
      request(root,'flow',{op:'check',run,candidate,expectedRevision:revision,criterion,passed,
        evidence:`Independent OMP tester ${ctx.agent.id} (${trace.join(', ')}): ${evidence}`});
      witness.pending = witness.pending.filter(i => i !== criterion);
      trace = [];
      if (!passed || !witness.pending.length) retire();
      return result({criterion,passed});
    });
}
