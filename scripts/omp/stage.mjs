#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { accessList, home, privateDirectory, privateRead, saveProject, trustParent } from './service.mjs';
import { alias, profile, roles } from './roles.mjs';

const usage = `node scripts/omp/stage.mjs AW_BINARY NEW_PACKAGE PROJECT [PROJECT...]
       node scripts/omp/stage.mjs --upgrade OLD_PACKAGE AW_BINARY NEW_PACKAGE
       node scripts/omp/stage.mjs --project PACKAGE PROJECT [PRIVATE_POLICY.json]
       node scripts/omp/stage.mjs --remove PACKAGE PROJECT
       node scripts/omp/stage.mjs --trust-parent PACKAGE PROJECTS_DIRECTORY`;
const [mode, destination, ...roots] = process.argv.slice(2);
if (!mode || !destination || !roots.length) throw Error(usage);
process.umask(0o077);

function approved(argv, root) {
  if (!Array.isArray(argv) || !argv.length || argv.some(a => typeof a !== 'string' || a.includes('\0')) || !path.isAbsolute(argv[0]))
    throw Error('Use fixed argv with an absolute executable');
  const exe = fs.realpathSync(argv[0]);
  if (exe.startsWith(root+path.sep) || !fs.statSync(exe).isFile()) throw Error('Use an operator-owned driver outside the project');
  fs.accessSync(exe, fs.constants.X_OK);
  return argv;
}
function entries(object) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw Error('Expected a map of action IDs');
  const items = Object.entries(object);
  if (items.some(([id])=> !/^[A-Za-z0-9_.-]{1,64}$/.test(id))) throw Error('Invalid action ID');
  return items;
}
function policyFor(root, filename) {
  if (!filename) return {};
  const file = fs.realpathSync(filename);
  if (file.startsWith(root+path.sep)) throw Error('Keep operator policy outside the project');
  const raw = privateRead(file);
  if (raw.root !== root || Object.keys(raw).some(k => !['root','builders','tester'].includes(k))) throw Error('Expected an exact project and its grants');
  const policy = {};
  if (raw.builders) {
    const {read,write,create,protect,tests={}} = raw.builders;
    for (const [,argv] of entries(tests)) {
      approved(argv,root);
      if (!/^\/(?:usr\/)?bin\/[\w.+-]+$/.test(argv[0])) throw Error('Use a system executable in the private test sandbox');
    }
    policy.builders = {read:accessList(read), write:accessList(write), create:accessList(create),protect:accessList(protect),tests};
  }
  if (raw.tester) {
    const {artifact,actions} = raw.tester;
    if (typeof artifact !== 'string' || artifact.split('/').some(s => !s || s.startsWith('.')) ||
        /[\\\p{C}]/u.test(artifact)) throw Error('Select one exact project-relative artifact');
    for (const [,action] of entries(actions)) {
      if (!['observe','act'].includes(action.kind)) throw Error('Tester actions must be observe or act');
      approved(action.argv,root);
    }
    policy.tester = {artifact, actions};
  }
  return policy;
}

if (mode === '--trust-parent') {
  if (roots.length !== 1) throw Error(usage);
  const parent = fs.realpathSync(roots[0]);
  trustParent(fs.realpathSync(destination),parent);
  console.log(`Enabled automatic Waterfall activation for owned projects directly under ${parent}`);
} else if (mode === '--project' || mode === '--remove') {
  if (roots.length > (mode === '--project' ? 2 : 1)) throw Error(usage);
  const dir = fs.realpathSync(destination), root = fs.realpathSync(roots[0]);
  saveProject(dir,root,mode === '--remove' ? null : policyFor(root,roots[1]));
  console.log(`${mode === '--remove' ? 'Removed' : 'Configured'} Waterfall project: ${root}`);
} else {
  const upgrade=mode==='--upgrade';
  if (upgrade ? roots.length!==2 : mode.startsWith('--')) throw Error(usage);
  const binary = fs.realpathSync(upgrade ? roots[0] : mode);
  const target=upgrade ? roots[1] : destination;
  const dest = path.join(fs.realpathSync(path.dirname(target)),path.basename(target));
  const projects = upgrade ? [] : roots.map(root => fs.realpathSync(root));
  const records=new Map();
  if (upgrade) {
    const old=fs.realpathSync(destination), dir=path.join(old,'projects');
    privateDirectory(old);
    privateDirectory(dir);
    for (const name of fs.readdirSync(dir)) {
      // An interrupted atomic replacement may leave an unpublished sibling.
      if (/^(parent-)?[0-9a-f]{64}\.json\.[0-9a-f-]{36}$/.test(name)) continue;
      if (!/^(parent-)?[0-9a-f]{64}\.json$/.test(name)) throw Error('Finish project policy updates before staging');
      const file=path.join(dir,name), record=privateRead(file);
      if (!path.isAbsolute(record.root)) throw Error('Invalid registration');
      if (!name.startsWith('parent-')) projects.push(record.root);
      records.set(name,file);
    }
  }
  const src = path.resolve(home,'../..');
  if ([src,...projects].some(dir => dest === dir || dest.startsWith(dir+path.sep))) throw Error('Stage outside the source and project');
  fs.mkdirSync(dest,{mode:0o700});
  try {
    for (const dir of ['agents','bin','projects','witnesses']) fs.mkdirSync(path.join(dest,dir));
    if (upgrade) {
      for (const [name,file] of records) fs.copyFileSync(file,path.join(dest,'projects',name),fs.constants.COPYFILE_EXCL);
    } else for (const project of projects) saveProject(dest, project, {});
    for (const name of ['package.json','index.js','service.mjs','memory.mjs','roles.mjs','evidence.mjs','planning.mjs',
      'coordination.mjs','workspace.mjs','tester.mjs','swarm.mjs']) fs.copyFileSync(path.join(home,name),path.join(dest,name));
    for (const file of ['capabilities.mjs','routing.mjs','fanout.mjs','grants.mjs']) fs.copyFileSync(path.join(home,'..',file),path.join(dest,file));
    fs.cpSync(path.join(home,'../workbench'),path.join(dest,'workbench'),{recursive:true});
    // Pure presentation functions, shared with Pi. No Pi host, loaders or dependencies.
    fs.copyFileSync(path.join(home,'../pi/widget.mjs'),path.join(dest,'widget.mjs'));
    fs.copyFileSync(path.join(src,'SKILL.md'),path.join(dest,'SKILL.md'));
    for (const name of ['PLANNING.md','FACTORY.md','USAGE.md']) fs.copyFileSync(path.join(home,'..',name),path.join(dest,name));
    const preset = JSON.parse(fs.readFileSync(path.join(home,'preset.json'),'utf8'));
    const {modelRoles} = preset.modelPresets[preset.modelPreset];
    for (const name of Object.keys(roles)) {
      if (!modelRoles[alias(name).slice(1)]) throw Error(`Missing native role for ${name}`);
      fs.writeFileSync(path.join(dest,'agents',name+'.md'),profile(name));
    }
    const task = {capEffortAtParent:false,isolation:{enabled:true,apply:false}};
    fs.writeFileSync(path.join(dest,'defaults.yml'),JSON.stringify({...preset,task},null,2)+'\n');
    const aw = path.join(dest,'bin/aw');
    fs.copyFileSync(binary, aw);
    fs.chmodSync(aw,0o700);
    const probe = fs.mkdtempSync(path.join(dest,'.probe-'));
    const check = (service,data) => JSON.parse(execFileSync(aw,[service],{input:JSON.stringify(data),cwd:probe,
      env:{HOME:probe,XDG_STATE_HOME:probe},encoding:'utf8',timeout:5000}));
    const draft=check('flow',{op:'plan',run:'probe',expectedRevision:0,goal:'Test',artifact:'demo',inputs:[],
      criteria:['Opens'],design:'CLI',brief:{journey:'Open demo'},builders:{write:['src/']}});
    if (!check('swarm',{op:'board',run:'probe',files:[]}).findings || draft.planning?.builders?.write[0]!=='src/' ||
        check('swarm',{op:'contract_stamp',files:['api']}).contractStamp !== null ||
        check('inspect',{include:['verification']}).verification !== null) throw Error('Use a current aw binary');
    fs.rmSync(probe,{recursive:true});
    console.log(dest);
  } catch (e) { fs.rmSync(dest,{recursive:true,force:true}); throw e; }
}
