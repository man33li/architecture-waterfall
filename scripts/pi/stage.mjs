// Build a new, never-activated Pi runtime from the operator's known local base.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { checkRoles } from './planning-upgrade.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.dirname(here);
const args = process.argv.slice(2);
const codemode = args[0] === '--codemode';
const migrate = codemode || args[0] === '--planning';
const upgrade = args[0] === '--upgrade';
if (migrate || upgrade) args.shift();
if (args.length !== (upgrade ? 2 : 3) || args.some(arg => !arg) || args[0].startsWith('--'))
  throw Error('usage: node stage.mjs (BASE_RELEASE AW_BINARY | --upgrade DESIGN_OR_PLANNING_RELEASE | --planning ROLES_RELEASE AW_BINARY | --codemode EFFICIENCY_RELEASE AW_BINARY) NEW_DIRECTORY');
const base = fs.realpathSync(args[0]);
const refresh = upgrade && fs.existsSync(path.join(base, 'factory/dialogue.mjs'));
const addRoles = !migrate && !refresh;
const aw = fs.realpathSync(upgrade ? path.join(base, 'bin/aw') : args[1]);
const target = args.at(-1);
const dest = path.join(fs.realpathSync(path.dirname(target)), path.basename(target));
if ([base, source].some(dir => dest === dir || dest.startsWith(dir + path.sep)))
  throw Error('Stage outside the existing release and helper source');
fs.accessSync(aw, fs.constants.X_OK);

const intro = '# Architecture Waterfall';
const design = '## Codebase and API design';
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
function section(title, text = portable) {
  return text.slice(heading(text, title)).split(/\n#{2,3} /, 1)[0].trimEnd() + '\n';
}
function planBody(text, dir) {
  return section(plan, text).replaceAll(/scripts\/(PLANNING|FACTORY)\.md/g, (_, name) => path.join(dir, 'aw-source', `${name}.md`));
}
function replaceBlock(text, title, next, replacement, expected) {
  const from = heading(text, title), to = heading(text, next);
  const old = text.slice(from, to);
  if (from >= to || /\n#{2,3} /.test(old)) throw Error(`Unexpected base policy after ${title}`);
  if (expected && old.trimEnd() !== expected.trimEnd()) throw Error(`Reconcile local changes to ${title} before upgrading`);
  return text.slice(0, from) + replacement.trimEnd() + '\n\n' + text.slice(to);
}
function stagePolicy(routed) {
  const file = path.join(dest, 'SKILL.md');
  let current = fs.readFileSync(file, 'utf8');
  if (current.includes(tracking) !== (upgrade || migrate) || current.includes(roles) === addRoles ||
      current.includes(routing) === addRoles || !policy.startsWith(tracking + '\n'))
    throw Error('Unexpected base policy for this stage mode');
  const shared = path.join(dest, 'factory/design.md');
  const prior = (refresh || codemode) && fs.readFileSync(path.join(base, 'aw-source/portable-skill.md'), 'utf8');
  if (prior && fs.readFileSync(shared, 'utf8').trimEnd() !== section(design, prior).trimEnd())
    throw Error('Reconcile local changes to shared design guidance before upgrading');
  current = replaceBlock(current, intro, '### Recall only what helps', section(intro), prior && section(intro, prior));
  const split = heading(policy, routing);
  if (upgrade && !refresh) {
    // Design → roles retains the old monitor and binary. Never inject planning tools here.
    current += '\n' + policy.slice(split) + '\n\n' + section(roles);
  } else {
    const end = current.includes(preview) ? preview : '## Build → one integrated candidate';
    current = replaceBlock(current, plan, end, planBody(portable, dest), prior && planBody(prior, base));
    if (migrate) {
      const previous = codemode && fs.readFileSync(path.join(base, 'aw-source/pi/policy.md'), 'utf8');
      // Early overlays kept the native roles even when the portable table changed.
      const expected=routed==='legacy' ? '327c791b9af539eee6e787178e7f4b94490ff1949db94c167258da5cd5a81da2' :
        routed==='routed' ? '4e5e5b092cbcdbc6b6893d39673511400d7ffd59256b9b2ccf61613080d6db1f' :
        '2197a22096666ea7b48579bd0797de8c8afd8105dbfdf8a05080a0f299665c17';
      if (createHash('sha256').update(current.slice(heading(current,routing))).digest('hex')!==expected)
        throw Error('Reconcile local changes to native routing or role guidance before upgrading');
      current = replaceBlock(current, tracking, routing, policy.slice(0, split),
        previous && previous.slice(0, heading(previous, routing)));
    } else if (addRoles) {
      current += '\n' + policy + '\n\n' + section(roles);
    }
  }
  fs.writeFileSync(shared, section(design));
  fs.writeFileSync(file, current);
}

function copy(from, to) {
  fs.cpSync(from, to, { recursive:true, force:false, errorOnExist:true, filter:file => {
    if (file !== from && ['.git', 'node_modules', 'target', '__pycache__'].includes(path.basename(file))) {
      if (migrate && from===base && path.relative(base,file).startsWith('factory/workbench/'))
        throw Error('Reconcile local workbench changes before upgrading');
      return false;
    }
    if (migrate && ['aw-source', 'bin/aw', 'verification'].includes(path.relative(base, file))) return false;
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
  const snapshot = request('inspect', {include:['verification']});
  if (snapshot.verification !== null) throw Error('Rebuild aw with read-only inspection support');
  const stamp = request('swarm', {op:'contract_stamp', files:['demo:input']});
  const view = request('flow', {run:'stage', op:'discuss', topic:'Stage the demo', expectedRevision:0,
    questions:[{id:'scope', question:'Which audience?', why:'Affects UI'}]});
  const draft=request('flow',{op:'plan',run:'probe',expectedRevision:0,goal:'Test',artifact:'demo',inputs:[],
    criteria:['Opens'],design:'CLI',brief:{journey:'Open demo'},builders:{write:['src/']}});
  if (!request('swarm',{op:'board',run:'probe',files:[]}).findings || draft.planning?.builders?.write[0]!=='src/' || stamp.contractStamp !== null || view.phase !== 'Plan' || view.planning?.state !== 'exploring' || view.planning.frontier[0] !== 'scope')
    throw Error('Rebuild aw with planning and contract stamp support');
  fs.rmSync(cwd, {recursive:true});
}

process.umask(0o077);
fs.mkdirSync(dest, {mode:0o700});
try {
  if (upgrade || migrate) copy(base, dest);
  else buildStanding();
  const routed = migrate && checkRoles(dest, codemode);
  if (!upgrade) {
    installHelper();
    const staged = path.join(dest, 'aw-source');
    copy(source, staged);
    fs.accessSync(path.join(staged, 'PLANNING.md'), fs.constants.R_OK);
    for (const name of ['capabilities.mjs','routing.mjs','fanout.mjs','grants.mjs'])
      fs.copyFileSync(path.join(staged,name), path.join(dest,'factory',name));
    if (['engineering','trust','projects'].includes(routed)) fs.rmSync(path.join(dest,'factory/workbench'),{recursive:true});
    copy(path.join(staged,'workbench'),path.join(dest,'factory','workbench'));
    for (const name of ['monitor','widget','dialogue','roles','swarm']) {
      const file = path.join(dest, 'factory', name + '.mjs');
      fs.copyFileSync(path.join(here, name + '.mjs'), file);
      fs.chmodSync(file, 0o600);
    }
    if (migrate) applyPatch('monitor-upgrade.patch');
  }
  stagePolicy(routed);
  if (refresh) {
    for (const item of ['PLANNING.md', 'FACTORY.md', 'pi/stage.mjs'])
      fs.copyFileSync(path.join(source,item), path.join(dest,'aw-source',item));
  }
  if (!upgrade || refresh) fs.writeFileSync(path.join(dest,'aw-source/portable-skill.md'), portable);
  if (addRoles) {
    applyPatch('specialists.patch');
    copy(path.join(here, 'profiles'), path.join(dest, 'profiles'));
  }
  if (!upgrade) {
    if (routed!=='trust' && routed!=='projects') {
      if (!['native','approval','engineering'].includes(routed)) {
        applyPatch(routed === 'routed' ? 'native-routing.patch' : 'routing.patch');
        applyPatch('preflight.patch');
      }
      if (!['approval','engineering'].includes(routed)) applyPatch('approval.patch');
      if (routed!=='engineering') applyPatch('workbench.patch');
      applyPatch('trust.patch');
    }
    applyPatch('commands.patch');
    const entry=path.join(dest,'extension.mjs');
    if (routed==='projects') fs.copyFileSync(path.join(here,'entry.mjs'),entry);
    else {
      const workflow=path.join(dest,'workflow.mjs');
      if (fs.existsSync(workflow)) throw Error('Unexpected workflow.mjs in base release');
      fs.renameSync(entry,workflow);
      copy(path.join(here,'entry.mjs'),entry);
    }
    const file = path.join(dest,'SKILL.md');
    const current = fs.readFileSync(file,'utf8');
    const start = heading(current,routing);
    const roleTable = current.slice(heading(current,roles));
    if (/\n#{1,3} /.test(roleTable)) throw Error('Reconcile additional local policy sections before upgrading');
    fs.writeFileSync(file,current.slice(0,start)+policy.slice(heading(policy,routing))+'\n'+section(roles));
  }
  console.log(dest);
} catch (e) {
  fs.rmSync(dest, {recursive:true, force:true});
  throw e;
}
