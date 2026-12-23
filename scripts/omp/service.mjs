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
export function saveProject(dir, root, policy) {
  privateDirectory(dir);
  privateDirectory(path.join(dir,'projects'));
  const stats = fs.statSync(root);
  if (!stats.isDirectory() || root === '/' || fs.realpathSync(root) !== root || dir === root || dir.startsWith(root+path.sep) || root.startsWith(dir+path.sep))
    throw Error('Keep Waterfall and the project in separate canonical directories');
  const file = permitFile(dir,root);
  if (policy === null) { fs.rmSync(file,{force:true}); return; }
  rejectSecrets(policy);
  const body = JSON.stringify({root, dev:stats.dev, ino:stats.ino, policy});
  if (Buffer.byteLength(body) > 131072) throw Error('Project policy too large');
  const tmp = `${file}.${randomUUID()}`;
  fs.writeFileSync(tmp, body, {flag:'wx',mode:0o600});
  try { fs.renameSync(tmp,file); } finally { fs.rmSync(tmp,{force:true}); }
}
export function projectPolicy(root) {
  if (!root) return null;
  try {
    privateDirectory(home);
    privateDirectory(path.join(home,'projects'));
    const data = privateRead(permitFile(home,root));
    const stats = fs.statSync(root);
    return data.root === root && data.ino === stats.ino && data.dev === stats.dev ? data.policy : null;
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}
export const registered = root => Boolean(projectPolicy(root));
export const delegation = root => projectPolicy(root)?.builders ?? null;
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
