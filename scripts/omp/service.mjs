import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const home = path.dirname(fileURLToPath(import.meta.url));
const binary = path.join(home, 'bin', 'aw');
const secret = /BEGIN [A-Z ]*PRIVATE KEY|(?:password|api[_ -]?key|access[_ -]?token|client[_ -]?secret)["']?\s*[:=]|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})/i;
export function rejectSecrets(value) {
  if (secret.test(JSON.stringify(value))) throw Error('Do not store credentials in Waterfall');
}
export function clean(input, limit = 240) {
  return String(input ?? '').slice(0, limit).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
}
export function result(data, isError = false) {
  const text = typeof data === 'string' ? data : JSON.stringify(data);
  return {content:[{type:'text', text}], details:{}, isError};
}

// A trusted, staged package owns all executable paths and operator grants. Never use PATH or checkout files.
export function invoke(root, args, input) {
  const proc = spawnSync(binary, ['--root',root,...args], {
    env:{HOME:process.env.HOME, XDG_STATE_HOME:process.env.XDG_STATE_HOME, LC_ALL:'C.UTF-8'},
    cwd:'/', input, encoding:'utf8', timeout:3500, maxBuffer:2 * 1024 * 1024,
  });
  if (proc.error) throw proc.error;
  if (proc.status !== 0) throw Error(clean(proc.stderr || proc.stdout || 'Waterfall helper unavailable',400));
  return proc.stdout;
}
export function request(root, service, data) {
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > 131072) throw Error('Waterfall request exceeds 128 KiB');
  return JSON.parse(invoke(root,[service],body));
}

export const projectKey = root => createHash('sha256').update(root).digest('hex');
const permitFile = (dir, root) => path.join(dir, 'projects', projectKey(root)+'.json');
export function privateDirectory(dir) {
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || (stat.mode & 0o077) || stat.uid !== process.getuid() || fs.realpathSync(dir) !== dir)
    throw Error('Use a private, canonical, owner-only Waterfall directory');
}
export function privateRead(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) || stat.uid !== process.getuid() || stat.nlink !== 1 || stat.size > 131072)
      throw Error('Expected a private regular Waterfall record');
    return JSON.parse(fs.readFileSync(fd, 'utf8'));
  } finally { fs.closeSync(fd); }
}
function registration(dir, root) {
  privateDirectory(dir);
  privateDirectory(path.join(dir,'projects'));
  const stats = fs.statSync(root);
  if (!stats.isDirectory() || root === '/' || fs.realpathSync(root) !== root || dir === root || dir.startsWith(root+path.sep) || root.startsWith(dir+path.sep))
    throw Error('Keep Waterfall and the project in separate canonical directories');
  return {root, dev:stats.dev, ino:stats.ino};
}

function saveRecord(file, record) {
  const body = JSON.stringify(record);
  if (Buffer.byteLength(body) > 131072) throw Error('Project policy too large');
  const tmp = `${file}.${randomUUID()}`;
  fs.writeFileSync(tmp, body, {flag:'wx',mode:0o600});
  try { fs.renameSync(tmp,file); } finally { fs.rmSync(tmp,{force:true}); }
}
function withRegistration(dir,root,change) {
  const identity=registration(dir,root), file=permitFile(dir,root);
  // The inherited descriptor keeps the short lock until close, even on process death.
  const fd=fs.openSync(path.dirname(file),fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try {
    const lock=spawnSync('/usr/bin/flock',['-n','3'],{stdio:['ignore','ignore','pipe',fd],timeout:1500});
    if (lock.status!==0) throw Error('Project policy busy or lock unavailable');
    const record=change(identity,file);
    rejectSecrets(record.policy);
    saveRecord(file,{...record,generation:randomUUID()});
  } finally { fs.closeSync(fd); }
}

export function unenrolled(root) {
  return !fs.lstatSync(permitFile(home,root),{throwIfNoEntry:false});
}

export function enrollProject(root) {
  withRegistration(home,root,identity=>{
    if (!unenrolled(root)) throw Error('Project registration changed');
    return {...identity,policy:{}};
  });
}

export function saveProject(dir, root, policy) {
  // A null policy is an explicit exclusion, even inside an approved parent.
  withRegistration(dir,root,identity=>({...identity,policy}));
}

export function builderSnapshot(root) {
  const record=privateRead(permitFile(home,root));
  if (!record.policy || !matches(record,root) || (record.automatic && !trustedChild(root)))
    throw Error('Registration changed');
  return record;
}

export function pauseBuilders(root,paused) {
  withRegistration(home,root,()=>{
    const record=builderSnapshot(root);
    record.policy.buildersPaused=paused;
    return record;
  });
}

export function updateBuilders(root,expected,builders) {
  withRegistration(home,root,()=>{
    const record=builderSnapshot(root);
    if (JSON.stringify(record)!==JSON.stringify(expected)) throw Error('Grant context changed');
    if (builders) {
      record.policy.builders=builders;
      delete record.policy.buildersRevoked;
    } else {
      delete record.policy.builders;
      record.policy.buildersRevoked=true;
    }
    return record;
  });
}

function ownedDirectory(root) {
  const stat = fs.lstatSync(root);
  return stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o022);
}

const parentFile = (dir, parent) => path.join(dir,'projects','parent-'+projectKey(parent)+'.json');
export function trustParent(dir, parent) {
  const record = registration(dir,parent);
  if (!ownedDirectory(parent)) throw Error('Use a user-owned parent without group or other write access');
  saveRecord(parentFile(dir,parent), record);
}

function matches(record, root) {
  const stats = fs.statSync(root);
  return record.root === root && record.ino === stats.ino && record.dev === stats.dev;
}

function trustedChild(root) {
  const parent = path.dirname(root);
  if (path.basename(root).startsWith('.') || !ownedDirectory(root)) return false;
  const record = privateRead(parentFile(home,parent));
  return matches(record,parent) && ownedDirectory(parent);
}

// Only a main session may pin a new project. Never replace a registration,
// exclusion or stale identity; a directory at the same path could be unrelated.
export function activateProject(root) {
  if (fs.existsSync(permitFile(home,root))) return registered(root);
  if (root === '/' || home === root || home.startsWith(root+path.sep) || root.startsWith(home+path.sep)) return false;
  try {
    if (!trustedChild(root)) return false;
    const record = registration(home,root);
    fs.writeFileSync(permitFile(home,root), JSON.stringify({...record,automatic:true,policy:{}}),
      {flag:'wx',mode:0o600});
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    if (e.code !== 'EEXIST') throw e;
  }
  return registered(root);
}

export function projectPolicy(root) {
  if (!root) return null;
  try {
    privateDirectory(home);
    privateDirectory(path.join(home,'projects'));
    const data = privateRead(permitFile(home,root));
    return matches(data,root) && (!data.automatic || trustedChild(root)) ? data.policy : null;
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}
export const registered = root => Boolean(projectPolicy(root));
export const permitted = (paths, file) => paths.some(p => p.endsWith('/') ? file.startsWith(p) : file === p);

export function accessList(values = []) {
  if (!Array.isArray(values) || values.length > 256) throw Error('Use at most 256 approved paths');
  return values.map(file => {
    if (typeof file !== 'string' || !file || file.length > 1024 || /[\\:*?\p{C}]/u.test(file) ||
        file.replace(/\/$/,'').split('/').some(s => !s || s.startsWith('.') || /^(?:node_modules|target|build|credentials)$/i.test(s)))
      throw Error('Use exact non-hidden project files or directory prefixes ending in /');
    return file;
  });
}
