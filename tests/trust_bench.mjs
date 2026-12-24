// Paired local configuration and disposable application checks, not provider timing.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {discover} from '../scripts/workbench/discovery.mjs';
import {saveTrust,baseline} from '../scripts/workbench/policy.mjs';
import {workspace} from '../scripts/workbench/index.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'trust-bench-'));
process.env.XDG_STATE_HOME=dir+'/state';
const policy=fileURLToPath(new URL('../scripts/workbench/policy.mjs',import.meta.url));
const median=rows=>Number(rows.sort((a,b)=>a-b)[Math.floor(rows.length/2)].toFixed(2));
try {
  const samples={explicit:[],development:[]};
  for(let i=0;i<7;i++) for(const mode of i%2 ? ['explicit','development'] : ['development','explicit']) {
    const root=path.join(dir,mode);
    fs.mkdirSync(root,{recursive:true});
    fs.writeFileSync(root+'/app.py','print(6*7)\n');
    const spec={root,roles:{main:{read:['app.py'],commands:{'python-app':{kind:'test',argv:['/usr/bin/python3','app.py','--help'],seconds:30}}}}};
    const start=performance.now();
    if (mode==='explicit') {
      fs.writeFileSync(dir+'/policy.json',JSON.stringify(spec),{mode:0o600});
      execFileSync(process.execPath,[policy,'approve','omp',root,dir+'/policy.json']);
    } else {
      const before=baseline(root,'omp'), scope=discover(root);
      assert.deepEqual(discover(root),scope);
      saveTrust(root,'omp',before,'development',{});
    }
    const saved=performance.now();
    const work=workspace({root,host:'omp',role:'main',session:'bench',reject:()=>{}});
    const result=await work.execute({op:'run',id:'python-app'});
    assert.equal(result.passed,true,result.output);
    assert.equal(result.output,'42\n');
    samples[mode].push({setup:saved-start,check:performance.now()-saved,total:performance.now()-start});
  }
  for(const [mode,rows] of Object.entries(samples)) console.log(mode,rows.length,'paired samples, median ms',Object.fromEntries(['setup','check','total'].map(k=>[k,median(rows.map(r=>r[k]))])));
} finally {fs.rmSync(dir,{recursive:true,force:true});}
