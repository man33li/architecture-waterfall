import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fanout} from '../scripts/fanout.mjs';

const job=(name,extra={})=>({name,role:'scout',task:'Read '+name,...extra});
function fixture(maximum=32) {
  const branch=[];
  const ctx={revision:1,sessionManager:{getEntries:()=>branch,getSessionId:()=>'main'}};
  const host={appendEntry:(customType,data)=>branch.push({type:'custom',customType,data})};
  const options={enabled:()=>true,binding:c=>c.revision,maximum,check:()=>{}};
  const pool=fanout(host,options);
  const control=(op,args={})=>pool.control(ctx,{op,...args});
  return {ctx,pool,control,restore:()=>fanout(host,options).control(ctx,{op:'status'})};
}

test('size is a ceiling, never a target, even across separate concurrent launches',()=>{
  for (const [size,limit] of Object.entries({trivial:0,small:3,medium:6,large:12,application:20,investigation:32})) {
    const {pool,ctx,control}=fixture();
    const jobs=Array.from({length:limit?40:0},(_,i)=>job('J'+i));
    const {ready}=control('start',{size,jobs});
    assert.equal(ready.length,limit);
    if (limit) {
      pool.reserve(ctx,'first',ready.slice(0,1));
      pool.launched('first',[{id:'id'}]);
      pool.reserve(ctx,'rest',ready.slice(1));
      assert.equal(control('status').active,limit);
      assert.throws(()=>control('close'),/active/);
    }
    assert.throws(()=>pool.reserve(ctx,'too-many',[job('Other')]),/capacity/);
    if (!limit) control('close');
  }
  assert.equal(fixture(20).control('start',{size:'investigation',jobs:[job('A')]}).limit,20);
});

test('acceptance gates dependents; no stale, failed, forged or premature outcome advances a branch',()=>{
  const {pool,ctx,control,restore}=fixture();
  for (const jobs of [[job('A',{after:['A']})],[job('A',{after:['B']})],[job('A'),job('a')],[job('A',{lead:true})]])
    assert.throws(()=>control('start',{size:'small',jobs}));
  const {ready}=control('start',{size:'large',limit:2,jobs:[job('A',{lead:true,role:'architect'}),job('Check',{after:['A']}),job('Free')]});
  assert.throws(()=>pool.reserve(ctx,'bad',[ready[0],{...ready[1],role:'builder'}]),/exact/);
  assert.equal(control('status').active,0);
  pool.reserve(ctx,'wave',ready);pool.launched('wave',[{id:'one'},{id:'two'}]);
  pool.complete('unknown',true);assert.throws(()=>control('accept',{name:'A'}));
  const prefix=ready[0].task.match(/AW_SPLIT \S+ /)[0];
  pool.complete('one',true,'AW_SPLIT A []\n'+prefix+JSON.stringify([job('Leaf')]));
  pool.complete('one',false);pool.complete('two',false);
  assert.throws(()=>control('accept',{name:'Free'}));
  const split=control('accept',{name:'A'});
  assert.deepEqual(split.ready.map(j=>j.name),['Leaf']);
  assert.deepEqual(restore().ready,split.ready);
  pool.reserve(ctx,'leaf',split.ready);pool.launched('leaf',[{success:true}]);
  assert.equal(control('status').ready.length,0);
  assert.equal(control('accept',{name:'Leaf'}).ready[0].name,'Check');
  ctx.revision++;
  assert.throws(()=>pool.reserve(ctx,'old',split.ready),/changed/);
  assert.equal(control('status').stale,true);
});

test('interrupted dispatch holds capacity until retirement and never passes its dependency',()=>{
  const branch=[];
  const host={appendEntry:(customType,data)=>branch.push({type:'custom',customType,data})};
  const ctx={sessionManager:{getSessionId:()=>'one',getBranch:()=>[],getEntries:()=>branch}};
  const open=()=>fanout(host,{enabled:()=>true,binding:()=>1,check:()=>{}});
  const first=open();
  const {ready}=first.control(ctx,{op:'start',size:'small',limit:1,jobs:[job('A'),job('B',{after:['A']}),job('C')]});
  first.reserve(ctx,'call',ready);
  const restored=open();
  const status=()=>restored.control(ctx,{op:'status'});
  assert.equal(status().active,1);
  restored.retireUnknown(call=>call==='wrong');
  assert.equal(status().active,1);
  restored.retireUnknown(call=>call==='call');
  assert.deepEqual(status().ready.map(j=>j.name),['C']);
  restored.reserve(ctx,'other',status().ready);
  restored.launched('other',[{id:'native',receipt:{instance:'matching'}}]);
  const resumed=open();
  resumed.restore(ctx);
  assert.equal(resumed.receipt('native').instance,'matching');
  resumed.complete('native',false);
  assert.equal(resumed.control(ctx,{op:'close'}).active,0);
});

test('heavy check limit does not starve light jobs or unlock a dependent early',()=>{
  const ctx={sessionManager:{getSessionId:()=>'session',getEntries:()=>[]}};
  const pool=fanout({appendEntry(){}},{enabled:()=>true,binding:()=>1,check:()=>{},heavySlots:()=>1});
  const jobs=[job('A',{heavy:true}),job('B',{heavy:true}),job('Light'),job('Join',{after:['A','B']})];
  const {ready}=pool.control(ctx,{op:'start',size:'large',jobs});
  assert.deepEqual(ready.map(j=>j.name),['A','Light']);
  pool.reserve(ctx,'run',ready);
  pool.launched('run',[{id:'native'},{success:true}]);
  assert.deepEqual(pool.control(ctx,{op:'status'}).ready,[]);
  pool.complete('native',true);
  assert.deepEqual(pool.control(ctx,{op:'accept',name:'A'}).ready.map(j=>j.name),['B']);
});

test('verification lead cannot request writers, recursion, secret grants or foreign dependencies',()=>{
  for (const leaf of [job('Write',{role:'builder'}),job('Again',{lead:true,role:'reviewer'}),job('Foreign',{after:['Other']}),job('Extra',{model:'unapproved'})]) {
    const {pool,ctx,control}=fixture();
    const {ready}=control('start',{size:'small',jobs:[job('Verify',{role:'reviewer',lead:true}),job('Other')]});
    pool.reserve(ctx,'test',[ready[0]]);pool.launched('test',[{id:'check'}]);
    pool.complete('check',true,ready[0].task.match(/AW_SPLIT \S+ /)[0]+JSON.stringify([leaf]));
    assert.throws(()=>control('accept',{name:'Verify'}));
    assert.deepEqual(control('status').ready.map(j=>j.name),['Other']);
  }
});
