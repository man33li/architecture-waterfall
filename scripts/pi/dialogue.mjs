import { rejectSecrets } from './coordination.mjs';
import { grantChoice } from './grants.mjs';

// Keep a short status in automatic context. Read the full terms only on demand.
export function productBrief(view) {
  const {run, revision, phase, next, planning} = view;
  const {goal, artifact, criteria, design, brief, steps, contracts, decisions} = planning?.draft ?? view;
  return {run, revision, phase, next, state:planning?.state, goal, artifact, criteria, design, brief,
    steps, contracts, decisions, feedback:planning?.feedback,
    discussion:planning && planning.state !== 'agreed' ? planning.dialogue : undefined};
}

export function pending(view) {
  return view?.planning && view.planning.state !== 'agreed';
}

function display(value) {
  return String(value).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, c => c === '\n' ? '\n    ' : ' ');
}

// Product agreement covers the visible promise, not execution of draft commands.
function terms({goal, artifact, criteria, design, brief}) {
  const lines = [`Goal: ${display(goal)}`, `Deliver: ${display(artifact || 'Integrated source')}`,
    `Journey: ${display(brief.journey)}`, ...criteria.map(c => `Success: ${display(c)}`)];
  for (const [key,label] of Object.entries({nonGoals:'Excluded', avoid:'Avoid', constraints:'Constraint',
    assumptions:'Assumption', alternatives:'Alternative'})) {
    for (const item of brief[key]) lines.push(`${label}: ${display(item)}`);
  }
  for (const t of brief.terms) lines.push(`Term: ${display(t.term)} — ${display(t.meaning)}`);
  lines.push(`Proposed route: ${display(design)}`);
  if (brief.readiness) lines.push(`Builder perspective: ${display(brief.readiness)}`);
  return lines.join('\n');
}

// A native selector is not scrollable. Never truncate the terms before agreement.
function pages(text) {
  const width = Math.max(20, (process.stdout.columns || 80) - 6);
  const height = Math.max(3, (process.stdout.rows || 24) - 15);
  const lines = [];
  for (const line of text.split('\n')) {
    const chars = [...line];
    for (let start = 0; start < chars.length; start += width) lines.push(chars.slice(start, start + width).join(''));
  }
  const out = [];
  for (let i = 0; i < lines.length; i += height) out.push(lines.slice(i, i + height).join('\n'));
  return out;
}

export async function present(view, dialog, option, onAgreement) {
  const {planning, revision} = view;
  if (planning?.state !== 'proposed') throw Error('No current proposal to review');
  const access=option?.lines?.map(display).join('\n') ?? option?.notice;
  const screens = pages(terms(planning.draft)+(access ? '\n'+access : ''));
  const agree = 'Agree to these product terms', revise = 'Request changes', next = 'Next page', back = 'Previous page';
  for (let i = 0; i < screens.length;) {
    const title = `Product brief · revision ${revision} · ${i+1}/${screens.length}\n${screens[i]}\nOrdinary agreement changes no permissions. No release or deployment.`;
    const options = i === screens.length - 1 ? [revise, agree] : [next, revise];
    if (option?.save && i===screens.length-1) options.push(grantChoice);
    if (i) options.push(back);
    const choice = await dialog.select(title, options);
    if (choice === back && i) { i--; continue; }
    if (choice === next && i < screens.length - 1) { i++; continue; }
    if (i===screens.length-1 && (choice===agree || (option?.save && choice===grantChoice))) {
      const agreed=dialog.commit(view,'approve',{});
      onAgreement(choice===grantChoice);
      return agreed;
    }
    if (choice === revise) {
      const reason = await dialog.input('What should change in this brief?');
      if (reason) return dialog.commit(view, 'revise', {reason});
    }
    return dialog.defer(view);
  }
}

export async function askRound(view, revisit, dialog) {
  const {dialogue, frontier} = view.planning;
  const round = revisit ? [revisit] : frontier;
  const answers = [];
  let skipped = false;
  for (const id of round) {
    const q = dialogue.questions.find(q => q.id === id);
    if (!q || (revisit && !q.answer)) throw Error('Revisit a settled question by its ID');
    const title = [display(q.question), `Why: ${display(q.why)}`];
    if (q.answer) title.push(`Previous: ${display(q.answer)}`);
    if (q.recommendation) title.push(`Recommendation: ${display(q.recommendation)}`);
    const accept = 'Use recommendation', custom = 'Give my own answer', skip = 'Decide this later';
    const choice = await dialog.select(title.join('\n'), q.recommendation ? [accept, custom, skip] : [custom, skip]);
    if (choice === skip) { skipped = true; continue; }
    const answer = choice === custom ? await dialog.input(display(q.question)) : choice === accept ? q.recommendation : undefined;
    if (!answer) return {view:dialog.defer(view), answers};
    view = dialog.commit(view, 'answer', {id, answer});
    answers.push({id, answer});
  }
  return {view:skipped ? dialog.defer(view) : view, answers};
}

export function interaction(ctx, signal, isCurrent, save, defer) {
  const guard = () => {
    signal?.throwIfAborted();
    if (!isCurrent() || ctx.hasPendingMessages()) throw Error('Planning context changed. Refresh before continuing.');
  };
  return {
    select(title, options) { guard(); return ctx.ui.select(title, options, {signal}); },
    async input(title) { guard(); return (await ctx.ui.input(title, undefined, {signal}))?.trim(); },
    commit(view, op, data) {
      guard();
      rejectSecrets(data);
      return save(op, {...data, expectedRevision:view.revision});
    },
    defer(view) { guard(); return defer(view); },
  };
}

export function handoff(view) {
  const {brief, design, criteria} = view;
  const terms = {journey:brief.journey, design, criteria, constraints:brief.constraints,
    nonGoals:brief.nonGoals, avoid:brief.avoid, assumptions:brief.assumptions, terms:brief.terms};
  return Buffer.byteLength(JSON.stringify(terms)) <= 4096 ? terms :
    {notice:'Long agreement. Read aw_progress brief for the full terms before implementing.'};
}
