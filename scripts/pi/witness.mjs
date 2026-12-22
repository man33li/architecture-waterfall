import fs from 'node:fs';
import path from 'node:path';
import { digest, MAX_APP } from '../tester/grant.mjs';
import { newPrivate, readPrivate } from '../builder/lane.mjs';
import { request } from './service.mjs';
import { rejectSecrets } from './coordination.mjs';

// The host supplies scope. A grant for another binary (e.g. an unpacked ELF vs
// the deliverable .deb) can still run, but cannot certify this tracked artifact.
export function bindTester(g, view) {
  if (!view?.candidate || !view.artifact) return '';
  const pending = view.criteria.flatMap((c, i) => !view.checks[i] && !view.passed.includes(i) ? [i] : []);
  if (!pending.length) return '';
  const file = path.join(g.source,view.artifact);
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.size > MAX_APP || digest(fs.readFileSync(file)) !== g.version) return '';
  const data = { run:view.run, candidate:view.candidate, expectedRevision:view.revision, pending,
    version:g.version, state:{ HOME:process.env.HOME, XDG_STATE_HOME:process.env.XDG_STATE_HOME } };
  newPrivate(g.cwd, 'aw-witness.json', JSON.stringify(data));
  return `\nFor the assigned journey only, report observed outcomes at reset with observations:[{criterion,passed,evidence}]. No verdict for an unobserved criterion. Candidate criteria: ${JSON.stringify(pending.map(i=>[i,view.criteria[i]]))}`;
}

export function submitObservations(g, session, trace, observations) {
  if (!trace.before || !trace.action || !trace.after) throw Error('Observe, operate and observe the same version before reporting');
  const { run, candidate, expectedRevision, pending, version, state } = JSON.parse(readPrivate(g.cwd, 'aw-witness.json', 16384));
  if (version !== g.version || !Array.isArray(observations) || !observations.length || observations.length > pending.length) throw Error('Invalid observation scope');
  const used = new Set();
  for (const o of observations) {
    if (!pending.includes(o.criterion) || used.has(o.criterion) || typeof o.passed !== 'boolean' ||
        typeof o.evidence !== 'string' || !o.evidence.trim() || Buffer.byteLength(o.evidence) > 1500) throw Error('Invalid observation');
    rejectSecrets(o.evidence);
    used.add(o.criterion);
  }
  for (const {criterion, passed, evidence} of observations) {
    const detail = `Tester ${session} / ${g.lane} / ${version} events ${trace.before},${trace.action},${trace.after}: ${evidence}`;
    request(g.source,'flow',{op:'check',run,candidate,expectedRevision,criterion,passed,evidence:detail},state);
    if (!passed) break; // A failure invalidates this whole candidate.
  }
}
