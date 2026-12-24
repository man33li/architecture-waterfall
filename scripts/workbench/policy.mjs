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
const policyName=(root,host)=>host+'-'+digest(root)+'.json';

// Watch the containing directory: policy publication replaces the file atomically.
// Before first use, follow creation of missing state directories without creating them.
export function watchTrust(root,host,changed) {
  const dir=stateDirectory();
  if (!separate(root,dir)) return;
  const file=path.join(dir,policyName(root,host)+'.trust');
  const watches=new Set();
  let polling=false;
  function close() {
    for (const handle of watches) handle.close();
    watches.clear();
    if (polling) fs.unwatchFile(file,changed);
    polling=false;
  }
  function fallback() {
    close();
    // A filesystem without native notifications still needs idle revocation updates.
    fs.watchFile(file,{persistent:false,interval:1500},changed);
    polling=true;
  }
  function attach() {
    close();
    let parent=path.dirname(path.dirname(path.dirname(dir)));
    while (!fs.existsSync(parent) && parent!==path.dirname(parent)) parent=path.dirname(parent);
    try {
      for (const next of path.relative(parent,file).split(path.sep)) {
        const leaf=parent===dir, self=path.basename(parent);
        const handle=fs.watch(parent,{persistent:false},(event,name)=>{
          if (!watches.has(handle)) return;
          const moved=event==='rename' && (!name || name===self);
          if (!moved && name && name!==next) return;
          if (moved || (!leaf && event==='rename')) attach();
          changed();
        });
        watches.add(handle);
        handle.on('error',()=>{
          if (!watches.has(handle)) return;
          fallback();
          changed();
        });
        parent=path.join(parent,next);
        if (leaf || !fs.existsSync(parent)) break;
      }
    } catch { fallback(); }
  }
  attach();
  return close;
}

function location(root,host,create=false) {
  ensure(['omp','pi'].includes(host) && fs.realpathSync(root)===root);
  const dir=stateDirectory();
  ensure(separate(root,dir) && dir!=='/usr' && !dir.startsWith('/usr/'));
  if (create) fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const st=fs.lstatSync(dir);
  ensure(st.isDirectory() && fs.realpathSync(dir)===dir && st.uid===process.getuid() && !(st.mode&0o077));
  return path.join(dir,policyName(root,host));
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
  if (!record || record.root!==root || record.version!==1 || typeof record.identity!=='string' ||
      !/^(?:0|[1-9]\d{0,19}):(?:0|[1-9]\d{0,19})$/.test(record.identity) ||
      record.identity.split(':').some(part=>BigInt(part)>0xffffffffffffffffn) ||
      !['read','development','checks','edits','revoked'].includes(record.mode) ||
      typeof record.generation!=='string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(record.generation) ||
      (record.mode!=='revoked' && (typeof record.limited!=='boolean' || typeof record.manual!=='boolean')) ||
      (record.bounds!==undefined && (!record.limited || !['read','write'].every(key=>
        Array.isArray(record.bounds?.[key]) && record.bounds[key].every(p=>typeof p==='string' && p.length)))))
    return {mode:'revoked',generation:'invalid'};
  if (record.identity!==identity(root)) return {mode:'revoked',generation:'replaced'};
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
  const registry=process.env.PI_WORKFLOW_LANES ?? path.join(os.homedir(),'.local/state/pi-workflow-lanes');
  const restricted=host==='pi' && (Boolean(process.env.PI_WORKFLOW_BUILDER_POLICY) ||
    fs.existsSync(path.join(registry+'.projects',digest(root)+'.json')));
  const generation=digest(trust.generation+(manual?.generation ?? '')+(restricted?'restricted':''));
  if (versionOnly) return {generation};
  const source=manual?.roles[role] ?? discover(root,trust.bounds);
  const execute=['development','checks'].includes(trust.mode);
  return {read:source.read,inputs:source.inputs,generation,automatic:!manual,
    provision:trust.mode==='development' && !manual && !trust.limited && !trust.bounds && !restricted && checkers.has(role),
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
