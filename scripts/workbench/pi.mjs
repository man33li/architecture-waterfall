import fs from 'node:fs';
import { readAssigned,writeAssigned,readPrivate } from '../../builder/lane.mjs';
import { request,clean } from '../service.mjs';
import { rejectSecrets } from '../coordination.mjs';
import { reference } from '../../memory.mjs';
import { grant as testerGrant,BINDING } from '../../tester/grant.mjs';
import { policyFor } from '../../builder/project-policy.mjs';
import { workspace,schema,description,guidance } from './index.mjs';

export function registerWorkbench(pi,authorize) {
  const bindings=authorize && JSON.parse(process.env.PI_SUBAGENT_EXTENSION_BINDINGS ?? '{}');
  const binding=bindings?.['waterfall-work/1'];
  let closed=false;
  pi.on('session_shutdown',()=>{closed=true;});
  pi.on('session_start',()=>{closed=false;});
  if (authorize && !binding) return;
  function view(ctx,claim=false) {
    if (closed || !ctx.isProjectTrusted()) throw Error('Trusted project required');
    const cwd=fs.realpathSync(ctx.cwd);
    const role=binding?.role ?? 'main';
    if (binding && cwd!==binding.cwd) throw Error('Worker context changed');
    const root=binding?.root ?? cwd;
    const session=binding?.session ?? ctx.sessionManager.getSessionId();
    let lane,validate;
    if (role==='tester') {
      validate=()=>{
        const g=testerGrant(cwd);
        const w=JSON.parse(readPrivate(cwd,'aw-witness.json',16384));
        const current=request(root,'flow',{op:'status',run:w.run},w.state);
        if (bindings[BINDING]?.grantDigest!==g.grantDigest || g.source!==root || w.version!==g.version ||
            readPrivate(cwd,'dispatched',128)!==g.grantDigest || current.candidate!==w.candidate ||
            current.revision!==w.expectedRevision || !w.pending.some(i=>!current.passed.includes(i)))
          throw Error('No current application assignment');
      };
      validate();
    }
    if (role==='builder' || role==='complex-builder') {
      const g=authorize(ctx,claim);
      const dispatch=JSON.parse(readPrivate(g.dir,'dispatched',8192));
      if (g.source!==root || dispatch.session!==session) throw Error('Worker ownership changed');
      let permit;
      try { permit=JSON.parse(readPrivate(g.dir,'engineering.json',2048)); }
      catch(e) { if (e.code!=='ENOENT') throw e; }
      validate=()=>{
        authorize(ctx);
        if (g.policy?.startsWith('project-v1:')) {
          const record=policyFor(root);
          if (record?.status!=='approved' || g.policy!=='project-v1:'+record.generation) throw Error('Builder policy changed');
        }
      };
      validate();
      lane={files:g.files,write:g.write,commands:permit?.commands ?? [],generation:permit?.generation,create:g.create ?? [],cwd:g.cwd,dir:g.dir,
        read:file=>readAssigned(g,file),writeText:(file,text)=>writeAssigned(g,file,text)};
    }
    return workspace({root,host:'pi',role,session,swarm:data=>request(root,'swarm',data),reject:rejectSecrets,lane,validate});
  }
  pi.on('before_agent_start',event=>({systemPrompt:event.systemPrompt+'\n'+guidance}));
  pi.on('context_with_system',(event,ctx)=>{
    if (!pi.getActiveTools().includes('aw_work')) return;
    try { return reference(event.messages,view(ctx).brief()); } catch { /* Optional shared source observations. */ }
  });
  pi.registerTool({name:'aw_work',label:'Scoped engineering',description,parameters:schema,exposure:'model-only',executionMode:'sequential',
    async execute(_id,args,signal,_update,ctx) {
      try {
        const result=await view(ctx,true).execute(args,signal);
        return {content:[{type:'text',text:JSON.stringify(result)}],isError:result.passed===false};
      } catch(e) {return {content:[{type:'text',text:e.code ? 'Scoped operation unavailable' : clean(e.message,320)}],isError:true};}
    }});
}
