// Build a new, never-activated Pi runtime from the operator's known local base.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const [first, second, target] = process.argv.slice(2);
if (!target || process.argv.length !== 5) throw Error('usage: node stage.mjs (BASE_RELEASE AW_BINARY | --upgrade DESIGN_RELEASE) NEW_DIRECTORY');
const upgrade = first === '--upgrade';
const base = fs.realpathSync(upgrade ? second : first);
const aw = fs.realpathSync(upgrade ? path.join(base,'bin/aw') : second);
const dest = path.join(fs.realpathSync(path.dirname(target)),path.basename(target));
if (dest === base || dest.startsWith(base + path.sep)) throw Error('Stage outside the existing release');
fs.accessSync(aw,fs.constants.X_OK);
const portable = fs.readFileSync(path.join(here, '../../SKILL.md'), 'utf8').replaceAll('\r\n', '\n');
function section(heading) {
  const start = portable.indexOf(`\n${heading}\n`);
  if (start < 0) throw Error(`Missing portable skill section: ${heading}`);
  return portable.slice(start + 1).split(/\n#{2,3} /, 1)[0].trimEnd() + '\n';
}
const design = section('## Codebase and API design');
const roles = section('### Default roles and reasoning effort');
function applyPatch(name) {
  execFileSync('patch',['--batch','--forward','--fuzz=0','-p1','-i',path.join(here,name)],{cwd:dest});
}
function buildFactory() {
  for (const file of ['extension.mjs','native-host.mjs','child-policy.mjs','design.mjs','handoff.mjs','memory.mjs',
    'builder','tester','return4','SKILL.md','OPERATIONS.md','PROVENANCE.md']) {
    fs.cpSync(path.join(base,file),path.join(dest,file),{recursive:true,filter:p => !['target','__pycache__'].includes(path.basename(p))});
  }
  fs.mkdirSync(path.join(dest,'bin'));
  fs.copyFileSync(aw, path.join(dest,'bin/aw'));
  fs.mkdirSync(path.join(dest,'factory'));
  fs.writeFileSync(path.join(dest,'factory','design.md'), design);
  for (const name of ['monitor','coordination','service','widget','witness']) {
    fs.copyFileSync(path.join(here, name+'.mjs'),path.join(dest,'factory',name+'.mjs'));
  }
  fs.cpSync(path.dirname(here),path.join(dest,'aw-source'),{ recursive:true,filter:p => path.basename(p) !== 'target' });
  applyPatch('standing.patch');
  fs.appendFileSync(path.join(dest,'OPERATIONS.md'),'\nSee aw-source/FACTORY.md for project tracking, shared reservations and safe cutover.\n');
}

fs.mkdirSync(dest,{mode:0o700});
try {
  if (upgrade) {
    fs.cpSync(base, dest, {recursive:true,filter:p => path.basename(p) !== 'target'});
  } else {
    buildFactory();
  }
  const skill = path.join(dest,'SKILL.md');
  const current = fs.readFileSync(skill,'utf8');
  if (current.includes('## Product tracking in Pi') !== upgrade || current.includes('### Default roles and reasoning effort'))
    throw Error('Unexpected base policy; use a compatible release without a role table');
  const policy = fs.readFileSync(path.join(here,'policy.md'),'utf8');
  const start = policy.indexOf('### Native role routing');
  if (start < 0) throw Error('Missing Pi role routing');
  const routing = upgrade ? policy.slice(start) : policy;
  fs.appendFileSync(skill, '\n'+routing+'\n\n'+roles);
  applyPatch('specialists.patch');
  fs.cpSync(path.join(here,'profiles'),path.join(dest,'profiles'),{recursive:true,force:false,errorOnExist:true});
  console.log(dest);
} catch (e) {
  fs.rmSync(dest,{recursive:true,force:true});
  throw e;
}
