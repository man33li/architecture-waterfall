import fs from 'node:fs';
import path from 'node:path';
import { sourceName,sourceText,covers,expand } from './source.mjs';

const manifests=new Set(['package.json','package-lock.json','tsconfig.json','pyproject.toml','requirements.txt','setup.cfg',
  'Cargo.toml','Cargo.lock','CMakeLists.txt','Makefile','pubspec.yaml','pubspec.lock','settings.gradle','settings.gradle.kts',
  'build.gradle','build.gradle.kts','gradle.properties','AndroidManifest.xml','go.mod','go.sum',
  'gradlew','gradle-wrapper.properties','gradle.lockfile','libs.versions.toml']);
const code=/\.(?:ts|tsx|mts|cts|js|mjs|cjs|jsx|py|pyi|rs|c|cc|cpp|cxx|h|hpp|java|kt|kts|aidl|gradle|groovy|dart|go|css|html|xml|sh|cmake)$/i;
const protectedPart=/^(?:tests?|__tests__|specs?|fixtures?|snapshots?|acceptance|oracles?|evidence|verification|tasks|benchmarks?|ci|deploy(?:ment)?|production|infra|signing|keys?|config|private|auth|certs?|androidTest)$/i;
const sensitive=/(?:^|[-_.])(?:secrets?|credentials?|oauth|passwords?|keystores?|signing|production|deploy|local|private|certificates?|tokens?|apikeys?|api[-_]?keys?|id_rsa|id_ed25519)(?:[-_.]|$)/i;
const evidence=/(?:^|[-_.])(?:tests?|specs?|snapshots?|oracle|acceptance|fixture|evidence|verify)(?:[-_.]|$)/i;
// These directories can supply automatic builds and private proposals. Inspection
// is not tied to a naming convention and must not expand those capabilities.
const developmentRoots=new Set(['src','lib','app','include','source','packages','modules','components','internal','cmd','public','web','server','client','backend','frontend','tools','scripts','tests','test','spec','android','gradle','bin','examples','deps']);
const excluded=/^(?:private|keys?|certs?|signing|auth|deployment|production|deploy|infra|ci|out|coverage|generated|__generated__|node_modules|dist|target|build|vendor|__pycache__)$/i;
const generated=/(?:\.generated\.|\.min\.(?:js|css)$|\.g\.dart$)/i;
const immutable=new Set(['gradle.properties']);

function visible(file) {
  try { sourceName(file); } catch { return false; }
  return !file.split('/').some(p=>sensitive.test(p) || excluded.test(p) || generated.test(p));
}

export function automaticInput(file) {
  return file.endsWith('/') ? visible(file.slice(0,-1)) : eligible(file);
}

export function eligible(file,write=false) {
  if (!visible(file)) return false;
  const parts=file.split('/'),name=parts.at(-1);
  if (immutable.has(name)) return false;
  if (write && (parts.some(p=>protectedPart.test(p) || evidence.test(p)) || /^test[A-Z]|(?:Test|Tests|Spec)\./.test(name) || manifests.has(name))) return false;
  return code.test(name) || manifests.has(name);
}

export function screen(value) {
  const raw=typeof value==='string' ? value : JSON.stringify(value);
  if (/BEGIN [A-Z ]*PRIVATE KEY|\b(?:password|api[_ -]?key|access[_ -]?token|client[_ -]?secret|auth[_ -]?token|private[_ -]?key|secret[_ -]?key)\\?["']?\s*[:=]|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16}|Bearer\s+[\w.-]{12,})|:\/\/[^/\s:@]+:[^/\s@]+@/i.test(raw))
    throw Error('Credential-like content excluded from workspace');
}

export function inputsFor(root,read,write,grant,mode) {
  const explicit=read.filter(f=>!write.includes(f));
  if (!grant.automatic) return expand(root,explicit,write,grant.read,mode);
  if (explicit.length) return expand(root,explicit,write,grant.read,mode,automaticInput);
  const sources=grant.read.filter(f=>!write.includes(f));
  if (sources.includes('gradlew') || mode==='tree') return expand(root,sources,write,grant.read,'tree',automaticInput);
  const npm=sources.includes('package-lock.json');
  const required=sources.filter(f=>f.endsWith('/') || manifests.has(f));
  return expand(root,required,write,grant.read,'imports',automaticInput,256,file=>
    file.split('/').some(part=>evidence.test(part)) || /(?:^|\/)test_|(?:Test|Tests|Spec)\./.test(file) ||
    (npm && file.endsWith('/package.json')));
}

function available(name) {
  try {
    const file=fs.realpathSync('/usr/bin/'+name),s=fs.statSync(file);
    return /^\/usr\/(bin|lib|share\/nodejs)\//.test(file) && s.isFile() && s.uid===0 && !(s.mode&0o022) && Boolean(s.mode&0o111);
  } catch { return false; }
}

// Only metadata and bounded regular text are inspected. Recipes are fixed by the
// host, never copied from a manifest or executed during discovery.
export function discover(root,prior) {
  const read=[],write=[],entries=fs.readdirSync(root,{withFileTypes:true});
  for (const entry of entries) {
    const f=entry.name;
    if (entry.isDirectory() && visible(f)) {
      read.push(f+'/');
      if (developmentRoots.has(f) && !protectedPart.test(f)) write.push(f+'/');
    } else if (entry.isFile() && eligible(f)) {
      const st=fs.lstatSync(path.join(root,f));
      if (st.nlink!==1 || st.size>1048576) continue;
      read.push(f);
      if (eligible(f,true)) write.push(f);
    }
  }
  if (!entries.some(e=>e.name==='src')) write.push('src/');
  const allowed=prior && [...new Set([...prior.read,...prior.write])];
  const files=prior ? read.filter(f=>covers(allowed,f)) : read;
  if (prior) for (const file of allowed) {
    if (covers(files,file) || !fs.existsSync(path.join(root,file))) continue;
    if (!automaticInput(file)) continue;
    const full=path.join(root,file.replace(/\/$/,''));
    if (fs.realpathSync(full)===full) files.push(file);
  }
  if (files.length>8192 || write.length>256) throw Error('Too many top-level inputs. Choose a smaller project root.');
  files.sort();write.sort();
  const inputs=files.filter(f=>!f.endsWith('/') || developmentRoots.has(f.split('/',1)[0]));
  const has=f=>inputs.includes(f);
  const stacks=[],missing=[],commands={},assets=[];
  let language;
  let stack;
  const add=(id,kind,tool,args,seconds=90)=>{
    if (!available(tool)) {missing.push(tool);return;}
    commands[id]={kind,argv:['/usr/bin/'+tool,...args],seconds,disposable:true,...(stack ? {stack} : {})};
  };
  const script=(id,kind,body,seconds)=>add(id,kind,'bash',['--noprofile','--norc','-ec',body],seconds);
  const server=(tool,languageId,args=[])=>{
    if (!language && available(tool)) language={protocol:'lsp',languageId,argv:['/usr/bin/'+tool,...args]};
  };
  const sample=[];
  let remaining=512;
  function inspect(dir,prefix) {
    if (remaining<=0 || prefix.split('/').length>5) return;
    const stream=fs.opendirSync(dir);
    try {
      let e;
      while (remaining>0 && (e=stream.readSync())) {
        remaining--;
        const name=prefix+e.name;
        if (e.isFile() && eligible(name)) sample.push(name);
        if (e.isDirectory() && visible(name)) inspect(path.join(dir,e.name),name+'/');
      }
    } finally { stream.closeSync(); }
  }
  for (const f of inputs) {
    if (!f.endsWith('/')) sample.push(f);
    else if (fs.realpathSync(path.join(root,f))===path.join(root,f.slice(0,-1))) inspect(path.join(root,f),f);
  }
  const hasCode=re=>sample.some(f=>re.test(f));
  if (has('package.json') || has('tsconfig.json') || hasCode(/\.[cm]?[jt]sx?$/)) {
    stacks.push('Node');
    let scripts={};
    if (has('package.json')) {
      try {scripts=JSON.parse(sourceText(root,'package.json')).scripts ?? {};}
      catch { missing.push('valid package.json'); }
    }
    const npm=has('package-lock.json') && available('npm');
    if (npm) stack='npm';
    const setup=npm ? 'npm ci --offline --ignore-scripts --no-audit --no-fund; ' : '';
    if (npm) script('dependencies','build',setup,120);
    if (has('tsconfig.json') || hasCode(/\.[cm]?tsx?$/)) {
      stacks.push('TypeScript');
      if (available('tsserver')) language={protocol:'tsserver',argv:['/usr/bin/tsserver','--disableAutomaticTypingAcquisition']};
      if (available('tsc')) {
        const sources='mapfile -d "" sources < <(find . -not -path "*/node_modules/*" -name "*.ts" -print0); test "${#sources[@]}" -gt 0; ';
        script('compile','build',setup+(has('tsconfig.json') ? 'tsc --noEmit --skipLibCheck' :
          sources+'tsc --noEmit --skipLibCheck "${sources[@]}"'));
        if (available('node')) {
          const build=setup+sources+'tsc --skipLibCheck --outDir /tmp/js "${sources[@]}"; cd /tmp/js; ';
          script('ts-test','test',build+'node --test');
          script('ts-debug','debug',build+'node --trace-uncaught --test');
        }
      }
      else missing.push('tsc');
    }
    if (available('node')) {
      script('node-test','test',setup+'node --test');
      script('node-debug','debug',setup+'node --trace-uncaught --test');
    } else missing.push('node');
    for (const key of ['build','test','smoke','debug']) if (typeof scripts[key]==='string' && available('npm'))
      script('npm-'+key,key==='build'?'build':key==='debug'?'debug':'test',setup+'npm --offline run '+key,180);
  }
  stack=undefined;
  if (has('pyproject.toml') || has('requirements.txt') || hasCode(/\.py$/)) {
    stacks.push('Python');
    if (has('requirements.txt')) stack='python';
    add('python-build','build','python3',['-m','compileall','-q','.']);
    add('python-test','test','python3',['-m','unittest','discover']);
    add('python-debug','debug','python3',['-X','dev','-m','unittest','discover']);
    if (has('requirements.txt')) script('python-deps','test','python3 -m venv /tmp/venv; /tmp/venv/bin/pip install --no-index --no-deps --find-links=deps -r requirements.txt; /tmp/venv/bin/python -m unittest discover',180);
    if (has('app.py')) add('python-app','test','python3',['app.py','--help'],30);
    server('pylsp','python');
  }
  if (has('Cargo.toml') || hasCode(/\.rs$/)) {
    stacks.push('Rust');
    stack='cargo';
    for (const op of ['build','test','check']) add('cargo-'+op,op==='test'?'test':'build','cargo',[op,'--locked','--offline'],300);
    server('rust-analyzer','rust');
  }
  stack=undefined;
  if (has('CMakeLists.txt') || hasCode(/\.(?:c|cc|cpp|h|hpp)$/)) {
    stacks.push('C/C++');
    if (has('CMakeLists.txt') && available('cmake')) {
      const modules=fs.readdirSync('/usr/share').filter(name=>/^cmake-\d+\.\d+$/.test(name));
      for (const module of modules) assets.push('/usr/share/'+module);
      const build='cmake -S . -B /tmp/out; cmake --build /tmp/out -j2';
      script('cmake-build','build',build,300);
      script('cmake-test','test',build+'; ctest --test-dir /tmp/out --output-on-failure --no-tests=error',300);
    }
    for (const [tool,suffix] of [['gcc','c'],['g++','cpp']]) if (available(tool) && hasCode(new RegExp('\\.'+suffix+'$'))) {
      script(suffix+'-check','build',`find . -name '*.${suffix}' -exec ${tool} -Iinclude -fsyntax-only {} +`);
      if (has('main.'+suffix)) script(suffix+'-app','test',`${tool} -g -Iinclude main.${suffix} -o /tmp/app; /tmp/app --help`);
    }
    server('clangd','cpp');
  }
  if (has('Makefile')) {stacks.push('Make');add('make-build','build','make',['-j2'],300);add('make-test','test','make',['test'],300);}
  if (has('go.mod')) {stack='go';stacks.push('Go');add('go-test','test','go',['test','./...'],180);server('gopls','go');}
  if (has('pubspec.yaml')) {
    stacks.push('Dart/Flutter');
    stack='pub';
    for (const tool of ['dart','flutter']) if (available(tool)) script(tool+'-test','test',tool+' pub get --offline; '+tool+' test',300);
    if (!available('dart') && !available('flutter')) missing.push('Dart/Flutter SDK');
    server('dart','dart',['language-server','--protocol=lsp']);
  }
  if (inputs.some(f=>/^(build|settings)\.gradle(\.kts)?$/.test(f))) {
    stacks.push('Gradle/Android');
    stack=undefined;
    const wrapper=has('gradlew') && covers(inputs,'gradle/wrapper/gradle-wrapper.properties') &&
      ['gradle/wrapper/gradle-wrapper.jar','gradle/wrapper/gradle-wrapper.properties'].every(file=>
      fs.lstatSync(path.join(root,file),{throwIfNoEntry:false})?.isFile() && fs.realpathSync(path.join(root,file))===path.join(root,file));
    for (const task of ['assembleDebug','test','lint']) {
      const id='gradle-'+task, kind=task==='test'?'test':'build';
      if (wrapper) {
        commands[id]={kind,argv:['/usr/bin/sh','gradlew','--offline','--no-daemon','--max-workers=2',task],
          seconds:600,stack:'gradle',disposable:true};
      } else if (!has('gradlew')) add(id,kind,'gradle',['--offline','--no-daemon',task],600);
    }
    if (has('gradlew') && !wrapper) missing.push('complete Gradle wrapper');
    server('kotlin-language-server','kotlin');
  }
  return {read:files,inputs,write,stacks,missing:[...new Set(missing)],commands,language,assets};
}
