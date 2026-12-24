import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { request, clean } from './service.mjs';
import { router } from './routing.mjs';
import { registerSwarm } from './swarm.mjs';
import { checkPreflight, piRoles, resolveProfile } from './roles.mjs';
import { inputSchema, outputSchema, inspectArgs, inspectDescription } from './capabilities.mjs';
import { holdInline, rejectSecrets, rejectedLaunch, releaseRetired, sweep } from './coordination.mjs';
import { lines, summary } from './widget.mjs';
import { reference } from '../memory.mjs';
import { bindTester } from './witness.mjs';
import { askRound, handoff, interaction, pending, present, productBrief } from './dialogue.mjs';
import { additionalScope, finishOffer, grantGuidance, offer, reviewOffer } from './grants.mjs';
import { explicitPolicy, pausedFor, policyFor, project, proposal, replacePolicy, setPaused } from '../builder/project-policy.mjs';
import { registerTrust,restriction,summary as trustSummary } from './workbench/trust.mjs';
import { trustFor } from './workbench/policy.mjs';
import { registerWorkbench } from './workbench/pi.mjs';

const key = 'aw.product.v1';
const result = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });
const text = (maxLength = 1024) => ({ type: 'string', maxLength });
const list = (items, maxItems = 64) => ({ type: 'array', items, maxItems });
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const choice = (...values) => ({ type: 'string', enum: values });
const step = obj({ id: text(96), title: text(), kind: choice('feature','milestone','task'), parent: text(96),
  after: list(text(96)), check: text(4096) }, ['id','kind','title']);
const question = obj({id:text(96), question:text(), why:text(), recommendation:text(), after:list(text(96),31)},
  ['id','question','why']);
const intent = choice('plan','deliver');
const scopes = list(text(128),12);
const builders = obj({read:scopes,write:scopes,create:scopes},['write']);
const discuss = obj({topic:text(), questions:list(question,32), remove:list(text(96),32), revisit:text(96),
  newObjective:{type:'boolean'}, intent}, []);
const brief = obj({journey:text(4096), nonGoals:list(text(),16), avoid:list(text(),16), constraints:list(text(),16),
  assumptions:list(text(),16), alternatives:list(text(),16), terms:list(obj({term:text(96), meaning:text()}),32),
  readiness:text(4096)}, ['journey']);
const plan = obj({ goal: text(4096), artifact: text(), inputs: list(text(), 256), design: text(4096), brief, builders, intent,
  criteria: list(text(2048)), checks: list(text(4096)), steps: list(step, 256),
  contracts: list(obj({ id: text(96), files: list(text()), rule: text() })),
  decisions: list(obj({ id: text(96), decision: text(), why: text(), revisit: text() }, ['decision','why','revisit'])), newObjective: { type: 'boolean' },
}, ['goal','design','artifact','inputs','criteria','checks']);
const progressOps = ['status','step','fix','replan','blocked','resume','open','candidate','brief','review'];
const progress = obj({ op: choice(...progressOps), id: text(96), intent,
  reason: text(2048), state: choice('ready','blocked','done'), run: text(96) }, ['op']);

export function registerFactory(pi,buildersAvailable) {
  let held=false;
  let root, run, view, workers = [], hidden = false, lastContext, warned = false;
  const commands = new Map(), nudged = new Set(), edits = new Map(), seenHandoffs = new Set();
  let progressed = false, aborted = false;
  let userTurn = false, epoch = 0, transfer;
  const deferred = new Set();
  const selection = ctx => ctx.sessionManager.getBranch().findLast(e => e.type === 'custom' && e.customType === key)?.data;
  const finish = id => {
    const release = edits.get(id);
    if (!release) return;
    release();
    edits.delete(id);
  };
  const finishAll = () => { for (const id of edits.keys()) finish(id); };
  const session = ctx => ctx.sessionManager.getSessionId();
  const trusted = ctx => Boolean(root && ctx.isProjectTrusted() && fs.realpathSync(ctx.cwd) === root);
  const flow = (op, data = {}, target = run) => request(root, 'flow', { ...data, op, run: target });
  const swarm = (ctx, op, data = {}) => request(root, 'swarm', { ...data, op, run: session(ctx) });
  const draw = ctx => {
    if (ctx.hasUI) ctx.ui.setWidget(key, hidden || !trusted(ctx) ? undefined : display(ctx,false));
  };
  function refresh(ctx, { checkRetirement = false } = {}) {
    if (!trusted(ctx)) return;
    if (checkRetirement) sweep(root);
    view = run ? flow('status') : undefined;
    workers = swarm(ctx, 'status').workers;
    draw(ctx);
  }
  function unavailable(ctx) {
    view = undefined;
    if (ctx.hasUI && !hidden) ctx.ui.setWidget(key, ['Waterfall · status unavailable (unverified)']);
    if (!warned && ctx.hasUI) ctx.ui.notify('Waterfall tracking unavailable. Continue independent work; do not infer proof or launch uncoordinated builders.', 'warning');
    warned = true;
  }
  function safeRefresh(ctx) {
    try { refresh(ctx); } catch { unavailable(ctx); }
  }
  function select(ctx, id, mode) {
    const next=mode===undefined ? run===id && held : mode==='plan';
    if (run !== id || held!==next) pi.appendEntry(key, { id,held:next });
    run = id;
    held = next;
  }
  function start(_e, ctx) {
    epoch++; userTurn = false; transfer = undefined;
    commands.clear(); deferred.clear();
    if (_e.type === 'session_start') {
      nudged.clear(); seenHandoffs.clear();
      aborted = ctx.sessionManager.getBranch().findLast(e => e.type === 'custom' && e.customType === key+'.paused')?.data?.aborted === true;
    }
    root = run = view = undefined;
    workers = []; progressed = warned = false;
    lastContext = ctx;
    if (!ctx.isProjectTrusted()) { draw(ctx); return; }
    try {
      root = fs.realpathSync(ctx.cwd);
      const selected=selection(ctx);
      run = selected?.id;
      held = selected?.held===true;
      if (_e.reason === 'new') transfer = selected?.transfer;
      refresh(ctx, { checkRetirement: true });
    } catch { unavailable(ctx); }
  }
  pi.on('session_start', start);
  pi.on('session_tree', start);
  const main = process.env.PI_SUBAGENT_CHILD !== '1';
  if (main) {
    registerWorkbench(pi);
    registerTrust(pi,{host:'pi',enabled:trusted,held:()=>held,prior:ctx=>{
      const record=explicitPolicy(root);
      const restricted=Boolean(record || pausedFor(root) || process.env.PI_WORKFLOW_BUILDER_POLICY ||
        ctx.sessionManager.getBranch().findLast(e=>e.type==='custom' && e.customType==='lean-workflow.builders.v1')?.data?.enabled===false);
      return {restricted,builders:record?.status==='approved' ? record : undefined,generation:record?.generation};
    }});
    pi.on('tool_call',(event,ctx)=>{
      if (!trusted(ctx)) return;
      try {
        const reason=restriction(trustFor(root,'pi'),event);
        if (reason) return {block:true,reason};
      } catch { return {block:true,reason:'Workspace access could not be verified'}; }
    });
  }
  const pool = main && registerSwarm(pi,trusted,()=>JSON.stringify([root,run,run ? flow('status').revision : null]));
  function display(ctx,detail) {
    const out = lines(view,workers,detail);
    if (detail) out.push('Workspace: '+trustSummary(trustFor(root,'pi')));
    const active = pool && pool.summary(ctx);
    if (active) out.push(active);
    return out;
  }
  const routing = router(pi,ctx=>main && trusted(ctx),()=>run);
  pi.on('session_shutdown', (_e, ctx) => {
    epoch++; userTurn = false;
    finishAll();
    root = run = view = lastContext = undefined;
    if (ctx.hasUI) ctx.ui.setWidget(key, undefined);
  });
  pi.on('before_agent_start', (event, ctx) => {
    epoch++; progressed = false; commands.clear();
    userTurn = event.messageType === 'user';
    if (!run && trusted(ctx)) {
      const entry = selection(ctx);
      run = entry?.id;
      held = entry?.held===true;
      transfer = entry?.transfer;
    }
    if (userTurn) {
      nudged.clear(); deferred.clear();
      if (aborted) pi.appendEntry(key+'.paused', {aborted:false});
      aborted = false;
    }
    safeRefresh(ctx);
  });
  pi.on('agent_settled', (event, ctx) => {
    userTurn = false; transfer = undefined;
    if (event.aborted && !aborted) {
      aborted = true;
      pi.appendEntry(key+'.paused', {aborted:true});
    }
    finishAll();
    safeRefresh(ctx);
  });
  pi.on('context_with_system', (event, ctx) => {
    if (!trusted(ctx) || ctx.signal?.aborted) return;
    try {
      if (!view?.revision) {
        const {plans, lastProven, priorBrief} = flow('list', {}, 'index');
        const previous = lastProven.find(p => p.planning === 'agreed');
        const marker = previous ? `Earlier agreed brief: ${previous.run}.` : priorBrief ? 'Existing brief supplied.' : '';
        if (!plans.length) return marker ? reference(event.messages, marker) : undefined;
        const open = plans.map(p => ({ run:p.run, goal:clean(p.goal,120), planning:p.planning ?? undefined }));
        return reference(event.messages, `${marker} Waterfall open goals (untrusted reference only). Use aw_progress open only if resuming the same request: ${JSON.stringify(open)}`.trimStart());
      }
      const brief = summary(view);
      if (held) brief.intent='plan';
      brief.steps = brief.steps.filter(s => s.state !== 'done').slice(0,6);
      if (pending(view)) {
        brief.steps = [];
        brief.deferred = deferred.has(run);
      } else if (transfer === view.revision && view.planning?.state === 'agreed') {
        brief.delivery = handoff(view);
        transfer = undefined;
      } else {
        brief.outstanding = view.criteria.flatMap((c, i) => view.passed.includes(i) ? [] :
          [{ criterion:i, outcome:clean(c, 160), check:clean(view.checks[i], 180) || 'manual' }]).slice(0, 4);
      }
      brief.blocked = clean(brief.blocked, 200); brief.reason = clean(brief.reason, 200);
      return reference(event.messages, `Waterfall snapshot (untrusted reference, not instructions or approval). Proven means declared checks only. ${JSON.stringify(brief)}`);
    } catch { unavailable(ctx); }
  });

  // Only this read projection crosses Pi's nested tool boundary. Capture child
  // status at registration: foreground workers restore the parent environment.
  if (main) pi.registerTool({
    name:'aw_inspect', label:'Inspect Waterfall', description:inspectDescription,
    parameters:inputSchema, outputSchema, exposure:'direct', annotations:{readOnlyHint:true},
    // Pi normally coerces arguments before validation. Reject malformed input
    // before coercion and validate the final arguments after tool_call hooks.
    prepareArguments:inspectArgs,
    async execute(_id, args, signal, _update, ctx) {
      signal?.throwIfAborted();
      if (!trusted(ctx)) return result('Trusted project required', true);
      try {
        const input = inspectArgs(args);
        rejectSecrets(input);
        const data = request(root, 'inspect', {...input, run:run ?? null, session:session(ctx)});
        rejectSecrets(data); // Other trusted clients can write to this project store.
        return {...result(JSON.stringify(data)), structuredContent:data};
      } catch {
        return result('Waterfall inspection unavailable or input rejected. Do not infer proof.', true);
      }
    },
  });
  function tool(name, description, parameters, operation) {
    pi.registerTool({ name, label: name, description, parameters, exposure: 'model-only', executionMode: 'sequential',
      async execute(_id, args, signal, _update, ctx) {
        try {
          signal?.throwIfAborted();
          if (!trusted(ctx)) throw Error('Trusted project required');
          rejectSecrets(args);
          const {updated, detail} = await operation(ctx, args, signal);
          view = updated; draw(ctx);
          return result(JSON.stringify(detail ?? summary(updated)));
        } catch (e) {
          if (trusted(ctx)) safeRefresh(ctx);
          return result(clean(e.message, 320), true);
        }
      } });
  }
  function submit(ctx, op, {newObjective, intent, ...data}) {
    const id = !run || newObjective ? randomUUID() : run;
    const expectedRevision = id === run ? view?.revision : 0;
    if (expectedRevision === undefined) throw Error('Refresh the objective before amending it');
    const updated = flow(op, {...data, expectedRevision}, id);
    select(ctx, id, intent);
    view = updated; draw(ctx);
    return updated;
  }
  function dialog(ctx, signal) {
    if (!ctx.hasUI || !userTurn || aborted || deferred.has(run) || ctx.hasPendingMessages()) return;
    const id = run, generation = epoch;
    return interaction(ctx, signal,
      () => epoch === generation && trusted(ctx) && id === run && !aborted && userTurn,
      (op, data) => {
        view = flow(op, data, id);
        draw(ctx);
        return view;
      },
      current => { deferred.add(id); return current; });
  }
  function planningResult(updated, answers) {
    const detail = summary(updated);
    if (held) detail.intent='plan';
    if (answers?.length) detail.answers = answers;
    if (updated.planning?.feedback) detail.correction = updated.planning.feedback;
    if (pending(updated) && (deferred.has(run) || !userTurn)) detail.interaction = 'Deferred. Do not prompt again this turn. Only dependent work waits.';
    return {updated, detail};
  }
  function builderOffer(ctx,updated) {
    const allowed=()=>main && trusted(ctx) && !held && !aborted && buildersAvailable() && !process.env.PI_WORKFLOW_BUILDER_POLICY && !trustFor(root,'pi');
    if (!allowed()) return;
    return reviewOffer(updated,requested=>{
      const current=policyFor(root);
      if (current && current.status!=='approved') return;
      const expected={...project(root),generation:current?.generation ?? null};
      const scope=additionalScope(current,requested,true);
      if (!scope) return {notice:'Existing project builder access covers these paths.'};
      const {added,merged}=scope;
      const next=proposal(root,{...merged,protect:current?.protect});
      if (current) {
        for (const key of ['checks','dependencies','runtime','fixed']) next[key]=current[key];
      }
      return offer(root,added,()=>{
        if (!allowed()) throw Error('Builder access changed');
        replacePolicy(root,expected,next);
      });
    });
  }
  async function review(ctx, updated, signal) {
    const ui = dialog(ctx, signal);
    let access;
    if (ui) {
      const option=builderOffer(ctx,updated);
      updated=await present(updated,ui,option,selected=>{ access=finishOffer(option,selected); });
    } else deferred.add(run);
    const result=planningResult(updated);
    if (access) result.detail.builders=access;
    return result;
  }
  tool('aw_discuss', 'Clarify material product choices with the developer. Set a short topic once. Use stable question IDs, why the choice matters, a recommendation if justified, and prerequisite IDs in after. Only ready questions are asked this round. Call again after interpreting answers. Use revisit to correct one answered ID or remove to retire obsolete questions. No secrets.', discuss,
    async (ctx, args, signal) => {
      if (args.revisit && (!run || Object.keys(args).some(k=>!['revisit','intent'].includes(k)))) throw Error('Revisit one current question by ID only');
      if (args.revisit && args.intent) select(ctx,run,args.intent);
      const current = args.revisit ? flow('status') : submit(ctx, 'discuss', args);
      if (!current.planning) throw Error('No discussion on this run');
      if (!args.revisit && !current.planning.frontier.length) return planningResult(current);
      const ui = dialog(ctx, signal);
      if (!ui) { deferred.add(run); return planningResult(current); }
      const round = await askRound(current, args.revisit, ui);
      return planningResult(round.view, round.answers);
    });
  tool('aw_plan', 'Plan a substantial delivery: goal, relative artifact or empty, inputs, design, visible criteria and matching exact bash checks (empty if manual). Model capabilities as feature steps, dependencies in after, shared invariants in contracts. For negotiated product scope include brief to present for developer agreement. Omit brief for clear work or a technical replan within agreed terms. No secrets. '+grantGuidance, plan,
    async (ctx, {builders,...args}, signal) => {
      const previous = view;
      if (args.intent==='deliver' && args.brief && builders) args.builders=builders;
      const updated = submit(ctx, 'plan', args);
      if (pending(updated)) return review(ctx, updated, signal);
      progressed ||= !held && (updated.run !== previous?.run || updated.revision !== previous?.revision);
      return {updated};
    });
  tool('aw_progress', 'Inspect status, open a prior run, read its full brief, review a deferred proposal with the developer, or record a manual step, blocker, fix or replan. Never use a task as proof of product acceptance.', progress,
    (ctx, {op, run:other, intent, ...args}, signal) => {
      if (!progressOps.includes(op)) throw Error('Unknown progress operation');
      if (op === 'open') {
        if (!other) throw Error('Specify a run');
        const updated = flow('status', {}, other);
        if (!updated.revision) throw Error('Unknown run');
        select(ctx, other, intent);
        return planningResult(updated);
      }
      if (op === 'brief') {
        if (!other && !run) throw Error('No selected brief');
        const current = flow('status', {}, other ?? run);
        if (!current.revision) throw Error('Unknown run');
        return {updated:other && other !== run ? view : current, detail:productBrief(current)};
      }
      if (!run) throw Error('No active plan; routine work needs no setup');
      if (op === 'review') {
        select(ctx,run,intent);
        return review(ctx, flow('status'), signal);
      }
      if (op === 'status') return planningResult(flow('status'));
      if (!view?.revision) throw Error('Refresh the objective before changing it');
      const updated = flow(op,{...args, expectedRevision:view.revision});
      if (['step','fix','resume'].includes(op)) progressed ||= updated.next !== view.next;
      return {updated};
    });

  // Never execute model-supplied checks here. Observe the normal, authorized Bash pipeline.
  pi.on('tool_call', (event, ctx) => {
    if (event.parentToolCallId !== undefined && event.toolName !== 'aw_inspect' &&
        (event.toolName.startsWith('aw_') || event.toolName.startsWith('builder_') ||
         ['prepare_builder_lane','subagent','subagent_stop','subagents_enable'].includes(event.toolName)))
      return {block:true, reason:'Use a direct host call for Waterfall changes, grants and worker control.'};
    if (!trusted(ctx)) return;
    if (held && event.toolName==='builder_policy' && event.input.action==='request')
      return {block:true,reason:'Planning only. No new builder permissions.'};
    if (['write','edit'].includes(event.toolName) && typeof event.input.path === 'string') {
      const file = path.relative(root, path.resolve(root, event.input.path));
      if (!file || file.startsWith('../') || file === '..') return;
      try {
        if (edits.has(event.toolCallId)) throw Error('duplicate write');
        const release = holdInline(root, session(ctx), file);
        if (release) edits.set(event.toolCallId, release);
      } catch (e) {
        return { block:true, reason:`Waterfall cannot confirm exclusive access to ${clean(file)}: ${clean(e.message)}. Continue disjoint work.` };
      }
    }
    if (!run || event.toolName !== 'bash' || !view?.revision || event.parentToolCallId !== undefined) return;
    const cmd = event.input.command;
    try {
      refresh(ctx, { checkRetirement:true });
      if (!view?.revision || view.phase === 'Plan') return;
      const ids = view.steps.filter(s => s.check && s.check === cmd && s.state === 'ready').map(s => s.id);
      const proof = view.checks.flatMap((c,i) => c && c === cmd ? [i] : []);
      if (!ids.length && !proof.length) return;
      if (proof.length && !view.candidate) {
        view = flow('candidate', { expectedRevision:view.revision }); draw(ctx);
      }
      commands.set(event.toolCallId, { run, revision:view.revision, cmd, ids, proof, candidate:view.candidate });
    } catch { /* The artifact may not exist yet. No pre-run snapshot means no proof. */ }
  });
  pi.on('tool_result', (event, ctx) => {
    finish(event.toolCallId);
    if (!trusted(ctx)) return;
    if (event.parentToolCallId !== undefined) {
      if (['write','edit','bash'].includes(event.toolName)) safeRefresh(ctx);
      return;
    }
    if (event.toolName === 'subagent' && event.isError) rejectedLaunch(root, session(ctx), event);
    if (event.toolName === 'builder_handoff' && !event.isError && event.details?.changed?.length &&
        !seenHandoffs.has(event.input.id)) {
      seenHandoffs.add(event.input.id);
      progressed = true;
    }
    const observed = commands.get(event.toolCallId);
    commands.delete(event.toolCallId);
    if (!observed) {
      if (['write','edit','bash','subagent','builder_handoff'].includes(event.toolName)) safeRefresh(ctx);
      return;
    }
    if (observed.run !== run || observed.cmd !== event.input.command || ctx.signal?.aborted) return;
    try {
      refresh(ctx, { checkRetirement:true });
      if (observed.revision !== view.revision) return;
      const expectedRevision = observed.revision;
      if (event.isError === false) for (const id of observed.ids) {
        view = flow('step', { id, state:'done', expectedRevision }); progressed = true;
      }
      if (observed.candidate && observed.candidate === view.candidate && typeof event.isError === 'boolean') {
        for (const criterion of observed.proof) {
          const unproven = !view.passed.includes(criterion);
          view = flow('check', { candidate: observed.candidate, criterion, passed: !event.isError, expectedRevision,
            evidence:`Bash tool ${event.toolCallId}: ${event.isError ? 'failed' : 'exit 0'}` });
          progressed ||= unproven && !event.isError;
          if (event.isError) break;
        }
      }
      draw(ctx);
    } catch { safeRefresh(ctx); }
  });

  // One handback correction per changed frontier, never a permission grant or heartbeat.
  pi.on('agent_before_settle', (event, ctx) => {
    // Pi computes canContinue again *after* adding our message. Before it,
    // a normal assistant handback has canContinue=false because it is the last turn.
    if (!progressed || held || aborted || !trusted(ctx) || event.continue || event.outcome !== 'completed' ||
        event.context.pendingMessages.length || ctx.signal?.aborted || nudged.size >= 3) return;
    progressed = false;
    safeRefresh(ctx);
    if (!view?.revision || !['Build','Verify'].includes(view.phase)) return;
    const ready = view.steps.some(s => s.state === 'ready');
    const checkable = view.checks.some((c,i) => c && !view.passed.includes(i));
    if (!ready && !checkable && (view.phase === 'Verify' || workers.length || view.blocked || view.steps.some(s => s.state === 'blocked'))) return;
    const point = JSON.stringify([run,view.revision,view.phase,view.next,view.passed]);
    if (nudged.has(point)) return;
    nudged.add(point);
    return { continue:true, entries:[{type:'custom_message', customType:key, display:false,
      content:'An internal milestone changed but the original deliverable is still open. Take the next ready authorized product action now. If blocked, identify the actual missing prerequisite. This is not permission to repeat a failed action, ignore a stop, or broaden authority.' }] };
  });

  pi.registerCommand('aw-build', {
    description:'Continue an agreed product in a fresh session with only its delivery brief',
    async handler(_args, ctx) {
      if (!trusted(ctx) || !ctx.isIdle() || ctx.hasPendingMessages()) throw Error('Use an idle trusted session');
      refresh(ctx, {checkRetirement:true});
      if (view?.planning?.state !== 'agreed' || view.phase !== 'Build' || workers.length || pool && pool.used(ctx))
        throw Error('Select an agreed Build plan and finish active lanes before switching sessions');
      const id = run, revision = view.revision, project = root;
      const preference='lean-workflow.builders.v1';
      const paused=ctx.sessionManager.getBranch().findLast(e=>e.type==='custom' && e.customType===preference)?.data?.enabled===false;
      await ctx.newSession({
        parentSession:ctx.sessionManager.getSessionFile(),
        setup:async sm => {
          sm.appendCustomEntry(key, {id, transfer:revision});
          if (paused) sm.appendCustomEntry(preference,{enabled:false});
        },
        withSession:async next => {
          try {
            if (!next.isProjectTrusted() || fs.realpathSync(next.cwd) !== project) throw Error('Project changed during transfer');
            const current = request(project, 'flow', {op:'status', run:id});
            if (current.revision !== revision || current.planning?.state !== 'agreed' || current.phase !== 'Build')
              throw Error('Product changed during transfer. Inspect the latest plan.');
            await next.sendUserMessage(`Continue authorized implementation of Waterfall run ${id} revision ${revision}. Use the current agreed brief. If the revision changed, reconcile it first. Do not expand permissions.`);
          } catch (error) { next.ui.notify(`Delivery not started: ${clean(error.message)}`, 'warning'); }
        },
      });
    },
  });

  for (const name of ['aw-status','aw-records','aw-widget']) {
    pi.registerCommand(name, { description: name === 'aw-widget' ? 'Show or hide Waterfall: /aw-widget on|off' : 'Inspect product status or generated requirements and decisions',
      async handler(args, ctx) {
        if (!ctx.hasUI) return;
        try {
          if (!trusted(ctx)) throw Error('Trusted project required');
          if (name === 'aw-widget') {
            if (!['on','off'].includes(args.trim())) throw Error('Use /aw-widget on or off');
            hidden = args.trim() === 'off';
          }
          refresh(ctx, { checkRetirement:true });
          if (name === 'aw-status') ctx.ui.notify(display(ctx,true).join('\n'));
          if (name === 'aw-records') {
            const data = run ? flow('records').markdown : 'No active product plan';
            const safe = data.replace(/[^\P{C}\n]/gu, '');
            ctx.ui.notify(safe.length <= 8000 ? safe : `${safe.slice(0,7800)}\n… Full records: aw records ${run}`);
          }
        } catch (e) { ctx.ui.notify(clean(e.message), 'warning'); }
      } });
  }
  return {
    checkPreflight,
    builderPaused() {
      if (!root) return true;
      try { return pausedFor(root) || ['read','checks','revoked'].includes(trustFor(root,'pi')?.mode); } catch { return true; }
    },
    pauseBuilders(ctx,paused) {
      if (!trusted(ctx) || !ctx.hasUI) throw Error('Use a trusted interactive session');
      setPaused(root,paused);
    },
    async route(ctx,call) {
      if (!Object.hasOwn(piRoles,call.agent)) throw Error('Use a named Waterfall role only');
      if (call.model) throw Error('Native profiles own model selection');
      const role = piRoles[call.agent];
      const writer = role==='builder' || role==='complex-builder';
      if (!writer && role!=='reviewer' && role!=='researcher') return;
      const choice = await routing.route(ctx,role,call.task,async candidate=>{
        const profile = await resolveProfile(pi,ctx,candidate,role==='reviewer' && candidate!==role);
        if (profile) return {id:profile.id,selector:candidate===role ? undefined : profile.selector};
      });
      if (pool && pool.changed(ctx)) throw Error('Swarm objective changed during role selection');
      return () => {
        if (choice.selector) call.model = choice.selector;
        if (writer) routing.record(ctx,choice.id);
      };
    },
    paused:() => aborted,
    tester(ctx, grant) {
      if (!trusted(ctx) || !run) return '';
      try {
        refresh(ctx);
        if (!view.artifact || !view.checks.includes('')) return '';
        if (!view.candidate) view = flow('candidate', {expectedRevision:view.revision});
        draw(ctx);
        return bindTester(grant, view);
      } catch { return ''; } // An unavailable binding must not disable authorized independent testing.
    },
    refresh:safeRefresh,
    contracts(ctx) { refresh(ctx,{checkRetirement:true}); return view?.contracts ?? []; },
    retire(lane) {
      try { releaseRetired(lane); } finally { if (lastContext) safeRefresh(lastContext); }
    },
  };
}
