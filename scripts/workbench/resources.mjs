import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {digest,sourceText,expand} from './source.mjs';
import {automaticInput,discover,screen} from './discovery.mjs';

export const wrapperProperties='gradle/wrapper/gradle-wrapper.properties';
export const wrapperJar='gradle/wrapper/gradle-wrapper.jar';
const declarations={
  npm:/(?:^|\/)(?:package\.json|package-lock\.json)$/,
  gradle:/(?:^|\/)(?:gradlew|[^/]+\.(?:gradle(?:\.kts)?|groovy)|gradle-wrapper\.properties|gradle\.lockfile|[^/]+\.versions\.toml)$/,
  python:/^requirements\.txt$/,
  cargo:/(?:^|\/)(?:Cargo\.toml|Cargo\.lock)$/,
  go:/^(?:go\.mod|go\.sum)$/,
  pub:/^(?:pubspec\.yaml|pubspec\.lock)$/,
};
export const stacks=Object.keys(declarations);
export function androidProperties(root) {
  if (!fs.existsSync(path.join(root,'gradle.properties'))) return '';
  return sourceText(root,'gradle.properties').split(/\r?\n/).filter(line=>
    /^(?:android\.(?:useAndroidX|enableJetifier|nonTransitiveRClass)=(?:true|false)|kotlin\.compiler\.execution\.strategy=in-process)$/.test(line)).join('\n');
}
export function declarationsFor(root,stack,rights,full=false) {
  const paths=rights.inputs;
  let names;
  const frozen=new Map();
  function read(file) {
    if (!frozen.has(file)) frozen.set(file,sourceText(root,file));
    return frozen.get(file);
  }
  if (stack==='gradle' || stack==='cargo' || full) names=expand(root,paths,[],paths,'tree',automaticInput,8192);
  else {
    names=paths.filter(f=>!f.endsWith('/') && declarations[stack].test(f));
    if (stack==='npm' && names.includes('package-lock.json')) {
      const lock=JSON.parse(read('package-lock.json'));
      const workspaces=JSON.parse(read('package.json')).workspaces;
      const patterns=Array.isArray(workspaces) ? workspaces : workspaces?.packages ?? [];
      if (patterns.length) {
        const globs=patterns.map(p=>p.replace(/^\.\//,'').replace(/\/$/,''));
        const roots=paths.filter(f=>f.endsWith('/') && globs.some(p=>/[*?[{]/.test(p.split('/')[0]) || (p+'/').startsWith(f)));
        const members=expand(root,roots,[],paths,'tree',f=>automaticInput(f) &&
          (f.endsWith('/') || f.endsWith('/package.json')),8192);
        for (const file of members) {
          const dir=path.posix.dirname(file);
          if (globs.some(p=>!p.startsWith('!') && path.matchesGlob(dir,p)) &&
              !globs.some(p=>p.startsWith('!') && path.matchesGlob(dir,p.slice(1))) &&
              !Object.hasOwn(lock.packages ?? {},dir))
            throw Error('Prepared npm resources changed; update the workspace lockfile');
        }
      }
      for (const dir of Object.keys(lock.packages ?? {})) {
        if (!dir || dir.split('/').includes('node_modules')) continue;
        const file=dir+'/package.json';
        if (!automaticInput(file) || !paths.some(p=>p.endsWith('/') && file.startsWith(p)))
          throw Error('Workspace package outside authorized development roots');
        names.push(file);
      }
    }
  }
  const text=new Map(), files={};
  let bytes=0;
  for (const file of names.sort()) {
    const declared=declarations[stack].test(file);
    if (!declared && !full) continue;
    const value=read(file);
    if ((bytes+=Buffer.byteLength(value))>16*1024**2) throw Error('Narrow preparation inputs to 16 MiB');
    screen(value);
    text.set(file,value);
    if (declared) files[file]=digest(value);
  }
  if (!Object.keys(files).length) throw Error('Missing dependency declarations');
  return {files,text};
}

export function slot(root,host,stack,create=false) {
  if (!stacks.includes(stack) || !['pi','omp'].includes(host)) throw Error('Unknown preparation target');
  const state=path.isAbsolute(process.env.XDG_STATE_HOME ?? '') ? process.env.XDG_STATE_HOME : path.join(os.homedir(),'.local/state');
  const dir=path.join(state,'architecture-waterfall','resources',host+'-'+digest(root),stack);
  if (dir===root || dir.startsWith(root+'/') || root.startsWith(dir+'/')) throw Error('Keep prepared resources outside the checkout');
  if (create) fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const stat=fs.lstatSync(dir,{throwIfNoEntry:false});
  if (!stat) return;
  if (!stat.isDirectory() || fs.realpathSync(dir)!==dir || stat.uid!==process.getuid() || stat.mode&0o077)
    throw Error('Unsafe preparation directory');
  return dir;
}

// The private store is host-owned. Detect replacement, additions, links and in-place
// changes before mounting and before returning a result, without rehashing SDK bytes.
export function stamp(dir,sealing=false) {
  const hash=createHash('sha256');
  let count=0,bytes=0;
  function walk(name) {
    const file=path.join(dir,name);
    let s=fs.lstatSync(file,{bigint:true});
    if (++count>100000 || name.length>1024 || s.uid!==BigInt(process.getuid()) ||
        !(s.isDirectory() || (s.isFile() && s.nlink===1n))) throw Error('Unsafe prepared resource');
    if (s.mode&0o022n) {
      if (!sealing) throw Error('Unsafe prepared resource');
      fs.chmodSync(file,Number(s.mode&0o755n));
      s=fs.lstatSync(file,{bigint:true});
    }
    hash.update(`${name}\0${s.dev}:${s.ino}:${s.size}:${s.ctimeNs}\0`);
    if (s.isDirectory()) for (const child of fs.readdirSync(file).sort()) walk(path.join(name,child));
    else if ((bytes+=Number(s.size))>8*1024**3) throw Error('Prepared resources exceed 8 GiB');
  }
  walk('');
  if (sealing && !fs.existsSync(path.join(dir,'jdk')) && !fs.existsSync(path.join(dir,'packages')) && bytes>1024**3)
    throw Error('Limit the dedicated dependency cache to 1 GiB for offline scratch');
  return hash.digest('hex');
}

function record(root,host,stack) {
  const dir=slot(root,host,stack);
  if (!dir) return;
  const file=path.join(dir,'current.json'), s=fs.lstatSync(file,{throwIfNoEntry:false});
  if (!s) return;
  if (!s.isFile() || s.nlink!==1 || s.size>65536 || s.uid!==process.getuid() || s.mode&0o077) throw Error('Unsafe preparation record');
  const item=JSON.parse(fs.readFileSync(file,'utf8'));
  if (item.version!==1 || item.stack!==stack || !/^bundle-[a-zA-Z0-9]{6}$/.test(item.id) || !item.files)
    throw Error('Invalid preparation record');
  return {...item,dir:path.join(dir,item.id)};
}

export function preparation(root,host,rights,commands,role) {
  if (!rights?.provision || role!=='main') return;
  const targets=[...new Set(Object.values(commands).map(c=>c.stack).filter(Boolean))];
  if (!targets.length) return;
  return {program:fileURLToPath(new URL('./prepare.mjs',import.meta.url)),host,targets:targets.map(stack=>{
    try {
      const item=record(root,host,stack);
      if (!item) return {stack,state:'missing'};
      verify(root,stack,rights,item);
      return {stack,state:'prepared'};
    } catch { return {stack,state:'stale'}; }
  })};
}

function verify(root,stack,rights,item) {
  const stale=()=>Error(`Prepared ${stack} resources changed; main must prepare again`);
  if (item.generation!==rights.generation || stamp(item.dir)!==item.stamp ||
      JSON.stringify(declarationsFor(root,stack,discover(root)).files)!==JSON.stringify(item.files)) throw stale();
  if (stack==='gradle') {
    if (androidProperties(root)!==fs.readFileSync(path.join(item.dir,'project.properties'),'utf8')) throw stale();
    const jar=path.join(root,wrapperJar), stat=fs.lstatSync(jar);
    if (!stat.isFile() || stat.nlink!==1 || fs.realpathSync(jar)!==jar || stat.size>1024**2 || digest(fs.readFileSync(jar))!==item.jar) throw stale();
  }
}

// flock on a duplicated descriptor keeps the lock until this process closes it.
// Live readers pin their bundle; the last reader can reclaim it after replacement.
function lock(dir,mode) {
  const fd=fs.openSync(dir,fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
  const result=spawnSync('/usr/bin/flock',[mode,'3'],{stdio:['ignore','ignore','ignore',fd],timeout:3000});
  if (result.status===0) return fd;
  fs.closeSync(fd);
  if (mode==='-xn' && result.status===1) return;
  throw Error('Could not lock prepared resources');
}
function retire(dir) {
  try {
    const fd=lock(dir,'-xn');
    if (fd===undefined) return;
    try { fs.rmSync(dir,{recursive:true,force:true}); } finally { fs.closeSync(fd); }
  } catch (e) {
    if (e.code!=='ENOENT') process.emitWarning('Could not reclaim superseded resource bundle');
  }
}

export function publish(root,host,rights,item,dir,pending,current) {
  const parent=path.dirname(dir), fd=lock(parent,'-x');
  try {
    const previous=record(root,host,item.stack);
    verify(root,item.stack,rights,{...item,dir});
    current();
    fs.renameSync(pending,path.join(parent,'current.json'));
    if (previous && previous.dir!==dir) retire(previous.dir);
  } finally { fs.closeSync(fd); }
}

export function resource(root,host,rights,rule,inputs) {
  if (!rule?.stack || !rights.provision) return;
  const stack=rule.stack, item=record(root,host,stack);
  if (!item) return;
  const stale=()=>Error(`Prepared ${stack} resources changed; main must prepare again`);
  function current() {
    if (record(root,host,stack)?.id!==item.id) throw stale();
    verify(root,stack,rights,item);
    for (const [name,expected] of Object.entries(item.files)) {
      if (!inputs.has(name)) throw Error(`Include ${name} in the scoped ${stack} check`);
      if (inputs.get(name)!==expected) throw stale();
    }
    for (const name of inputs.keys()) {
      if (stack==='npm' && name.includes('/')) continue;
      if (declarations[stack].test(name) && !Object.hasOwn(item.files,name)) throw stale();
    }
  }
  const fd=lock(item.dir,'-s');
  function release() {
    fs.closeSync(fd);
    if (record(root,host,stack)?.id!==item.id) retire(item.dir);
  }
  try { current(); } catch (e) { release();throw e; }
  return {dir:item.dir,current,release};
}

export const setup={
  npm:'export npm_config_cache=/tmp/npm-cache; mkdir -p "$npm_config_cache"; cp -R /prepared/cache/. "$npm_config_cache/";',
  python:'export PYTHONPATH=/prepared/packages;',
  cargo:'export CARGO_HOME=/tmp/cargo; cp -R /prepared/cache "$CARGO_HOME";',
  go:'export GOPATH=/tmp/go GOMODCACHE=/tmp/go/pkg/mod GOPROXY=off; mkdir -p "$GOMODCACHE"; cp -R /prepared/cache/. "$GOMODCACHE/";',
  pub:'export PUB_CACHE=/tmp/pub; cp -R /prepared/cache "$PUB_CACHE";',
  gradle:`export JAVA_HOME=/prepared/jdk PATH=/prepared/jdk/bin:/usr/bin:/bin GRADLE_USER_HOME=/tmp/gradle
    export JAVA_TOOL_OPTIONS='-XX:ActiveProcessorCount=2 -Duser.home=/tmp -Djava.io.tmpdir=/tmp'
    if test -d /prepared/sdk; then
      cp -R /prepared/sdk /tmp/sdk
      export ANDROID_HOME=/tmp/sdk ANDROID_SDK_ROOT=/tmp/sdk
    fi
    if test -d /prepared/cache/modules-2; then export GRADLE_RO_DEP_CACHE=/prepared/cache; fi
    cp /prepared/wrapper.jar gradle/wrapper/gradle-wrapper.jar
    cp /prepared/wrapper.properties gradle/wrapper/gradle-wrapper.properties
    cp /prepared/project.properties gradle.properties;`,
};
