import { randomUUID } from 'node:crypto';
import { trustFor } from './workbench/policy.mjs';
import { accessList, builderSnapshot, rejectSecrets, updateBuilders } from './service.mjs';
import { additionalScope, finishOffer, grantChoice, grantGuidance, offer, reviewOffer } from './grants.mjs';

const operations = ['status', 'open', 'brief', 'review', 'step', 'fix', 'replan', 'blocked', 'resume', 'candidate'];

// Only text nodes receive project or developer text. Control names and option values are ours.
function html(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/\r\n?|\n/g, '<br>').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ');
}

function choices(topic, questions) {
  return `<form><h2>Product choices</h2><p>${html(topic)}</p>` + questions.map((q, i) =>
    `<fieldset><legend>${html(q.question)}</legend><p>Why: ${html(q.why)}</p>
    ${q.answer ? `<p>Previous: ${html(q.answer)}</p>` : ''}
    ${q.recommendation ? `<p>Recommendation: ${html(q.recommendation)}</p>` : ''}
    <label>Choice <select name="q${i}">
      <option value="custom">Give my own answer</option>
      ${q.recommendation ? '<option value="recommendation">Use recommendation</option>' : ''}
      <option value="defer">Decide this later</option>
    </select></label>
    <label>Your answer (blank defers a custom choice)<textarea name="text${i}"></textarea></label></fieldset>`
  ).join('') + '</form>';
}

// Show the complete product promise, not the interview or executable checks.
function proposal({ revision, planning }, option) {
  const { goal, artifact, criteria, design, brief } = planning.draft;
  const field = (label, value) => `<p><strong>${label}:</strong> ${html(value)}</p>`;
  const parts = [`<form><fieldset><legend>Product brief · revision ${revision}</legend>`,
    field('Goal', goal), field('Deliver', artifact || 'Integrated source'), field('Journey', brief.journey)];
  for (const item of criteria) parts.push(field('Success', item));
  for (const [key, label] of Object.entries({ nonGoals: 'Excluded', avoid: 'Avoid', constraints: 'Constraint',
    assumptions: 'Assumption', alternatives: 'Alternative' })) {
    for (const item of brief[key]) parts.push(field(label, item));
  }
  for (const { term, meaning } of brief.terms) parts.push(field('Term', `${term} — ${meaning}`));
  parts.push(field('Proposed route', design));
  if (brief.readiness) parts.push(field('Builder perspective', brief.readiness));
  if (option?.lines) parts.push('<strong>Optional standing builder access</strong>',
    ...option.lines.map(line=>`<p>${html(line)}</p>`));
  else if (option?.notice) parts.push(`<p>${html(option.notice)}</p>`);
  parts.push(`<p>Ordinary agreement changes no permissions. Not permission to run commands, release or deploy.</p>
    <label>Review <select name="decision">
      <option value="defer">Decide later</option>
      <option value="revise">Request changes</option>
      <option value="agree">Agree to these product terms</option>
      ${option?.save ? `<option value="grant">${grantChoice}</option>` : ''}
    </select></label>
    <label>What should change? A correction overrides agreement.<textarea name="reason"></textarea></label>
    </fieldset></form>`);
  return parts.join('');
}

function productBrief({ run, revision, phase, next, planning, ...installed }) {
  const { goal, artifact, inputs, criteria, checks, design, brief, steps, contracts, decisions } = planning?.draft ?? installed;
  const detail = { run, revision, phase, next, state: planning?.state, goal, artifact, inputs, criteria, checks,
    design, brief, steps, contracts, decisions, feedback: planning?.feedback,
    discussion: planning?.state === 'agreed' ? undefined : planning?.dialogue };
  rejectSecrets(detail);
  return detail;
}

export function registerPlanning(pi, host) {
  const z = pi.zod;
  const object = shape => z.object(shape).strict();
  const text = z.string(), id = text.max(96), list = z.array(text);
  const intent = z.enum(['plan', 'deliver']).describe('plan stops at the brief; deliver only when implementation was requested').optional();
  const newObjective = z.boolean().optional();
  const question = object({ id, question: text, why: text, recommendation: text.optional(), after: z.array(id).optional() });
  const step = object({ id, title: text, kind: z.enum(['feature', 'milestone', 'task']),
    parent: id.optional(), after: z.array(id).optional(), check: text.optional() });
  const contract = object({ id, files: list, rule: text });
  const decision = object({ id: id.optional(), decision: text, why: text, revisit: text });
  const section = list.max(16).optional();
  const brief = object({ journey: text, nonGoals: section, avoid: section, constraints: section,
    assumptions: section, alternatives: section, terms: z.array(object({ term: text, meaning: text })).optional(),
    readiness: text.optional() });

  function select(ctx, view, intent) {
    const changed = host.run !== view.run;
    host.update(ctx, view);
    if (changed || intent !== undefined) host.held = intent === 'plan';
    return view;
  }

  function read(ctx, run = host.run, intent, open = false) {
    if (!run) throw Error('No selected objective. Clear work needs no planning setup.');
    const view = host.flow('status', {}, run);
    if (!view.revision) throw Error('Unknown objective');
    return open || run === host.run ? select(ctx, view, intent) : view;
  }

  // Never refresh and retry a mutation: its premises belong to the revision observed by the caller.
  function change(ctx, op, data, previous, intent) {
    if (previous && !previous.revision) throw Error('Refresh the objective before amending it');
    const view = host.flow(op, { ...data, expectedRevision: previous?.revision ?? 0 }, previous?.run ?? randomUUID());
    return select(ctx, view, intent);
  }

  function current(newObjective) {
    if (newObjective || !host.run) return;
    if (host.view?.run !== host.run) throw Error('Refresh the objective before amending it');
    return host.view;
  }

  function status(view, answers) {
    const detail = host.summary(view);
    if (answers?.length) detail.answers = answers;
    if (view.planning?.feedback) detail.correction = view.planning.feedback;
    if (host.held) detail.intent = 'plan';
    if (host.deferred.has(view.run)) {
      detail.interaction = 'Deferred. Do not prompt again this turn. Continue independent authorized work.';
    }
    return detail;
  }

  async function dialog(ctx, view, signal, render) {
    const generation = host.generation;
    const available = () => host.interactive && !host.deferred.has(view.run) && !ctx.hasPendingMessages();
    if (!ctx.hasUI || !ctx.ui.formDialog || !available()) return;
    let timedOut = false;
    const response = await ctx.ui.formDialog(render(), { signal, onTimeout() { timedOut = true; } });
    signal?.throwIfAborted();
    if (!host.enabled(ctx) || generation !== host.generation || host.run !== view.run || host.view?.revision !== view.revision) {
      throw Error('Planning context changed. Refresh before continuing.');
    }
    if (!available() || timedOut || response?.timedOut || !response?.data) return;
    rejectSecrets(response.data);
    if (response.notes?.length) rejectSecrets(response.notes);
    return response;
  }

  function builderOffer(ctx,view) {
    const allowed=()=>host.enabled(ctx) && host.buildersEnabled() && !host.held && !trustFor(host.root,'omp') && !host.deferred.has('grant') &&
      ctx.sessionModes?.getState().plan.status!=='active';
    if (!allowed()) return;
    return reviewOffer(view,requested=>{
      const root=host.root, previous=builderSnapshot(root);
      if (previous.policy.buildersRevoked) return;
      const current=previous.policy.builders;
      const scope=additionalScope(current,requested);
      if (!scope) return {notice:'Existing project builder access covers these paths.'};
      const {added,merged}=scope;
      for (const kind of ['read','write','create']) accessList(merged[kind]);
      return offer(root,added,()=>{
        if (!allowed() || host.root!==root) throw Error('Builder access changed');
        updateBuilders(root,previous,{...current,...merged,tests:current?.tests ?? {}});
      });
    });
  }

  async function review(ctx, view, signal) {
    if (view.planning?.state !== 'proposed') throw Error('No current proposal to review');
    let option;
    const reply = await dialog(ctx, view, signal, () => {
      option=builderOffer(ctx,view);
      return proposal(view,option);
    });
    const choice = reply?.data.decision;
    const grant=choice==='grant' && Boolean(option?.save);
    if (choice === 'revise' || choice === 'agree' || grant) {
      const reason = [reply.data.reason?.trim(), ...(reply.notes ?? []).map(note => `${note.option}: ${note.text}`)]
        .filter(Boolean).join('\n');
      if (reason) return status(change(ctx, 'revise', { reason }, view));
      if (choice === 'agree' || grant) {
        const agreed = change(ctx, 'approve', {}, view);
        const builders=finishOffer(option,grant);
        if (!host.held) host.progressed = true;
        return {...status(agreed),builders};
      }
    }
    host.deferred.add(view.run);
    return status(view);
  }

  host.tool('aw_discuss', 'Clarify material product choices only. Give a topic once, stable IDs, why, optional recommendation and prerequisite IDs in after. Only ready choices appear. Adapt before the next round. Revisit one answered ID or remove obsolete IDs. No secrets.',
    object({ topic: text.optional(), questions: z.array(question).max(32).optional(), remove: z.array(id).optional(),
      revisit: id.optional(), newObjective, intent }),
    async (ctx, { revisit, newObjective, intent, ...data }, signal) => {
      const edit = newObjective || data.topic !== undefined || data.questions?.length || data.remove?.length;
      if (revisit !== undefined && edit) throw Error('Revisit one current question by ID only');
      let view = edit ? change(ctx, 'discuss', data, current(newObjective), intent) : read(ctx, host.run, intent);
      if (!view.planning) throw Error('No current discussion. Supply a topic to start one.');
      const { dialogue, frontier } = view.planning;
      const round = dialogue.questions.filter(q => revisit === undefined ? frontier.includes(q.id) : q.id === revisit && q.answer);
      if (revisit !== undefined && !round.length) throw Error('Revisit a settled question by ID');
      if (!round.length) return status(view);
      const reply = await dialog(ctx, view, signal, () => choices(dialogue.topic, round));
      const answers = [];
      // A submitted form covers just the original frontier. Newly ready dependents wait for synthesis.
      if (reply) for (const [i, q] of round.entries()) {
        const name = `q${i}`, choice = reply.data[name];
        if (choice === 'defer') continue;
        const value = reply.data[`text${i}`]?.trim() || (choice === 'recommendation' && q.recommendation);
        if (!value) continue;
        const notes = reply.notes?.filter(note => note.name === name);
        const answer = notes?.length ? [value, ...notes.map(note => `${note.option}: ${note.text}`)].join('\n') : value;
        const item = { id: q.id, answer };
        view = change(ctx, 'answer', item, view);
        answers.push(item);
      }
      if (answers.length !== round.length) host.deferred.add(view.run);
      return status(view, answers);
    });

  const scopes=z.array(text.max(128)).max(12);
  host.tool('aw_plan', 'Track substantial work: goal, relative artifact (empty for source), inputs, route, criteria and matching exact bash checks (empty string for manual). Model capabilities as feature steps, prerequisites in after, shared rules in contracts. Include brief for new product terms to review; omit for clear work or a technical replan. Use newObjective for unrelated work. No secrets. '+grantGuidance,
    object({ goal: text, artifact: text, inputs: list, design: text, criteria: list, checks: list,
      steps: z.array(step).optional(), contracts: z.array(contract).optional(), decisions: z.array(decision).optional(),
      brief: brief.optional(), newObjective, intent,
      builders:object({read:scopes.optional(),write:scopes,create:scopes.optional()}).optional() }),
    (ctx, { newObjective, intent, builders, ...data }, signal) => {
      const previous = current(newObjective);
      if (intent==='deliver' && data.brief && builders) data.builders=builders;
      const view = change(ctx, 'plan', data, previous, intent);
      if (view.planning?.state === 'proposed') return review(ctx,view,signal);
      if (!host.held && view.revision !== previous?.revision) host.progressed = true;
      return status(view);
    });

  host.tool('aw_progress', 'Inspect status, open a run, read its full brief without switching, review a deferred proposal, pin a candidate or record a step, blocker, fix or replan. Step completion is not acceptance proof.',
    object({ op: z.enum(operations), run: id.optional(), id: id.optional(), reason: text.optional(),
      state: z.enum(['ready', 'blocked', 'done']).optional(), intent }),
    (ctx, { op, run, intent, ...data }, signal) => {
      if (!operations.includes(op)) throw Error('Unknown progress operation');
      if (op === 'brief') return productBrief(read(ctx, run));
      if (op === 'open') {
        if (!run) throw Error('Specify the run to open');
        return status(read(ctx, run, intent, true));
      }
      if (run !== undefined) throw Error('Use open to select a run or brief to inspect it');
      if (op === 'review') return review(ctx, read(ctx, host.run, intent), signal);
      if (op === 'status') return host.run ? status(read(ctx)) : { phase: 'Idle' };
      const previous = current();
      if (!previous) throw Error('No active plan; routine work needs no setup');
      const view = change(ctx, op, data, previous);
      if (['step', 'fix', 'resume'].includes(op) && view.next !== previous.next && !host.held) host.progressed = true;
      return status(view);
    });
}
