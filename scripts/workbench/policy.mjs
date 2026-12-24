import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { digest,sourceName } from './source.mjs';
import { discover } from './discovery.mjs';

export const runtimes=['bin','lib','lib64','libexec','include','share/nodejs','share/node_modules'];
function assets(assets=[]) {
  ensure(Array.isArray(assets) && assets.length<=12);
  for (const dir of assets) {
    ensure(typeof dir==='string' && /^\/usr\/share\/[a-zA-Z0-9_][a-zA-Z0-9_.+-]*$/.test(dir));
    const st=fs.lstatSync(dir);
    ensure(st.isDirectory() && st.uid===0 && !(st.mode&0o022) && fs.realpathSync(dir)===dir);
  }
}

const roles=['main','architect','scout','researcher','critic','builder','complex-builder','reviewer','tester'];
const checkers=new Set(['main','builder','complex-builder','reviewer','tester']);
const isId=s=>/^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/.test(s);
function ensure(ok) { if (!ok) throw Error('Invalid engineering policy: use explicit roles, source paths and fixed system tools'); }
function object(o,keys) { ensure(o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).every(k=>keys.includes(k))); }
function executable(argv,extra=[]) {
  ensure(Array.isArray(argv) && argv.length>0 && argv.length<=64 && argv.every(v=>typeof v==='string' && !v.includes('\0') && v.length<=2048));
  ensure(/^\/usr\/bin\/[a-zA-Z0-9_+.-]+$/.test(argv[0]));
  const name=fs.realpathSync(argv[0]), stat=fs.statSync(name);
  ensure([...runtimes.map(p=>'/usr/'+p),...extra].some(dir=>name.startsWith(dir+'/')) && stat.isFile() && stat.uid===0 && !(stat.mode&0o022));
  fs.accessSync(name,fs.constants.X_OK);
}
function validate(policy) {
  object(policy,roles);
  for (const [role,rights] of Object.entries(policy)) {
    object(rights,['read','language','commands','documents','assets']);
    assets(rights.assets);
    ensure(Array.isArray(rights.read) && rights.read.length<=128);
    for (const f of rights.read) sourceName(f.replace(/\/$/,''));
    if (rights.language) {
      object(rights.language,['argv','protocol','languageId']);
      executable(rights.language.argv,rights.assets);
      ensure(['tsserver','lsp'].includes(rights.language.protocol));
      if (rights.language.protocol==='lsp') ensure(typeof rights.language.languageId==='string' && isId(rights.language.languageId));
    }
    for (const [id,rule] of Object.entries(rights.commands ?? {})) {
      ensure(checkers.has(role) && isId(id));
      object(rule,['argv','kind','seconds']);
      executable(rule.argv,rights.assets);
      ensure(['build','test','debug'].includes(rule.kind) && Number.isInteger(rule.seconds) && rule.seconds>=1 && rule.seconds<=900);
    }
    for (const [id,url] of Object.entries(rights.documents ?? {})) {
      const u=new URL(url);
      ensure(!['scout','tester'].includes(role) && isId(id) && u.protocol==='https:' && !u.username && !u.password && !u.search && !u.hash);
    }
  }
}
function stateDirectory() {
  const state=path.isAbsolute(process.env.XDG_STATE_HOME ?? '') ? process.env.XDG_STATE_HOME : path.join(os.homedir(),'.local/state');
  return path.join(state,'architecture-waterfall','engineering');
}
function separate(root,dir) {
  return !dir.startsWith(root+'/') && dir!==root && root!=='/' && root!=='/usr' && !root.startsWith('/usr/');
}
function location(root,host,create=false) {
  ensure(['omp','pi'].includes(host) && fs.realpathSync(root)===root);
  const dir=stateDirectory();
  ensure(separate(root,dir) && dir!=='/usr' && !dir.startsWith('/usr/'));
  if (create) fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const st=fs.lstatSync(dir);
  ensure(st.isDirectory() && fs.realpathSync(dir)===dir && st.uid===process.getuid() && !(st.mode&0o077));
  return path.join(dir,host+'-'+digest(root)+'.json');
}
function identity(root) {
  const st=fs.statSync(root,{bigint:true});
  ensure(st.isDirectory());
  return `${st.dev}:${st.ino}`;
}
function read(file) {
  const s=fs.lstatSync(file);
  ensure(s.uid===process.getuid() && !(s.mode&0o077) && s.isFile() && s.nlink===1 && s.size<=65536);
  return JSON.parse(fs.readFileSync(file,'utf8'));
}
function stored(root,host,suffix='') {
  let file;
  try { file=location(root,host)+suffix; return read(file); }
  catch(e) { if (e.code!=='ENOENT') throw e; }
}

export function trustFor(root,host) {
  if (!separate(root,stateDirectory())) return;
  const record=stored(root,host,'.trust');
  if (record===undefined) return;
  if (!record || record.root!==root || record.identity!==identity(root) || record.version!==1 ||
      !['read','development','checks','edits','revoked'].includes(record.mode) || typeof record.generation!=='string')
    return {mode:'revoked',generation:'replaced'};
  return record;
}

export function baseline(root,host) {
  return {identity:identity(root),trust:trustFor(root,host),manual:stored(root,host)?.generation};
}

function publish(root,host,apply,enroll) {
  const file=location(root,host,true);
  const fd=fs.openSync(path.dirname(file),fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try {
    const lock=spawnSync('/usr/bin/flock',['-n','3'],{stdio:['ignore','ignore','pipe',fd],timeout:1500});
    if (lock.status!==0) throw Error('Workspace policy busy');
    const {target,record}=apply(file);
    const body=JSON.stringify(record);
    ensure(Buffer.byteLength(body)<=65536);
    const tmp=target+'.'+randomUUID();
    fs.writeFileSync(tmp,body,{flag:'wx',mode:0o600});
    try {
      const backup=tmp+'.old';
      const existing=enroll && fs.existsSync(target);
      if (existing) fs.copyFileSync(target,backup,fs.constants.COPYFILE_EXCL);
      try { fs.renameSync(tmp,target); }
      catch (error) {
        if (existing) fs.unlinkSync(backup);
        throw error;
      }
      if (enroll) {
        try { enroll(root); }
        catch (error) {
          if (existing) fs.renameSync(backup,target);
          else fs.unlinkSync(target);
          throw error;
        }
        if (existing) fs.unlinkSync(backup);
      }
    } finally { fs.rmSync(tmp,{force:true}); }
    return record;
  } finally { fs.closeSync(fd); }
}

export function saveTrust(root,host,expected,mode,previous,enroll) {
  ensure(['read','development','checks','edits','revoked'].includes(mode));
  return publish(root,host,file=>{
    if (JSON.stringify(baseline(root,host))!==JSON.stringify(expected)) throw Error('Workspace changed during review');
    const record={root,identity:expected.identity,version:1,generation:randomUUID(),mode};
    if (mode!=='revoked') {
      record.limited=Boolean(previous.restricted);
      record.manual=Boolean(expected.manual);
      if (previous.builders) record.bounds={read:previous.builders.read,write:previous.builders.write};
    }
    return {target:file+'.trust',record};
  },enroll);
}

export function workspaceBuilders(root,host,prior) {
  const trust=trustFor(root,host);
  if (!trust) return prior;
  if (!['development','edits'].includes(trust.mode)) return;
  if (prior) return trust.mode==='edits' ? {...prior,tests:{},checks:{}} : prior;
  if (trust.limited) return;
  const {inputs:read,write}=discover(root);
  if (!write.length) return;
  return {read,write,create:write,protect:[],tests:{},checks:{},runtime:[],dependencies:{},fixed:{},
    generation:trust.generation,automatic:true,status:'approved',source:root,identity:trust.identity};
}

export function rightsFor(root,host,role,versionOnly=false) {
  if (!roles.includes(role)) return;
  const trust=trustFor(root,host);
  if (trust?.mode==='revoked') return;
  const manual=stored(root,host);
  if (manual && (manual.identity!==identity(root) || manual.root!==root || !Object.hasOwn(manual.roles,role))) return;
  if (!trust) return manual && {...manual.roles[role],generation:manual.generation};
  if (!manual && trust.manual) return;
  const generation=digest(trust.generation+(manual?.generation ?? ''));
  if (versionOnly) return {generation};
  const source=manual?.roles[role] ?? discover(root,trust.bounds);
  const execute=['development','checks'].includes(trust.mode);
  return {read:source.read,inputs:source.inputs,generation,automatic:!manual,
    language:execute ? source.language : undefined,assets:source.assets,
    documents:trust.mode==='development' ? source.documents : undefined,
    commands:execute && checkers.has(role) ? source.commands : undefined};
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const [mode,host,dir,file]=process.argv.slice(2);
  if (!['approve','revoke'].includes(mode) || !dir || (mode==='approve' && !file)) throw Error('usage: node policy.mjs approve HOST PROJECT PRIVATE_POLICY.json | revoke HOST PROJECT');
  const root=fs.realpathSync(dir);
  let roles={};
  if (mode==='approve') {
    const source=fs.realpathSync(file);
    ensure(!source.startsWith(root+'/') && !source.startsWith('/usr/'));
    const spec=read(file);
    object(spec,['root','roles']);
    ensure(spec.root===root);
    validate(spec.roles);
    roles=spec.roles;
  }
  publish(root,host,target=>({target,record:{root,roles,identity:identity(root),generation:randomUUID()}}));
  console.log(`${host} engineering rights ${mode}d: ${root}`);
}
