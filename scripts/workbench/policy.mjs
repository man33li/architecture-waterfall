import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { digest,sourceName } from './source.mjs';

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
function location(root,host,create=false) {
  ensure(['omp','pi'].includes(host) && fs.realpathSync(root)===root);
  const state=path.isAbsolute(process.env.XDG_STATE_HOME ?? '') ? process.env.XDG_STATE_HOME : path.join(os.homedir(),'.local/state');
  const dir=path.join(state,'architecture-waterfall','engineering');
  ensure(!dir.startsWith(root+'/') && dir!==root && root!=='/' && ![root,dir].some(p=>p==='/usr' || p.startsWith('/usr/')));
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
export function rightsFor(root,host,role) {
  let data;
  try { data=read(location(root,host)); } catch(e) { if (e.code==='ENOENT') return; throw e; }
  if (data.identity!==identity(root) || data.root!==root || !Object.hasOwn(data.roles,role)) return;
  return {...data.roles[role],generation:data.generation};
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const [mode,host,dir,file]=process.argv.slice(2);
  if (!['approve','revoke'].includes(mode) || !dir || (mode==='approve' && !file)) throw Error('usage: node policy.mjs approve HOST PROJECT PRIVATE_POLICY.json | revoke HOST PROJECT');
  const root=fs.realpathSync(dir), target=location(root,host,true);
  if (mode==='revoke') fs.rmSync(target,{force:true});
  else {
    const source=fs.realpathSync(file);
    ensure(!source.startsWith(root+'/') && !source.startsWith('/usr/'));
    const spec=read(file);
    object(spec,['root','roles']);
    ensure(spec.root===root);
    validate(spec.roles);
    const tmp=target+'.'+randomUUID();
    const body=JSON.stringify({...spec,identity:identity(root),generation:randomUUID()});
    ensure(Buffer.byteLength(body)<=65536);
    fs.writeFileSync(tmp,body,{flag:'wx',mode:0o600});
    try { fs.renameSync(tmp,target); } finally { fs.rmSync(tmp,{force:true}); }
  }
  console.log(`${host} engineering rights ${mode}d: ${root}`);
}
