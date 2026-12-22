// Build a new, never-activated Pi runtime from the operator's known local base.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { checkRoles } from './planning-upgrade.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.dirname(here);
const args = process.argv.slice(2);
const planning = args[0] === '--planning';
const upgrade = args[0] === '--upgrade';
if (planning || upgrade) args.shift();
if (args.length !== (upgrade ? 2 : 3) || args.some(arg => !arg) || args[0].startsWith('--'))
  throw Error('usage: node stage.mjs (BASE_RELEASE AW_BINARY | --upgrade DESIGN_RELEASE | --planning ROLES_RELEASE AW_BINARY) NEW_DIRECTORY');
const base = fs.realpathSync(args[0]);
const aw = fs.realpathSync(upgrade ? path.join(base, 'bin/aw') : args[1]);
const target = args.at(-1);
const dest = path.join(fs.realpathSync(path.dirname(target)), path.basename(target));
if ([base, source].some(dir => dest === dir || dest.startsWith(dir + path.sep)))
  throw Error('Stage outside the existing release and helper source');
fs.accessSync(aw, fs.constants.X_OK);

const plan = '## Plan → an actionable route';
const preview = '### Prototype and preview: decide, then advance';
const tracking = '## Product tracking in Pi';
const routing = '### Native role routing';
const roles = '### Default roles and reasoning effort';
const portable = fs.readFileSync(path.join(source, path.basename(source) === 'aw-source' ? 'portable-skill.md' : '../SKILL.md'), 'utf8').replaceAll('\r\n', '\n');
const policy = fs.readFileSync(path.join(here, 'policy.md'), 'utf8');

function heading(text, title) {
  const line = `\n${title}\n`;
  const index = text.indexOf(line);
  if (index < 0 || index !== text.lastIndexOf(line)) throw Error(`Expected exactly one section: ${title}`);
  return index + 1;
}
function section(title) {
  return portable.slice(heading(portable, title)).split(/\n#{2,3} /, 1)[0].trimEnd() + '\n';
}
function replaceBlock(text, title, next, replacement) {
  const from = heading(text, title), to = heading(text, next);
  if (from >= to || /\n#{2,3} /.test(text.slice(from, to))) throw Error(`Unexpected base policy after ${title}`);
  return text.slice(0, from) + replacement.trimEnd() + '\n\n' + text.slice(to);
}
function stagePolicy() {
  const file = path.join(dest, 'SKILL.md');
  let current = fs.readFileSync(file, 'utf8');
  if (current.includes(tracking) !== (upgrade || planning) || current.includes(roles) !== planning ||
      current.includes(routing) !== planning || !policy.startsWith(tracking + '\n'))
    throw Error('Unexpected base policy for this stage mode');
  const split = heading(policy, routing);
  if (upgrade) {
    // Design → roles retains the old monitor and binary. Never inject planning tools here.
    current += '\n' + policy.slice(split) + '\n\n' + section(roles);
  } else {
    const end = current.includes(preview) ? preview : '## Build → one integrated candidate';
    const body = section(plan).replaceAll(/scripts\/(PLANNING|FACTORY)\.md/g, (_, name) => path.join(dest, 'aw-source', `${name}.md`));
    current = replaceBlock(current, plan, end, body);
    if (planning) {
      if (heading(current, roles) < heading(current, routing)) throw Error('Unexpected role table position');
      current = replaceBlock(current, tracking, routing, policy.slice(0, split));
    } else {
      current += '\n' + policy + '\n\n' + section(roles);
    }
  }
  fs.writeFileSync(file, current);
}

function copy(from, to) {
  fs.cpSync(from, to, { recursive:true, force:false, errorOnExist:true, filter:file => {
    if (file !== from && ['target', '__pycache__'].includes(path.basename(file))) return false;
    if (planning && ['aw-source', 'bin/aw', 'verification'].includes(path.relative(base, file))) return false;
    if (fs.lstatSync(file).isSymbolicLink()) throw Error(`Cannot stage a symlink: ${file}`);
    return true;
  } });
}
function applyPatch(name) {
  execFileSync('patch', ['--batch','--forward','--fuzz=0','--no-backup-if-mismatch','-p1','-i',path.join(here, name)], {cwd:dest});
}
function buildStanding() {
  for (const file of ['extension.mjs','native-host.mjs','child-policy.mjs','design.mjs','handoff.mjs','memory.mjs',
    'builder','tester','return4','SKILL.md','OPERATIONS.md','PROVENANCE.md']) {
    copy(path.join(base, file), path.join(dest, file));
  }
  fs.mkdirSync(path.join(dest, 'bin'));
  fs.mkdirSync(path.join(dest, 'factory'));
  fs.writeFileSync(path.join(dest, 'factory/design.md'), section('## Codebase and API design'));
  for (const name of ['coordination','service','witness']) {
    copy(path.join(here, name + '.mjs'), path.join(dest, 'factory', name + '.mjs'));
  }
  applyPatch('standing.patch');
  fs.appendFileSync(path.join(dest, 'OPERATIONS.md'), '\nSee aw-source/FACTORY.md for project tracking, shared reservations and safe cutover.\n');
}

// Exercise the staged helper against disposable state, never the operator's store.
function installHelper() {
  const binary = path.join(dest, 'bin/aw');
  fs.copyFileSync(aw, binary, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(binary, 0o700);
  const cwd = fs.mkdtempSync(path.join(dest, '.probe-'));
  const request = (command, input) => JSON.parse(execFileSync(binary, [command], {
    cwd, input:JSON.stringify(input), encoding:'utf8', timeout:5000, env:{HOME:cwd, XDG_STATE_HOME:cwd},
  }));
  const stamp = request('swarm', {op:'contract_stamp', files:['demo:input']});
  const view = request('flow', {run:'stage', op:'discuss', topic:'Stage the demo', expectedRevision:0,
    questions:[{id:'scope', question:'Which audience?', why:'Affects UI'}]});
  if (stamp.contractStamp !== null || view.phase !== 'Plan' || view.planning?.state !== 'exploring' || view.planning.frontier[0] !== 'scope')
    throw Error('Rebuild aw with planning and contract stamp support');
  fs.rmSync(cwd, {recursive:true});
}

process.umask(0o077);
fs.mkdirSync(dest, {mode:0o700});
try {
  if (upgrade || planning) copy(base, dest);
  else buildStanding();
  if (planning) checkRoles(dest);
  if (!upgrade) {
    installHelper();
    const staged = path.join(dest, 'aw-source');
    copy(source, staged);
    fs.accessSync(path.join(staged, 'PLANNING.md'), fs.constants.R_OK);
    fs.writeFileSync(path.join(staged, 'portable-skill.md'), portable);
    for (const name of ['monitor','widget','dialogue']) {
      const file = path.join(dest, 'factory', name + '.mjs');
      fs.copyFileSync(path.join(here, name + '.mjs'), file);
      fs.chmodSync(file, 0o600);
    }
    if (planning) applyPatch('monitor-upgrade.patch');
  }
  stagePolicy();
  if (!planning) {
    applyPatch('specialists.patch');
    copy(path.join(here, 'profiles'), path.join(dest, 'profiles'));
  }
  console.log(dest);
} catch (e) {
  fs.rmSync(dest, {recursive:true, force:true});
  throw e;
}
