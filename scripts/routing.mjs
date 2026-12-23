// Names differ between hosts. Model identity and review policy do not.
export const models = Object.freeze({
  astra:'gpt-6.3-astra', luna:'gpt-6-luna', terra:'gpt-6.1-terra', sol:'gpt-6.2-sol',
});
export const roster = Object.freeze({
  main:['astra','high'], architect:['astra','high'], scout:['luna','low'],
  researcher:['terra','medium'], builder:['terra','medium'], 'complex-builder':['sol','high'],
  reviewer:['sol','high'], tester:['sol','medium'], critic:['sol','xhigh'],
});
export const piRoles = Object.freeze({astra:'architect',luna:'scout',terra:'researcher',sol:'reviewer',
  'workflow-builder':'builder','workflow-complex-builder':'complex-builder',
  'workflow-tester':'tester','workflow-critic':'critic'});

export function profileRoute(role) {
  const [model,effort] = roster[role];
  return ['openai-codex/'+models[model],effort];
}

export function selectRoute(role, task, authors, available) {
  if (!Object.hasOwn(roster,role)) throw Error('Unknown Waterfall assignment');
  const [family,effort] = roster[role];
  if (role === 'researcher' && /^\s*\[hard\]/i.test(task)) return [models.sol,'high'];
  if (role === 'reviewer') {
    const hint = /^\s*\[author:(astra|terra|sol|luna)\]/i.exec(task)?.[1].toLowerCase();
    const choices = [models.sol,models.astra,models.terra].filter(id=>available.has(id));
    const different = choices.find(id=>!authors.has(id) && id!==models[hint]);
    // If everyone contributed, avoid the declared author or complex builder first.
    const avoid = models[hint] ?? (authors.has(models.sol) ? models.sol : undefined);
    return [different ?? choices.find(id=>id!==avoid) ?? choices[0] ?? models.sol,effort];
  }
  return [models[family],effort];
}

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
  pi.on('session_tree',restore);
  pi.on('tool_result',(event,ctx)=>{
    if (!event.isError && ['write','edit','apply_patch'].includes(event.toolName) && enabled(ctx)) record(ctx,ctx.model?.id);
  });
  // A main-model default is not permission to switch providers or override CLI choices.
  pi.on('session_start',async (event,ctx)=>{
    restore(event,ctx);
    if (!enabled(ctx) || !ctx.model || process.argv.some(a=>/^--model(?:=|$)/.test(a))) return;
    const preferred = ctx.modelRegistry.getAvailable().find(m=>m.provider===ctx.model.provider && m.id===models.astra);
    if (!preferred) return;
    const explicitEffort = process.argv.some(a=>/^--thinking(?:=|$)/.test(a));
    const level = explicitEffort ? pi.getThinkingLevel() : roster.main[1];
    if (ctx.model.id!==preferred.id && !await pi.setModel(preferred)) return;
    if (level && pi.getThinkingLevel()!==level) pi.setThinkingLevel(level);
  });
  return {
    route(ctx,role,task) {
      if (!enabled(ctx)) throw Error('Use a trusted Waterfall project');
      const provider = ctx.model?.provider;
      const available = new Set(ctx.modelRegistry.getAvailable().filter(m=>m.provider===provider).map(m=>m.id));
      const [id,effort] = selectRoute(role,task,authors.get(objective() ?? null) ?? new Set(),available);
      if (!available.has(id)) throw Error(`Waterfall ${role} needs ${id} on ${provider}. No legacy substitution. Continue independent work.`);
      return {model:`${provider}/${id}:${effort}`,id};
    },
    record,
  };
}
