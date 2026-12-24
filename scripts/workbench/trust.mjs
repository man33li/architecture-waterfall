import fs from 'node:fs';
import { discover } from './discovery.mjs';
import { saveTrust,baseline,trustFor,watchTrust } from './policy.mjs';

export function projectMode(root,host,resuming) {
  if (process.env.AW_MODE==='ordinary') return false;
  const decision=trustFor(root,host);
  if (decision?.generation==='replaced' || decision?.generation==='invalid') return false;
  return resuming || process.env.AW_MODE==='project' || Boolean(decision && decision.mode!=='revoked');
}

const choices=new Map([
  ['Cancel — keep current access',null],
  ['Waterfall + Trusted Development — remember for this project','development'],
  ['Read-only — explore, share and plan','read'],
  ['Custom — private edits without execution','edits'],
  ['Custom — isolated checks without builders','checks'],
  ['Revoke Waterfall workspace access','revoked'],
]);
const modes={development:'Trusted Development',read:'Read-only',edits:'Custom: edits',checks:'Custom: checks',revoked:'Revoked'};
export const trustGuide='Reuse the /aw-enable choice; no second /aw-trust step. In Trusted Development main proactively prepares declared dependencies, local tools and approved caches through the normal host shell within existing authority. Use aw_work scope preparation: node <program> <host> <stack> --help. Prefer project wrappers. No recipes is not a ban on authorized main work. Workers use only scoped offline checks. Activation alone grants no network, credential, system, paid, destructive or publication rights.';
function accessLabel(trust) {
  if (!trust) return 'Not set';
  if (trust.generation==='replaced') return 'Checkout changed';
  if (trust.generation==='invalid') return 'Unavailable';
  return modes[trust.mode];
}
export function summary(trust) {
  if (!trust) return 'No workspace decision; existing explicit permissions only';
  return `${accessLabel(trust)}${trust.limited ? ' · existing builder limits' : ''}${trust.manual ? ' · explicit engineering policy' : ''}`;
}

const statusKey='architecture-waterfall.access';
export function registerTrust(pi,{host,enabled,prior,held,enroll,activate,active,main=()=>true}) {
  let watched, stop, context, epoch=0;
  function detach() {
    stop?.();
    stop=watched=context=undefined;
  }
  function draw(ctx) {
    if (!main(ctx)) return;
    if (!ctx.hasUI) return detach();
    let on=false, access='Unavailable';
    try {
      if (ctx.isProjectTrusted()) {
        const root=fs.realpathSync(ctx.cwd);
        if (watched!==root) {
          detach();
          watched=root;
          stop=watchTrust(root,host,()=>{ if (context) draw(context); });
        }
        context=ctx;
        on=active(ctx);
        const trust=trustFor(root,host);
        access=accessLabel(trust)+(trust?.limited || trust?.manual ? ' (limited)' : '');
      } else {
        detach();
        access='Host untrusted';
      }
    } catch { /* A failed policy read is not an unset decision. */ }
    ctx.ui.setWidget(statusKey,[`/aw-enable: ${on?'ON':'OFF'}  |  /aw-trust: ${access}`]);
  }
  const events=host==='omp' ? ['session_start','session_switch','session_tree','session_branch','session_clear','before_agent_start','session_stop'] :
    ['session_start','session_tree','before_agent_start','agent_settled'];
  for (const event of events) pi.on(event,(_event,ctx)=>{
    if (main(ctx) && event.startsWith('session_') && event!=='session_stop') epoch++;
    draw(ctx);
  });
  pi.on('session_shutdown',(_event,ctx)=>{
    if (!main(ctx)) return;
    epoch++;
    detach();
    if (ctx.hasUI) ctx.ui.setWidget(statusKey,undefined);
  });
  async function handler(args,ctx) {
      if (!ctx.hasUI) return;
      const notify=(text,level='info')=>ctx.ui.notify(text,level);
      const started=epoch;
      try {
        if (!enabled(ctx)) throw Error('Use an enabled, trusted main project');
        const root=fs.realpathSync(ctx.cwd),session=ctx.sessionManager.getSessionId();
        const before=baseline(root,host), previous=prior(ctx);
        const status=summary(before.trust)+(previous.enroll ? ' · Waterfall inactive' : '');
        if (args.trim()==='status') return notify(`${root}\n${status}`);
        if (args.trim()) throw Error('Use /aw-enable, /aw-trust or /aw-trust status');
        if (process.env.AW_MODE==='ordinary') throw Error('Restart without AW_MODE=ordinary to change workspace access');
        const locked=held(ctx);
        let scope;
        try { scope=discover(root,previous.builders); }
        catch { scope={read:[],write:[],stacks:[],missing:['discovery unavailable'],commands:{},unavailable:true}; }
        const title=[`Waterfall project authorization · ${host}`,JSON.stringify(root),`Current: ${status}`,
          'Selecting access enables Waterfall for this checkout on this host. Use AW_MODE=ordinary for one ordinary launch.',
          'Recommended: Trusted Development. Remember until changed or revoked.',
          'Eligible source and shared findings; private edits, offline builds, tests, diagnostics and disposable app checks.',
          'Trusted Development: main can prepare dependencies and local tools under existing host permissions. Workers reuse scoped resources offline.',
          'Development and checks can run project code inside the sandbox. New eligible sources and tools are discovered automatically. Host permissions are separate.',
          'No credentials, deployment, host changes, paid or destructive actions. Existing restrictions remain.',
          `Detected: ${scope.stacks.join(', ') || 'source only'}. Unavailable: ${scope.missing.join(', ') || 'none detected'}.`,
          previous.restricted ? 'Existing builder restrictions take precedence.' : '',
          before.manual ? 'Existing engineering policy takes precedence.' : '',
          locked ? 'Planning only: no new development rights.' : ''].filter(Boolean).join('\n');
        const options=[...choices.keys()].filter(k=>!(locked || scope.unavailable) || [null,'read','revoked'].includes(choices.get(k)));
        let answer;
        if (host==='omp') {
          const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
          const form=`<form><h2>Project authorization</h2><p>${escape(title).replaceAll('\\n','<br>')}</p>`+
            `<label>Workspace access<select name="level">${options.map(k=>`<option value="${choices.get(k) ?? 'cancel'}">${escape(k)}</option>`).join('')}</select></label></form>`;
          const reply=await ctx.ui.formDialog(form);
          if (!reply?.timedOut && !reply?.cancelled && !reply?.notes?.length)
            answer=options.find(k=>choices.get(k)===reply?.data?.level);
        } else answer=await ctx.ui.select(title,options);
        const mode=choices.get(answer);
        if (!mode || !options.includes(answer)) return notify('Workspace access unchanged.');
        if (!enabled(ctx) || session!==ctx.sessionManager.getSessionId() || fs.realpathSync(ctx.cwd)!==root ||
            held(ctx)!==locked || ctx.hasPendingMessages() || ctx.signal?.aborted || JSON.stringify(prior(ctx))!==JSON.stringify(previous))
          throw Error('Project or authorization changed; no decision saved');
        if (!['read','revoked'].includes(mode) && JSON.stringify(discover(root,previous.builders))!==JSON.stringify(scope))
          throw Error('Discovered inputs changed. Review the workspace again.');
        const register=previous.enroll && mode!=='revoked';
        const saved=saveTrust(root,host,before,mode,previous,register ? enroll : undefined);
        if (mode!=='revoked') await activate(ctx);
        return notify(`Workspace saved: ${summary(saved)}${previous.restricted?' · existing restrictions retained':''}`);
      } catch(error) { return notify('Waterfall: '+error.message,'warning'); }
      finally { if (started===epoch) draw(ctx); }
  }
  pi.registerCommand('aw-enable',{description:'Enable Waterfall and choose access for this checkout',handler});
  pi.registerCommand('aw-trust',{description:'Review, change or revoke workspace access. /aw-trust status shows the current decision.',handler});
}

export function workspaceGuard(ctx,host,event,active) {
  if (!ctx.isProjectTrusted()) return;
  try {
    const trust=trustFor(fs.realpathSync(ctx.cwd),host);
    if (!trust || (!active && trust.generation==='replaced')) return;
    const reason=restriction(trust,event);
    if (reason) return {block:true,reason};
    if (!active && trust.mode!=='development' && ['task','subagent'].includes(event.toolName) && !lifecycle(event))
      return {block:true,reason:'Restricted projects require scoped delegation'};
  } catch { return {block:true,reason:'Workspace access could not be verified'}; }
}

// This is a guard on managed tool calls, not an OS sandbox for the main process.
const inspection=new Set(['read','grep','glob','ls','find','aw_inspect','aw_recall','aw_lint','aw_status','aw_discuss','aw_plan','aw_progress','aw_swarm','aw_work','todo','ask','wait','subagent_status','subagent_wait','subagent_stop','subagent_inspector','subagent_agents','yield']);
function lifecycle({toolName,input}) {
  if (toolName!=='subagent' || !input) return false;
  if (input.action==='status' && input.options?.view==='fleet' && Object.keys(input.options).length===1)
    return Object.keys(input).every(k=>k==='action' || k==='options');
  return ['status','result','stop'].includes(input.action) && Object.keys(input).every(k=>k==='action' || k==='id');
}
export function restriction(trust,event) {
  if (!trust) return;
  const {mode}=trust,tool=event.toolName;
  if (tool==='aw_delegate' || (tool==='builder_policy' && event.input.action==='request')) return 'Use /aw-trust to change workspace access';
  if (mode==='development') return;
  const edit=mode==='edits';
  if (tool==='builder_policy' && event.input.action==='inspect') return;
  if (inspection.has(tool)) return;
  if (edit && ['aw_scope','aw_handoff','prepare_builder_lane','builder_handoff'].includes(tool)) return;
  if (tool==='task' || tool==='subagent') {
    const items=event.input.tasks ?? [event.input];
    if (lifecycle(event)) return;
    if (mode!=='revoked' && items.every(row=>row.agent && (!row.agent.includes('builder') || edit) && !row.agent.includes('tester'))) return;
  }
  return `Workspace ${modes[mode]} does not allow ${tool}. Use /aw-trust to change access.`;
}
