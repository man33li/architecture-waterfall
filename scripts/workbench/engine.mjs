import fs from 'node:fs';
import path from 'node:path';
import { spawn,execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {repositoryProxy,relay} from './repositories.mjs';
import { digest, sourceName, sourceText } from './source.mjs';
import { resource, setup } from './resources.mjs';
import { runtimes } from './policy.mjs';
import { screen } from './discovery.mjs';

const MiB=1024*1024;
function sandbox(dir,argv,seconds,bytes,assets=[],prepared,socket) {
  const gradle=prepared && fs.existsSync(path.join(prepared,'jdk'));
  const scratch=gradle ? 3072 : prepared ? 1536 : Math.min(512,Math.max(32,Math.ceil(bytes/MiB)*8));
  return ['--unshare-all','--unshare-user','--die-with-parent','--new-session','--disable-userns','--cap-drop','ALL','--clearenv',
    ...runtimes.flatMap(name=>['--ro-bind-try','/usr/'+name,'/usr/'+name]),
    ...assets.flatMap(name=>['--ro-bind',name,name]),
    ...(prepared ? ['--ro-bind',prepared,'/prepared'] : []),
    ...(socket ? ['--ro-bind',socket,'/repositories'] : []),
    '--symlink','usr/bin','/bin','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64',
    '--proc','/proc','--dev','/dev','--size',String(scratch*MiB),'--tmpfs','/tmp','--ro-bind',dir,'/work','--chdir','/work',
    '--setenv','HOME','/tmp','--setenv','PATH','/usr/bin:/bin','--setenv','LC_ALL','C.UTF-8','--',
    '/usr/bin/prlimit','--core=0',gradle?'--nofile=4096':'--nofile=512','--fsize='+scratch*MiB,'--cpu='+seconds,'--',...argv];
}

// Servers see only a frozen copy. Never forward server requests for edits, commands or client resources.
function language(server,req,send,done) {
  const {op,path:file,line=1,column=1}=req;
  const filename='/work/'+sourceName(file), uri=pathToFileURL(filename).href;
  const ts=server.protocol==='tsserver';
  function write(payload) {
    const body=JSON.stringify(payload);
    send(ts ? body+'\n' : `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }
  function lsp(method,params,id) { write({jsonrpc:'2.0',id,method,params}); }
  function command(seq,command,args) { write({type:'request',seq,command,arguments:args}); }
  if (ts) {
    command(1,'open',{file:filename,projectRootPath:'/work'});
    if (op==='diagnostics') {
      command(2,'syntacticDiagnosticsSync',{file:filename});
      command(3,'semanticDiagnosticsSync',{file:filename});
    } else command(3,op,{file:filename,line,offset:column});
  } else lsp('initialize',{processId:null,rootUri:'file:///work',capabilities:{textDocument:{diagnostic:{}}}},1);
  let syntax=[],pull=false;
  return message=>{
    if (ts) {
      if (message.type!=='response' || message.request_seq<2) return;
      if (!message.success) throw Error(message.message || 'Language operation failed');
      if (message.request_seq===2) syntax=message.body;
      if (message.request_seq===3) done(op==='diagnostics' ? [...syntax,...message.body] : message.body);
    } else if (message.method && message.id!==undefined) {
      write({jsonrpc:'2.0',id:message.id,error:{code:-32601,message:'Client capability unavailable'}});
    } else if (message.error) throw Error(message.error.message);
    else if (message.id===1) {
      lsp('initialized',{});
      lsp('textDocument/didOpen',{textDocument:{uri,languageId:server.languageId,version:1,text:req.text}});
      if (op==='diagnostics') {
        pull=Boolean(message.result.capabilities.diagnosticProvider);
        if (pull) lsp('textDocument/diagnostic',{textDocument:{uri}},2);
      } else lsp('textDocument/'+op,{textDocument:{uri},position:{line:line-1,character:column-1},context:{includeDeclaration:true}},2);
    } else if (message.id===2) done(pull ? message.result.items : message.result);
    else if (!pull && op==='diagnostics' && message.method==='textDocument/publishDiagnostics' && message.params.uri===uri) done(message.params.diagnostics);
  };
}

function execute(args,seconds,signal,server,req,current,gradle=false,archive) {
  return new Promise((resolve,reject)=>{
    signal?.throwIfAborted();
    const child=spawn('/usr/bin/systemd-run',['--user','--scope','--quiet','--expand-environment=no','-p',gradle?'TasksMax=192':'TasksMax=64','-p',gradle?'MemoryMax=4G':'MemoryMax=2G',
      '-p',`RuntimeMaxSec=${seconds+2}s`,'--','/usr/bin/bwrap',...args],
      {env:{XDG_RUNTIME_DIR:`/run/user/${process.getuid()}`},cwd:'/',stdio:['pipe','pipe','pipe']});
    const chunks=[];
    let archiveBytes=0;
    let length=0,reason,answer,handle,buffer=Buffer.alloc(0);
    const stop=error=>{reason ??= error; child.kill('SIGKILL');};
    const abort=()=>stop('Aborted');
    const timer=setTimeout(()=>stop('Command timed out'),seconds*1000);
    const guard=setInterval(()=>{
      try { current(); } catch { stop('Engineering grant changed'); }
    },250);
    signal?.addEventListener('abort',abort,{once:true});
    child.on('error',e=>{reason=e.message;});
    child.stdin.on('error',e=>{if (answer===undefined) stop(e.message);});
    const collect=data=>{
      length+=data.length;
      if (length>MiB) return stop('Output exceeded 1 MiB');
      chunks.push(data);
    };
    child.stderr.on('data',collect);
    if (archive!==undefined) {
      child.stdin.end();
      child.stdout.on('data',data=>{
        if (reason) return;
        if ((archiveBytes+=data.length)>1024*MiB) return stop('Dependency archive exceeds 1 GiB');
        try { if (fs.writeSync(archive,data)!==data.length) stop('Dependency archive write incomplete'); }
        catch { stop('Cannot save dependency archive'); }
      });
    } else if (!server) { child.stdin.end();child.stdout.on('data',collect); }
    else {
      handle=language(server,req,data=>child.stdin.write(data),value=>{answer=value;child.kill('SIGKILL');});
      child.stdout.on('data',data=>{
        try {
          length+=data.length;
          if (length>MiB) return stop('Language response too large');
          buffer=Buffer.concat([buffer,data]);
          while (answer===undefined) {
            const end=buffer.indexOf('\r\n\r\n');
            if (end<0) break;
            const match=/Content-Length:\s*(\d+)/i.exec(buffer.toString('ascii',0,end));
            if (!match) throw Error('Invalid server frame');
            const last=end+4+Number(match[1]);
            if (buffer.length<last) break;
            handle(JSON.parse(buffer.toString('utf8',end+4,last)));
            buffer=buffer.subarray(last);
          }
        } catch(e) { stop(e.message); }
      });
    }
    child.on('close',(code,sig)=>{
      clearInterval(guard);clearTimeout(timer);signal?.removeEventListener('abort',abort);
      if (reason) return reject(Error(reason));
      const output=Buffer.concat(chunks).toString('utf8');
      if (server && answer===undefined) return reject(Error('Language server unavailable: '+output));
      resolve(server ? {answer} : {exit:code,signal:sig,passed:code===0,output});
    });
  });
}

const disposable='mkdir /tmp/project; cp -R /work/. /tmp/project; cd /tmp/project; export HOME=/tmp PYTHONDONTWRITEBYTECODE=1 npm_config_offline=true GOCACHE=/tmp/cache;';

// Only the standalone main-shell command calls this path. Neither the workbench
// schema nor a worker recipe accepts a network option or a writable host mount.
export async function primeGradle(root,files,prepared,temp,task,current) {
  const dir=path.join(temp,'inputs'), socket=path.join(temp,'repositories'), archive=path.join(temp,'modules.tar');
  if (files.size>256) throw Error('Narrow Gradle setup to 256 source files');
  for (const [file,text] of files) {
    const target=path.join(dir,sourceName(file));
    fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
    fs.writeFileSync(target,text,{mode:0o600,flag:'wx'});
  }
  const command=['/usr/bin/bash','--noprofile','--norc','-ec',
    `${disposable} ${setup.gradle}
     /usr/bin/python3 -I -c "$1" "$2" >&2
     mkdir -p "$GRADLE_USER_HOME/caches/modules-2"
     exec /usr/bin/tar --exclude='*.lock' --exclude=gc.properties -C "$GRADLE_USER_HOME/caches" -cf - modules-2`,
    'aw',relay,task];
  current();
  const close=await repositoryProxy(socket);
  try {
    const fd=fs.openSync(archive,'wx',0o600);
    let result;
    try { result=await execute(sandbox(dir,command,600,0,[],prepared,socket),600,undefined,undefined,{},current,true,fd); }
    finally { fs.closeSync(fd); }
    current();
    if (!result.passed) {
      screen(result.output);
      throw Error('Gradle dependency preparation failed: '+result.output.slice(-4096));
    }
    for (const [file,text] of files) if (sourceText(root,file)!==text) throw Error('Inputs changed during Gradle preparation');
    execFileSync('/usr/bin/python3',['-I',fileURLToPath(new URL('./extract.py',import.meta.url)),archive,path.join(prepared,'cache/modules-2')],
      {env:{PATH:'/usr/bin:/bin'},timeout:60000,stdio:'ignore'});
  } finally { close(); }
}

export async function engine(view,req,signal) {
  const {rights,files,read,allowed,reject}=view;
  if (!rights) throw Error('No engineering grant');
  const server=req.op==='run' ? undefined : rights.language;
  const rule=req.op==='run' && Object.hasOwn(rights.commands ?? {},req.id) ? rights.commands[req.id] : undefined;
  if (!rule && !server) throw Error('Engineering capability not approved');
  const selected=files.filter(allowed);
  if (!selected.length || (server && !selected.includes(req.path))) throw Error('No matching authorized input');
  const start=performance.now();
  const dir=fs.mkdtempSync('/tmp/aw-engine-');
  let bytes=0,report,prepared;
  try {
    const inputs=new Map();
    for (const file of selected) {
      const target=path.join(dir,sourceName(file));
      const text=read(file);
      reject(text);
      bytes+=Buffer.byteLength(text);
      if (bytes>16*MiB) throw Error('Narrow engineering inputs to 16 MiB');
      fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
      fs.writeFileSync(target,text,{mode:0o600,flag:'wx'});
      inputs.set(file,digest(text));
      if (server && file===req.path) req={...req,text};
    }
    const seconds=rule?.seconds ?? 30;
    prepared=resource(view.root,view.host,rights,rule,inputs);
    if (rule?.stack==='gradle' && !prepared) throw Error('Main must prepare Gradle wrapper resources before offline checks');
    const setupMs=performance.now()-start;
    const argv=prepared && req.id==='python-deps' ? ['/usr/bin/python3','-m','unittest','discover'] : (rule ?? server).argv;
    // Project scripts and package managers can write only in the disposable copy.
    const command=rule?.disposable ? ['/usr/bin/bash','--noprofile','--norc','-ec',
      `${disposable} ${prepared ? setup[rule.stack] : ''} exec "$@"`,
      'aw',...argv] : argv;
    view.current();
    const result=await execute(sandbox(dir,command,seconds,bytes,rights.assets,prepared?.dir),seconds,signal,server,req,view.current,rule?.stack==='gradle');
    view.current();
    prepared?.current();
    for (const [file,hash] of inputs) if (digest(read(file))!==hash) throw Error('Inputs changed while running; discard this result');
    screen(result);
    reject(result);
    const log=view.logs && rule && path.join(view.logs,'log-'+digest(rights.generation+req.id));
    if (log) fs.rmSync(log,{force:true});
    if (result.output?.length>4096) {
      if (log) {
        fs.writeFileSync(log,result.output,{mode:0o600,flag:'wx'});
        result.log=req.id;
      }
      result.output=result.output.slice(0,2048)+'\n…\n'+result.output.slice(-2048);
      result.truncated=true;
    }
    if (JSON.stringify(result.answer ?? '').length>32000) throw Error('Narrow the language query');
    if (result.passed && rights.automatic && ['node-test','ts-test'].includes(req.id) &&
        /(?:^|\n)(?:ℹ |# )?tests 0(?:\n|$)/.test(result.output))
      throw Error('No tests ran; include the test files in the assignment');
    report={...result,kind:rule?.kind ?? req.op,files:inputs.size,bytes,setupMs,seconds};
  } finally {
    try { prepared?.release(); } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  }
  report.elapsedMs=performance.now()-start;
  return report;
}
