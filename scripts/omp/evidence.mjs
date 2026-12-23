// Observe only completed foreground commands. The model cannot submit check results.
export function registerEvidence(pi, host) {
  const commands = new Map();
  const nudged = new Set();
  host.resetEvidence = () => { commands.clear(); nudged.clear(); };
  pi.on('tool_call', (event,ctx) => {
    if (!host.run || event.toolName !== 'bash' || event.parentToolCallId || event.input.name ||
        event.input.pty || !host.enabled(ctx)) return;
    const command = event.input.command;
    if (typeof command !== 'string' || !command.trim()) return;
    try {
      let view = host.refresh(ctx);
      if (!view?.revision || view.phase === 'Plan') return;
      const steps = view.steps.filter(s => s.check === command && s.state === 'ready').map(s => s.id);
      const criteria = view.checks.flatMap((c,i) => c === command ? [i] : []);
      if (!steps.length && !criteria.length) return;
      if (criteria.length && !view.candidate) {
        try {
          view = host.flow('candidate', {expectedRevision:view.revision});
          host.update(ctx,view);
        } catch { /* A missing artifact cannot earn proof. A build step may still produce it. */ }
      }
      commands.set(event.toolCallId, {run:view.run, revision:view.revision, candidate:view.candidate, command, steps, criteria});
    } catch (error) { host.unavailable(ctx,error); }
  });

  pi.on('tool_result', (event,ctx) => {
    if (!host.enabled(ctx)) return;
    const record = commands.get(event.toolCallId);
    commands.delete(event.toolCallId);
    if (event.toolName === 'todo' && !event.isError && !event.details?.uncommitted && event.details?.phases)
      host.todos(ctx,event.details.phases);
    if (!record) {
      if (['bash','edit','write','task','aw_handoff'].includes(event.toolName)) host.safeRefresh(ctx);
      return;
    }
    const d = event.details;
    if (event.toolName !== 'bash' || event.parentToolCallId || record.run !== host.run || record.command !== event.input.command ||
        !Number.isFinite(d?.wallTimeMs) || d.timedOut || d.outputIncomplete || d.async || d.service || d.backgroundJobs?.length ||
        typeof event.isError !== 'boolean') return;
    const pass = !event.isError && (d.exitCode === undefined || d.exitCode === 0);
    try {
      let view = host.refresh(ctx);
      if (view?.revision !== record.revision) return;
      const expectedRevision = record.revision;
      if (pass) for (const id of record.steps) {
        view = host.flow('step',{id, state:'done', expectedRevision});
        host.progressed = true;
      }
      if (record.candidate && record.candidate === view.candidate) {
        for (const criterion of record.criteria) {
          const advanced = pass && !view.passed.includes(criterion);
          view = host.flow('check',{expectedRevision, candidate:record.candidate, criterion, passed:pass,
            evidence:`OMP bash ${event.toolCallId}: ${pass ? 'exit 0' : 'failed'} (${d.wallTimeMs} ms)`});
          host.progressed ||= advanced;
          if (!pass) break;
        }
      }
      host.update(ctx,view);
    } catch { host.safeRefresh(ctx); } // A concurrent replan or invalidation wins over an old result.
  });
  pi.on('tool_execution_end', event => { commands.delete(event.toolCallId); });
  pi.on('session_stop', (event,ctx) => {
    host.interactive = false;
    const advanced = host.progressed;
    host.progressed = false;
    if (!advanced || !host.enabled(ctx) || !host.run || host.held || host.deferred.has(host.run) ||
        event.signal.aborted || event.session_id !== host.session(ctx) || ctx.hasPendingMessages() ||
        ['aborted','error'].includes(event.last_assistant_message?.stopReason) ||
        ctx.getAsyncJobSnapshot()?.running?.length || ctx.sessionModes?.getState().plan.status === 'active') return;
    const view = host.safeRefresh(ctx);
    if (!view || !['Build','Verify'].includes(view.phase)) return;
    const ready = view.steps.some(s => s.state === 'ready');
    const checkable = view.checks.some((cmd,i) => cmd && !view.passed.includes(i));
    if (!ready && (view.blocked || view.steps.some(s => s.state === 'blocked') || !checkable)) return;
    const point = JSON.stringify([view.run,view.revision,view.phase,view.next,view.passed]);
    if (nudged.has(point)) return;
    nudged.add(point);
    return {continue:true, additionalContext:'The requested product is still open after an internal milestone. Take the next ready authorized action on the actual deliverable. If blocked, identify the prerequisite. Do not override a pause, retry a denied action, or claim uncleared checks.'};
  });
}
