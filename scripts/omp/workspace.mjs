import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { checkSource } from './grants.mjs';
import { eligible,screen } from './workbench/discovery.mjs';
import { accessList, clean, home, permitted, privateDirectory, privateRead, projectKey, projectPolicy, rejectSecrets, request } from './service.mjs';
import { workspaceBuilders,trustFor } from './workbench/policy.mjs';

export function delegation(root) {
  const policy=projectPolicy(root);
  if (!policy || policy.buildersRevoked) return null;
  return workspaceBuilders(root,'omp',policy.builders) ?? null;
}

const bytes = 1024 * 1024;
const random = n => randomBytes(n).toString('hex');
const swarm = (root, data) => request(root, 'swarm', data);

// Narrow a standing grant. Directory prefixes are operator policy, never lane paths.
export function authorize(root, scope) {
  if (trustFor(root,'omp')?.generation!==scope.workspace) throw Error('Workspace authorization changed');
  const policy = delegation(root);
  if (!policy) throw Error('No builder grant. Continue authorized work inline.');
  for (const kind of ['read', 'write', 'create']) {
    for (const file of accessList(scope[kind])) {
      checkSource(file,kind);
      if (policy.automatic && !eligible(file,kind!=='read')) throw Error('Not an eligible development file');
      if (kind!=='read' && permitted(policy.protect ?? [],file)) throw Error('Protected builder target');
      if (file.endsWith('/') || !permitted(policy[kind] ?? [], file)) throw Error(`No ${kind} grant for ${file}`);
    }
  }
  for (const id of scope.tests) {
    if (!Object.hasOwn(policy.tests ?? {}, id)) throw Error(`No approved check: ${id}`);
  }
  return policy;
}

function registry(root, create = false) {
  const state = path.isAbsolute(process.env.XDG_STATE_HOME ?? '') ? process.env.XDG_STATE_HOME : path.join(os.homedir(), '.local/state');
  const base = path.join(state, 'architecture-waterfall');
  const dir = path.join(base, `omp-${projectKey(root)}`);
  if (!create && !fs.existsSync(dir)) return;
  if (base === root || base.startsWith(root + '/')) throw Error('Keep worker state outside the checkout');
  if (create) fs.mkdirSync(base, {recursive:true, mode:0o700});
  privateDirectory(base);
  if (create) fs.mkdirSync(dir, {recursive:true, mode:0o700});
  privateDirectory(dir);
  return dir;
}

// Persist only outside the checkout and test mount. A claim is recoverable after
// a process exit even if the host was killed during the acquire subprocess.
export function lanes(root) {
  const base = registry(root), found = [];
  if (!base) return found;
  for (const name of fs.readdirSync(base)) {
    if (!/^omp\.\d+\.[a-f0-9]{32}$/.test(name)) continue;
    const dir = path.join(base, name);
    try {
      privateDirectory(dir);
      const lane = privateRead(path.join(dir, 'lease'));
      if (lane.root !== root || lane.worker !== name) throw Error('Mismatched worker registry');
      found.push({...lane, dir});
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return found;
}

export function send({root, run, worker, token}, op, fields = {}) {
  return swarm(root, {op, run, worker, token, ...fields});
}

function release(lane) {
  send(lane, 'cancel');
  // Unlink the live name atomically, before removing the busy/closed markers.
  const retired = lane.dir + '.retired';
  fs.renameSync(lane.dir, retired);
  fs.rmSync(retired, {recursive:true, force:true});
}

export function recover(root) {
  for (const lane of lanes(root)) {
    const pid = Number(lane.worker.split('.')[1]);
    if (pid === process.pid) continue;
    try { process.kill(pid, 0); }
    catch (e) { if (e.code === 'ESRCH') release(lane); }
  }
}

function acquire(root, run, read, write, binding = {}) {
  const worker = `omp.${process.pid}.${random(16)}`;
  const record = {root, run, worker, token:random(32), read, write, ...binding};
  const data = JSON.stringify(record);
  if (Buffer.byteLength(data) > 131072) throw Error('Assignment too large');
  const dir = path.join(registry(root, true), worker), lane = {...record, dir};
  fs.mkdirSync(dir, {mode:0o700});
  fs.writeFileSync(path.join(dir, 'pending'), data, {flag:'wx', mode:0o600});
  fs.renameSync(path.join(dir, 'pending'), path.join(dir, 'lease'));
  try {
    // Rust adds all affected contract claims in the same transaction, across plans.
    send(lane, 'acquire', {read, write});
    return lane;
  } catch (e) {
    if (e.code === 'ENOENT') fs.rmSync(dir, {recursive:true, force:true});
    else release(lane);
    throw e;
  }
}

export function holdInline(root, run, write) {
  if (fs.existsSync(path.join(home, 'bin/aw'))) {
    const lane = acquire(root, run, [], write);
    return () => release(lane);
  }
  // No helper means no new builder. Don't turn its absence into a project-wide
  // edit ban, but still respect known overlapping grants, including ancestors.
  for (const lane of lanes(root)) {
    if ([...lane.read, ...lane.write, ...(lane.linked ?? [])].some(a => write.some(b => a === b || a.startsWith(b + '/') || b.startsWith(a + '/'))))
      throw Error('Active worker holds this path or contract');
  }
}

function checkedText(file) {
  if (fs.realpathSync(file) !== file) throw Error('No linked worker file');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > bytes) throw Error('Expected regular text up to 1 MiB');
    const text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(fs.readFileSync(fd));
    if (text.includes('\0')) throw Error('Expected text, not binary');
    screen(text);
    rejectSecrets(text);
    return text;
  } finally { fs.closeSync(fd); }
}

export const copy = lane => path.join(lane.dir, 'copy');

function drift(lane) {
  const row = swarm(lane.root, {op:'status', run:lane.run}).workers.find(w => w.worker === lane.worker);
  if (!row) throw Error('Reservation is no longer active');
  return row.drift;
}

export function launch(root, run, scope, binding) {
  authorize(root, scope);
  const lane = acquire(root, run, scope.read, [...scope.write, ...scope.create], {scope, ...binding});
  try {
    fs.mkdirSync(copy(lane), {mode:0o700});
    let total = 0;
    const baseline = [];
    for (const f of [...lane.read, ...lane.write]) {
      const src = path.join(root, f), dest = path.join(copy(lane), f);
      fs.mkdirSync(path.dirname(dest), {recursive:true, mode:0o700});
      if (scope.create.includes(f)) {
        if (fs.lstatSync(src, {throwIfNoEntry:false})) throw Error(`Creation target already exists: ${f}`);
        continue;
      }
      const text = checkedText(src);
      total += Buffer.byteLength(text);
      if (total > 16 * 1024 * 1024) throw Error('Narrow worker inputs to 16 MiB');
      fs.writeFileSync(dest, text, {flag:'wx', mode:0o600});
      if (scope.write.includes(f)) baseline.push(projectKey(text));
    }
    fs.writeFileSync(path.join(lane.dir, 'baseline'), JSON.stringify(baseline), {flag:'wx', mode:0o600});
    if (drift(lane).length) throw Error('Inputs changed while preparing workspace');
    if (lane.read.length) send(lane, 'publish', {path:'*', text:'using this input'});
    return lane;
  } catch (e) { release(lane); throw e; }
}

// A task result is not retirement: OMP can revive the child. Every operation,
// including tests, and the final transfer take the same cross-thread lock.
export async function useLane(lane, action) {
  const lock = path.join(lane.dir, 'busy');
  try { fs.mkdirSync(lock, {mode:0o700}); }
  catch (e) {
    if (e.code === 'EEXIST') throw Error('Worker operation in progress; collect after it finishes');
    throw Error('Worker scope retired');
  }
  try {
    const value = action();
    return value instanceof Promise ? await value : value;
  } finally { fs.rmSync(lock, {recursive:true, force:true}); }
}

export function bind(lane, session) {
  const file = path.join(lane.dir, 'child');
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(session), {flag:'wx', mode:0o600});
  if (privateRead(file) !== session || fs.existsSync(path.join(lane.dir, 'closed'))) throw Error('Worker scope unavailable');
  return authorize(lane.root, lane.scope);
}

export function readFile(lane, file, highlight,notify=true) {
  if (!lane.read.includes(file) && !lane.write.includes(file)) throw Error('Outside assignment');
  const text = checkedText(path.join(copy(lane), file));
  if (highlight && (!lane.read.includes(file) || highlight > text.split('\n').length)) throw Error('Highlight an existing shared input line');
  if (notify && lane.read.includes(file)) send(lane, 'publish', {path:file, text:highlight ? `check line ${highlight} of this input` : 'read this input'});
  return text;
}

export function propose(lane, file, content) {
  if (!lane.write.includes(file)) throw Error('Not a proposal target');
  if (content.includes('\0') || Buffer.byteLength(content) > bytes) throw Error('Expected text up to 1 MiB');
  screen(content);
  rejectSecrets(content);
  const temp = path.join(lane.dir, 'new');
  fs.writeFileSync(temp, content, {mode:0o600, flag:'wx'});
  fs.renameSync(temp, path.join(copy(lane), file));
  return 'Private proposal updated; source unchanged.';
}

export function handoff(lane, discard) {
  const changes = [], changed = discard ? [] : drift(lane);
  if (!discard) {
    authorize(lane.root, lane.scope);
    const baseline = privateRead(path.join(lane.dir, 'baseline'));
    for (const [index, file] of lane.write.entries()) {
      const dest = path.join(copy(lane), file);
      if (!fs.existsSync(dest)) continue;
      const content = checkedText(dest);
      if (baseline[index] !== projectKey(content)) changes.push({path:file, content});
    }
  }
  // Fence before releasing. A revived agent cannot enter a removed directory,
  // nor can it use this scope if release failed and the ticket still exists.
  fs.writeFileSync(path.join(lane.dir, 'closed'), '', {mode:0o600});
  release(lane);
  return {name:lane.scope.name, changes, drift:changed, next:discard ? 'Discarded' : changed.length ?
    'Stale proposal. Reconcile with changed inputs before integrating.' : 'Review and integrate with native edits; verify the combined result.'};
}

// A test runs operator argv only. It may execute arbitrary proposed code, so
// mount no checkout, state, home or credentials; never fall back to a host shell.
export function runCheck(root, argv, signal) {
  if (!Array.isArray(argv) || !/^\/(?:usr\/)?bin\/[\w.+-]+$/.test(argv[0])) throw Error('Use an approved system executable');
  const args = ['--unshare-all','--die-with-parent','--new-session','--clearenv',
    '--ro-bind','/usr','/usr','--symlink','usr/bin','/bin','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64',
    '--proc','/proc','--dev','/dev','--tmpfs','/tmp','--ro-bind',root,'/work','--chdir','/work',
    '--setenv','HOME','/tmp','--setenv','PATH','/usr/bin:/bin','--', ...argv];
  return new Promise(resolve => execFile('/usr/bin/bwrap', args,
    {cwd:'/', env:{}, signal, timeout:15000, killSignal:'SIGKILL', maxBuffer:65536, encoding:'utf8'},
    (error, stdout, stderr) => {
      const output = clean(stderr || stdout || (error && 'Isolated check unavailable or interrupted'), 2048);
      try { rejectSecrets(output); resolve({passed:!error, output}); }
      catch { resolve({passed:false, output:'Sensitive check output withheld'}); }
    }));
}
