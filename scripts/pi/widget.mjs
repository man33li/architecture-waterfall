import { clean } from './service.mjs';

const short = (s, limit = 70) => {
  const text = clean(s, limit + 1);
  return [...text].length > limit ? [...text].slice(0, limit - 1).join('') + '…' : text;
};

export function summary(view) {
  if (!view?.revision) return { phase: 'Idle' };
  const { run, phase, goal, artifact, steps, passed, criteria, next, reason, blocked } = view;
  const planning = view.planning;
  const shared = {run, revision:view.revision, phase, goal:short(goal,400), next:short(next,300), reason, blocked,
    planning:planning?.state};
  if (planning && planning.state !== 'agreed') {
    return {...shared, steps:[], ready:planning.frontier,
      open:planning.dialogue.questions.filter(q => !q.answer).length};
  }
  return {...shared, artifact, steps:steps.map(({id, kind, state}) => ({id, kind, state})), passed, total:criteria.length};
}

export function lines(view, workers, detail = false) {
  const lanes = workers.length ? `  |  ${workers.length} lane${workers.length === 1 ? '' : 's'}` : '';
  const drift = workers.filter(w => w.drift?.length).length;
  const team = `${lanes}${drift ? ` (${drift} drifted)` : ''}`;
  if (!view?.revision) return [`Waterfall · Idle${team}  |  /aw-status`];
  const { phase, goal, steps, criteria, passed, next, blocked, reason } = view;
  if (view.planning && view.planning.state !== 'agreed') {
    const {planning, ready, open} = summary(view);
    const out = [`Waterfall · Plan · ${planning}  |  ${open} open, ${ready.length} ready${team}`,
      `Goal: ${short(goal, detail ? 512 : 76)}`, `Next: ${short(next, detail ? 360 : 76)}`];
    if (detail) {
      out.push(`Run: ${clean(view.run)}  |  revision ${view.revision}`);
      for (const q of view.planning.dialogue.questions) {
        const state = q.answer ? 'settled' : ready.includes(q.id) ? 'ready' : 'waiting';
        out.push(`[${state}] ${q.id}: ${clean(q.question)}`);
      }
      if (view.planning.feedback) out.push(`Correction: ${clean(view.planning.feedback)}`);
    }
    return out;
  }
  const tasks = steps.filter(s => s.kind === 'task');
  const progress = tasks.length ? `  |  tasks ${tasks.filter(s => s.state === 'done').length}/${tasks.length}` : '';
  const title = phase === 'Proven' ? 'Proven (checks only)' : phase;
  const out = [`Waterfall · ${title}${progress}  |  proof ${passed.length}/${criteria.length}${team}`,
    `Goal: ${short(goal, detail ? 512 : 76)}`, `Next: ${short(next, detail ? 360 : 76)}`];
  if (blocked || reason) out.push(`${blocked ? 'Blocked' : 'Reason'}: ${short(blocked || reason)}`);
  if (detail) {
    out.push(`Run: ${clean(view.run)}  |  candidate: ${clean(view.artifact) || 'integrated inputs'}`);
    for (const s of steps) out.push(`${s.kind} ${s.id} [${s.state}] ${clean(s.title)}${s.reason ? ': ' + clean(s.reason) : ''}`);
    criteria.forEach((c, i) => {
      const failed = view.receipts.some(r => r.criterion === i && !r.passed);
      const label = failed ? 'FAIL' : passed.includes(i) ? 'PASS' : 'OPEN';
      out.push(`${label} ${i} (${view.checks[i] ? 'command' : 'manual'}): ${clean(c)}`);
    });
    for (const w of workers) out.push(`${clean(w.worker)}: ${w.read.length} reads, ${w.write.length} writes, ${w.drift.length} changed inputs`);
  }
  return out;
}
