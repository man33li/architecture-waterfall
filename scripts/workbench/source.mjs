import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { checkSource } from '../grants.mjs';

export const digest = value=>createHash('sha256').update(value).digest('hex');
export const covers = (paths,file)=>paths.some(p=>p.endsWith('/') ? file.startsWith(p) : file===p);
export const maxText=1024*1024;
const skip=new Set(['node_modules','target','build','dist','vendor','__pycache__']);
export function sourceName(file) {
  if (typeof file!=='string' || file.length>512 || file.split('/').some(part=>!/^\w[\w.-]{0,127}$/.test(part) || skip.has(part)))
    throw Error('Use a project-relative source path');
  checkSource(file,'read');
  return file;
}
function version(st) {
  return `${st.dev}:${st.ino}:${st.ctimeNs/1000000000n}:${st.ctimeNs%1000000000n}`;
}
export function snapshot(root,file) {
  const name=path.join(root,sourceName(file));
  if (fs.realpathSync(name)!==name) throw Error('No linked inputs');
  const fd=fs.openSync(name,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    const st=fs.fstatSync(fd,{bigint:true}), revision=version(st);
    if (!st.isFile() || st.nlink!==1n || st.size>maxText || fs.realpathSync('/proc/self/fd/'+fd)!==name)
      throw Error('Expected single-link source up to 1 MiB');
    const bytes=Buffer.allocUnsafe(Number(st.size));
    if (fs.readSync(fd,bytes)!==bytes.length || bytes.includes(0) ||
        version(fs.fstatSync(fd,{bigint:true}))!==revision || version(fs.lstatSync(name,{bigint:true}))!==revision)
      throw Error('Source is binary or changed');
    return {version:revision,text:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)};
  } finally { fs.closeSync(fd); }
}

export function sourceText(root,file) { return snapshot(root,file).text; }

// Resolve requested trees before the host reserves the exact files, not afterwards.
export function expand(root,inputs,write,allowed,mode='tree',include,limit=256,seed) {
  if (include && inputs.some(f=>!f.endsWith('/') && (!covers(allowed,f) || !include(f)))) throw Error('Not an eligible development file');
  const dirs=inputs.filter(f=>f.endsWith('/'));
  if (!dirs.length && mode==='tree') return inputs;
  const files=new Set(inputs.filter(f=>!f.endsWith('/'))), targets=new Set(write);
  const available=new Set();
  let visited=0;
  function walk(prefix) {
    if (include && !include(prefix)) throw Error('Not an eligible development tree');
    const dir=path.join(root,sourceName(prefix.slice(0,-1)));
    if (fs.realpathSync(dir)!==dir) throw Error('No linked source trees');
    const stream=fs.opendirSync(dir);
    try {
      let entry;
      while ((entry=stream.readSync())) {
        if (++visited>8192) throw Error('Narrow discovery to a smaller authorized subtree');
        const name=prefix+entry.name;
        if (include) {
          if (!include(entry.isDirectory() ? name+'/' : name)) continue;
        } else {
          try { sourceName(name); } catch { continue; }
        }
        if (entry.isDirectory()) walk(name+'/');
        else if (entry.isFile() && !targets.has(name)) {
          if (include) {
            const stat=fs.lstatSync(path.join(dir,entry.name));
            if (!stat.isFile() || stat.nlink!==1 || stat.size>maxText) continue;
          }
          available.add(name);
        }
      }
    } finally { stream.closeSync(); }
  }
  for (const prefix of dirs) {
    if (!covers(allowed,prefix)) throw Error('Discovery outside approved source scope');
    walk(prefix);
  }
  if (mode==='tree') for (const f of available) files.add(f);
  else if (mode==='imports') {
    if (seed) {
      for (const file of allowed) if (!file.endsWith('/') && include(file) && !targets.has(file)) available.add(file);
      for (const file of available) if (seed(file)) files.add(file);
    }
    const pending=[...new Set([...files,...write.filter(f=>fs.existsSync(path.join(root,sourceName(f))))])];
    const pattern=/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*|#\s*include\s*)['"]([^'"\n]+)['"]/g;
    let bytes=0;
    for (const f of pending) {
      if (!targets.has(f) && !covers(allowed,f)) throw Error('Entry outside source scope');
      const text=sourceText(root,f);
      bytes+=Buffer.byteLength(text);
      if (pending.length>256 || bytes>16*maxText) throw Error('Narrow the import closure');
      for (const [,spec] of text.matchAll(pattern)) {
        const base=path.posix.join(path.posix.dirname(f),spec);
        const ext=path.extname(base);
        const alternatives={'.js':['.ts','.tsx','.d.ts'],'.mjs':['.mts','.d.mts'],'.cjs':['.cts','.d.cts']}[ext];
        const runtime=/\.[cm]?jsx?$/.test(f);
        const choices=alternatives ? [base,...alternatives.map(s=>base.slice(0,-ext.length)+s)] :
          (runtime ? ['','.js','/index.js','.ts','.tsx','.jsx','/index.ts'] :
            ['','.ts','.js','.tsx','.jsx','/index.ts','/index.js']).map(s=>base+s);
        const file=choices.find(p=>available.has(p));
        if (file && !files.has(file)) { files.add(file);pending.push(file); }
      }
    }
  } else throw Error('Expected tree or imports');
  if (files.size+write.length>limit) throw Error('Use imports mode or a smaller subtree (256 files per lane)');
  return [...files].sort();
}

export function replaceOnce(text,oldText,newText) {
  if (typeof oldText!=='string' || !oldText || typeof newText!=='string' || oldText===newText) throw Error('Supply a distinct literal replacement');
  const pos=text.indexOf(oldText);
  if (pos<0 || text.indexOf(oldText,pos+1)>=0) throw Error('Expected one unique match; read the current range');
  return text.slice(0,pos)+newText+text.slice(pos+oldText.length);
}

export function excerpt(text,start=1,count=60,query) {
  if (!Number.isInteger(start) || start<1 || !Number.isInteger(count) || count<1 || count>200) throw Error('Use one-based lines and 1–200 results');
  const rows=[];
  let offset=0,line=1;
  while (offset<text.length && rows.length<count) {
    const newline=text.indexOf('\n',offset), end=newline<0 ? text.length : newline;
    if (line>=start) {
      const value=text.slice(offset,end);
      if (!query || value.includes(query)) rows.push({line,text:value.slice(0,512),truncated:value.length>512});
    }
    offset=end+1;line++;
  }
  return rows;
}
