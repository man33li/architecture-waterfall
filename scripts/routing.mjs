// Only the host resolves selectors and effort. A different model never grants
// another role's tools, write scope or authority to approve its own changes.
const key = 'architecture-waterfall.authors.v1';

export function router(pi, enabled, objective) {
  const authors = new Map();
  function remember(run, id) {
    if (!authors.has(run)) authors.set(run,new Set());
    authors.get(run).add(id);
  }
  function restore(_event,ctx) {
    authors.clear();
    if (!enabled(ctx)) return;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === 'custom' && entry.customType === key && entry.data?.root === ctx.cwd)
        remember(entry.data.run,entry.data.id);
    }
  }
  function record(ctx,id) {
    const run = objective() ?? null;
    if (id && !authors.get(run)?.has(id)) {
      remember(run,id);
      pi.appendEntry(key,{root:ctx.cwd,run,id});
    }
  }
  pi.on('session_start',restore);
  pi.on('session_tree',restore);
  pi.on('tool_result',(event,ctx)=>{
    if (!event.isError && ['write','edit','apply_patch'].includes(event.toolName) && enabled(ctx)) record(ctx,ctx.model?.id);
  });

  async function route(ctx,role,task,resolve) {
    if (!enabled(ctx)) throw Error('Use a trusted Waterfall project');
    if (role==='researcher' && /^\s*\[hard\]/i.test(task)) {
      const hard = await resolve('complex-builder');
      if (!hard) throw Error('Hard research needs the configured complex builder model. No legacy substitution.');
      return hard;
    }
    const native = await resolve(role);
    if (role!=='reviewer') {
      if (!native) throw Error(`No available native model for ${role}. No legacy substitution.`);
      return native;
    }
    const writers = authors.get(objective() ?? null);
    const hint = /^\s*\[author:([^\]\s]+)\]/i.exec(task)?.[1].toLowerCase();
    const hinted = id => hint && [id.toLowerCase(), id.toLowerCase().replace(/(-\d+)+$/,'')]
      .some(name=>name===hint || name.endsWith('-'+hint));
    let fallback;
    for (const candidate of ['reviewer','architect','researcher']) {
      const choice = candidate==='reviewer' ? native : await resolve(candidate);
      if (!choice || hinted(choice.id)) continue;
      if (!writers?.has(choice.id)) return choice;
      fallback ??= choice;
    }
    if (fallback || native) return fallback ?? native;
    throw Error('No configured reviewer model is available');
  }
  return {route,record,restore};
}
