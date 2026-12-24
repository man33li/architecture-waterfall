#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseArgs,promisify} from 'node:util';
import {rightsFor} from './policy.mjs';
import {androidProperties,declarationsFor,publish,slot,stacks,stamp,wrapperProperties,wrapperJar} from './resources.mjs';
import {primeGradle} from './engine.mjs';

const usage=`node prepare.mjs omp|pi ${stacks.join('|')} [--cache dedicated-directory] [--online]
Gradle: --jdk DIR (or --jdk-archive FILE_OR_HTTPS --jdk-sha256 SHA256) --distribution ZIP [--distribution-sha256 SHA256] --wrapper-sha256 SHA256
  [--sdk DIR --platform 35 --build-tools 35.0.0] [--resolve] [--task assembleDebug|test|lint]
  Instead of --sdk: --platform-zip FILE_OR_HTTPS --platform-sha256 SHA256 --tools-zip FILE_OR_HTTPS --tools-sha256 SHA256
Omit --distribution or --wrapper-sha256 with --online for official Gradle downloads.
Python: --cache wheelhouse or --online. Cargo, Go and Pub: provide a dedicated dependency cache.
Use only from the authorized main host shell in the selected checkout. No worker network access.`;
const string={type:'string'}, flag={type:'boolean'};
const {positionals:[host,stack,...extra],values:opts}=parseArgs({allowPositionals:true,options:{
  help:flag,online:flag,cache:string,jdk:string,'jdk-archive':string,'jdk-sha256':string,distribution:string,
  'wrapper-sha256':string,sdk:string,platform:string,'build-tools':string,resolve:flag,task:string,
  'distribution-sha256':string,
  'platform-zip':string,'platform-sha256':string,'tools-zip':string,'tools-sha256':string,
}});
const root=fs.realpathSync(process.cwd());
const env={PATH:'/usr/bin:/bin',LANG:'C.UTF-8'};
const MiB=1024**2;
const processFile=promisify(execFile);
let current;
async function run(file,args,options={}) {
  current();
  const controller=new AbortController();
  const timer=setInterval(()=>{try { current(); } catch { controller.abort(); }},250);
  try { await processFile(file,args,{env,timeout:600000,maxBuffer:MiB,...options,signal:controller.signal}); }
  finally {clearInterval(timer);}
  current();
}
function requireThat(value,message) { if (!value) throw Error(message); }
function regular(file,max=1024*MiB) {
  const name=path.resolve(file), s=fs.lstatSync(name);
  requireThat(s.isFile() && s.nlink===1 && s.size<=max && fs.realpathSync(name)===name,'Expected a bounded, unlinked file');
  return name;
}
function folder(file) {
  const name=path.resolve(file);
  requireThat(fs.realpathSync(name)===name && fs.lstatSync(name).isDirectory() && name!=='/' && name!==root &&
    name!==process.env.HOME && !root.startsWith(name+'/'),'Select a dedicated, unlinked resource directory');
  return name;
}
function checksum(file,algorithm='sha256') {
  const hash=createHash(algorithm), b=Buffer.allocUnsafe(MiB), fd=fs.openSync(regular(file),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try { let n; while ((n=fs.readSync(fd,b))!==0) hash.update(b.subarray(0,n)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
async function fetchFile(url,target,limit) {
  requireThat(opts.online,'Network not selected; supply approved local inputs or use --online under existing host authority');
  const u=new URL(url);
  requireThat(u.protocol==='https:' && !u.username && !u.password && !u.search && !u.hash,'Use a public HTTPS resource without credentials');
  await run('/usr/bin/curl',['-q','-fsSL','--proto','=https','--proto-redir','=https','--max-time','600','--max-filesize',String(limit),'-o',target,'--',url]);
  regular(target,limit);
}
async function verified(input,expected,target) {
  requireThat(/^[a-f0-9]{64}$/.test(expected),'Supply the published SHA-256 digest');
  if (input.startsWith('https://')) await fetchFile(input,target,1024*MiB);
  else fs.copyFileSync(regular(input),target,fs.constants.COPYFILE_EXCL);
  requireThat(checksum(target)===expected,'Tool or distribution checksum mismatch');
  fs.chmodSync(target,0o600);
}
function copyTree(from,to) {
  const base=folder(from);
  requireThat(!to.startsWith(base+'/'),'Resource tree contains its destination');
  let count=0, bytes=0;
  fs.cpSync(base,to,{recursive:true,force:false,errorOnExist:true,filter:file=>{
    const name=path.basename(file), s=fs.lstatSync(file);
    requireThat(++count<=100000 && (s.isDirectory() || (s.isFile() && s.nlink===1)) && (bytes+=s.size)<=8*1024**3,
      'Select a smaller dedicated tree without links or special files');
    if (file!==base && (/^(?:\.git|\.ssh|\.aws|\.npmrc|\.netrc|\.env|gradle\.properties|init\.d|credentials(?:\.toml)?|auth\.json|secrets?)$/i.test(name) || /\.(?:p12|pfx|pem|key|keystore|jks)$/i.test(name)))
      throw Error('Exclude credentials, signing material and user configuration from resources');
    return name!=='gc.properties' && name!=='.lock' && !name.endsWith('.lock');
  }});
}
async function npm(dir,text) {
  requireThat(text.has('package.json') && text.has('package-lock.json'),'A package.json and npm lockfile are required');
  const lock=JSON.parse(text.get('package-lock.json'));
  requireThat(lock.packages && [2,3].includes(lock.lockfileVersion),'Use a version 2 or 3 npm lockfile');
  const cache=opts.cache && folder(opts.cache);
  fs.mkdirSync(path.join(dir,'cache'));
  for (const [name,pkg] of Object.entries(lock.packages)) {
    if (!name || !name.includes('node_modules/') || pkg.link || pkg.inBundle) continue;
    const integrity=/^sha512-([a-zA-Z0-9+/]{86}==)$/.exec(pkg.integrity);
    requireThat(integrity && /^https:\/\/registry\.npmjs\.org\//.test(pkg.resolved),'Expected pinned public npm packages with SHA-512 integrity');
    const hash=Buffer.from(integrity[1],'base64').toString('hex');
    const relative=path.join('_cacache/content-v2/sha512',hash.slice(0,2),hash.slice(2,4),hash.slice(4));
    const target=path.join(dir,'cache',relative);
    if (fs.existsSync(target)) continue;
    fs.mkdirSync(path.dirname(target),{recursive:true});
    if (cache && fs.existsSync(path.join(cache,relative))) fs.copyFileSync(regular(path.join(cache,relative)),target);
    else await fetchFile(pkg.resolved,target,256*MiB);
    requireThat(checksum(target,'sha512')===hash,'npm integrity mismatch');
  }
}
async function python(dir,temp,text) {
  requireThat(text.split(/\r?\n/).every(line=>/^\s*(?:#.*|[\w.-]+(?:\[[\w,.-]+\])?(?:[~<>=!.,\w+*-]+)?)?\s*$/.test(line)),
    'Use public package requirements without directives, URLs or local paths');
  fs.writeFileSync(path.join(temp,'requirements.txt'),text);
  const wheelhouse=opts.cache && folder(opts.cache);
  requireThat(opts.online || wheelhouse,'Select a wheelhouse or authorize online preparation');
  const args=['--target','/output','--only-binary=:all:','--no-compile','-r','/requirements.txt',
    ...(!opts.online?['--no-index']:[]),...(wheelhouse?['--find-links','/wheels']:[])];
  const uv=[path.join(process.env.HOME,'.local/bin/uv'),'/usr/bin/uv'].find(file=>
    fs.existsSync(file) && !fs.realpathSync(file).startsWith(root+'/'));
  const output=path.join(dir,'packages');
  fs.mkdirSync(output);
  await run('/usr/bin/bwrap',['--unshare-all','--die-with-parent','--new-session','--clearenv','--cap-drop','ALL',
    '--ro-bind','/usr','/usr','--symlink','usr/bin','/bin','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64',
    '--dev','/dev','--proc','/proc','--tmpfs','/tmp','--chdir','/tmp','--setenv','HOME','/tmp','--setenv','PATH',env.PATH,
    '--bind',output,'/output','--ro-bind',path.join(temp,'requirements.txt'),'/requirements.txt',
    ...(wheelhouse?['--ro-bind',wheelhouse,'/wheels']:[]),
    ...(opts.online?['--share-net','--ro-bind','/etc/resolv.conf','/etc/resolv.conf','--ro-bind','/etc/ssl/certs','/etc/ssl/certs']:[]),
    ...(uv?['--ro-bind',uv,'/uv','--','/uv','--no-config','--no-cache','--no-python-downloads',...(!opts.online?['--offline']:[]),
      'pip','install','--python','/usr/bin/python3']:['--','/usr/bin/python3','-I','-m','pip','install','--isolated']),...args]);
  fs.rmSync(path.join(output,'.lock'),{force:true});
}
async function extract(file,dest) {
  await run('/usr/bin/python3',['-I',fileURLToPath(new URL('./extract.py',import.meta.url)),file,dest]);
}
async function androidArchive(kind,dest,temp) {
  const file=path.join(temp,kind+'.zip');
  requireThat(opts[kind+'-zip'],'Supply both Android archives and their published checksums');
  await verified(opts[kind+'-zip'],opts[kind+'-sha256'],file);
  await extract(file,dest);
}
async function java(dir,temp) {
  const jdk=path.join(dir,'jdk');
  if (opts['jdk-archive']) {
    const archive=path.join(temp,'jdk.tar.gz');
    await verified(opts['jdk-archive'],opts['jdk-sha256'],archive);
    await extract(archive,jdk);
  } else {
    const home=opts.jdk ?? process.env.JAVA_HOME;
    requireThat(home,'Supply a reviewed JDK with --jdk or a pinned --jdk-archive');
    copyTree(home,jdk);
  }
  for (const tool of ['java','javac']) fs.accessSync(regular(path.join(jdk,'bin',tool)),fs.constants.X_OK);
  if (opts.sdk || opts['platform-zip'] || opts['tools-zip']) {
    requireThat(/^\d+$/.test(opts.platform) && /^\d+\.\d+\.\d+$/.test(opts['build-tools']),'Select --platform and --build-tools versions');
    const platform=`platforms/android-${opts.platform}`, tools=`build-tools/${opts['build-tools']}`;
    for (const [kind,relative] of [['platform',platform],['tools',tools]]) {
      const dest=path.join(dir,'sdk',relative);
      if (opts.sdk) copyTree(path.join(folder(opts.sdk),relative),dest);
      else await androidArchive(kind,dest,temp);
    }
    regular(path.join(dir,'sdk',platform,'android.jar'));
    fs.accessSync(regular(path.join(dir,'sdk',tools,'aapt2')),fs.constants.X_OK);
  }
}
async function gradle(dir,temp,text) {
  requireThat(text.has('gradlew') && text.has(wrapperProperties),'Use a complete project Gradle wrapper');
  requireThat(!(opts.sdk && ['platform-zip','platform-sha256','tools-zip','tools-sha256'].some(k=>opts[k])) &&
    !(opts.jdk && (opts['jdk-archive'] || opts['jdk-sha256'])),'Select a directory or a pinned archive, not both');
  const props=text.get(wrapperProperties);
  const dist=/^distributionUrl=(https\\?:\/\/(?:services|downloads)\.gradle\.org\/distributions\/gradle-([\d.]+)-(?:bin|all)\.zip)\s*$/m.exec(props);
  requireThat(dist,'Use a pinned official Gradle distribution URL');
  const url=dist[1].replace('\\:',':'), version=dist[2];
  async function pin(value,suffix) {
    if (value) return value;
    const out=path.join(temp,'checksum');
    await fetchFile(`https://services.gradle.org/distributions/gradle-${version}-${suffix}.sha256`,out,256);
    return fs.readFileSync(out,'utf8').trim();
  }
  const declared=/^distributionSha256Sum=([a-f0-9]{64})\s*$/m.exec(props)?.[1];
  requireThat(!declared || !opts['distribution-sha256'] || declared===opts['distribution-sha256'],'Conflicting distribution checksums');
  const jar=await pin(opts['wrapper-sha256'],'wrapper.jar');
  await verified(regular(path.join(root,wrapperJar),MiB),jar,path.join(dir,'wrapper.jar'));
  const sha=await pin(declared ?? opts['distribution-sha256'],url.split('-').at(-1));
  const filename=path.basename(url);
  await verified(opts.distribution ?? url,sha,path.join(dir,filename));
  fs.writeFileSync(path.join(dir,'wrapper.properties'),`distributionUrl=file\\:///prepared/${filename}\ndistributionSha256Sum=${sha}\n`);
  fs.writeFileSync(path.join(dir,'project.properties'),androidProperties(root));
  await java(dir,temp);
  const modules=path.join(dir,'cache/modules-2');
  if (opts.cache) copyTree(path.join(folder(opts.cache),'modules-2'),modules);
  if (opts.resolve) {
    requireThat(opts.online,'--resolve executes project Gradle code with network access and requires --online');
    requireThat(!opts.cache,'Resolve with an empty dedicated cache, not an existing import');
    const task=opts.task ?? 'assembleDebug';
    requireThat(['assembleDebug','test','lint'].includes(task),'Unsupported Gradle resolution task');
    seal(dir);
    await primeGradle(root,text,dir,temp,task,current);
  }
  return jar;
}

function seal(dir) {
  return stamp(dir,true);
}

async function prepare() {
  if (opts.help) return console.log(usage);
  requireThat(!extra.length && ['omp','pi'].includes(host) && stacks.includes(stack),usage);
  requireThat(process.env.PI_SUBAGENT_CHILD!=='1' && process.env.AW_MODE!=='ordinary','Use the main project host shell');
  requireThat(!(opts.resolve && stack!=='gradle'),'--resolve is only for Gradle');
  const rights=rightsFor(root,host,'main');
  requireThat(rights?.provision,'Requires an existing unrestricted Trusted Development decision, not a manual or restricted grant');
  current=()=>requireThat(rightsFor(root,host,'main',true)?.generation===rights.generation,'Workspace authorization changed');
  const {files,text}=declarationsFor(root,stack,rights,opts.resolve);
  const parent=slot(root,host,stack,true), dir=fs.mkdtempSync(path.join(parent,'bundle-')), temp=fs.mkdtempSync('/tmp/aw-prepare-');
  const pending=path.join(parent,randomUUID()+'.tmp');
  try {
    let jar;
    if (stack==='npm') await npm(dir,text);
    else if (stack==='gradle') jar=await gradle(dir,temp,text);
    else if (stack==='python') await python(dir,temp,text.get('requirements.txt'));
    else {
      requireThat(opts.cache && !opts.online,'Use a dedicated offline package cache prepared by main');
      const from=folder(opts.cache);
      const parts={cargo:['registry'],go:['cache/download'],pub:['hosted','hosted-hashes']}[stack];
      for (const part of parts) copyTree(path.join(from,part),path.join(dir,'cache',part));
    }
    const record={version:1,stack,id:path.basename(dir),generation:rights.generation,files,jar,stamp:seal(dir)};
    requireThat(Buffer.byteLength(JSON.stringify(record))<=65536,'Narrow the dependency declaration set');
    fs.writeFileSync(pending,JSON.stringify(record),{mode:0o600,flag:'wx'});
    publish(root,host,rights,record,dir,pending,current);
  } catch(error) {
    fs.rmSync(dir,{force:true,recursive:true});throw error;
  } finally {
    fs.rmSync(pending,{force:true});fs.rmSync(temp,{recursive:true,force:true});
  }
  console.log(`Prepared ${stack} resources for ${host}; rerun the offline check for proof.`);
}
process.umask(0o077);
try { await prepare(); } catch(error) {
  const message=error.code || error.status ? 'Preparation failed: '+(error.code ?? 'external utility exit '+error.status) : error.message;
  console.error(message);process.exitCode=1;
}
