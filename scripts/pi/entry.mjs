import fs from 'node:fs';
import workflow from './workflow.mjs';
import { explicitPolicy, pausedFor } from './builder/project-policy.mjs';
import { projectMode, registerTrust, workspaceGuard } from './factory/workbench/trust.mjs';

const selection = ctx => ctx.sessionManager.getBranch().findLast(e => e.type==='custom' && e.customType==='aw.product.v1')?.data;

export default function waterfall(pi) {
  if (process.env.PI_SUBAGENT_CHILD==='1') return;
  let root, inactive=[];
  const tools=new Set(), startup=[], shutdown=[];
  const active=ctx=>Boolean(root && ctx.isProjectTrusted() && fs.realpathSync(ctx.cwd)===root);
  async function stop(event,ctx) {
    if (!root) return;
    root=undefined;
    for (const handler of shutdown) await handler(event,ctx);
  }
  async function start(event,ctx) {
    const cwd=fs.realpathSync(ctx.cwd);
    let selected=false;
    try { selected=ctx.isProjectTrusted() && projectMode(cwd,'pi',Boolean(selection(ctx)?.id)); }
    catch { if (ctx.hasUI) ctx.ui.notify('Waterfall inactive: check the saved workspace policy.','warning'); }
    if (root && (cwd!==root || !selected)) await stop({type:'session_shutdown'},ctx);
    if (!selected) {
      const names=pi.getActiveTools();
      const remove=names.filter(name=>tools.has(name));
      if (remove.length) {
        inactive=remove;
        pi.setActiveTools(names.filter(name=>!tools.has(name)));
      }
      return;
    }
    if (root && event.type==='session_tree') return;
    root=cwd;
    if (inactive.length) {
      pi.setActiveTools([...new Set([...pi.getActiveTools(),...inactive])]);
      inactive=[];
    }
    for (const handler of startup) await handler(event,ctx);
  }
  pi.on('session_start',start);
  pi.on('session_tree',start);
  pi.on('session_shutdown',stop);
  pi.on('tool_call',(event,ctx)=>{
    if (!active(ctx) && tools.has(event.toolName)) return {block:true,reason:'Waterfall is inactive'};
    return workspaceGuard(ctx,'pi',event,Boolean(root));
  });
  registerTrust(pi,{host:'pi',enabled:ctx=>ctx.isProjectTrusted(),held:ctx=>selection(ctx)?.held===true,
    activate:async ctx=>{ if (!active(ctx)) await start({type:'session_start',reason:'startup'},ctx); },
    prior:ctx=>{
      const cwd=fs.realpathSync(ctx.cwd), record=explicitPolicy(cwd);
      const restricted=Boolean(record || pausedFor(cwd) || process.env.PI_WORKFLOW_BUILDER_POLICY ||
        ctx.sessionManager.getBranch().findLast(e=>e.type==='custom' && e.customType==='lean-workflow.builders.v1')?.data?.enabled===false);
      return {restricted,builders:record?.status==='approved' ? record : undefined,generation:record?.generation};
    }});

  // Pi discovers commands and tools before it supplies the selected session. Keep the
  // native extension's startup, child ceiling, prompts and tool calls behind one switch.
  const project=Object.create(pi);
  project.on=(name,handler)=>{
    if (name==='session_start') return startup.push(handler);
    if (name==='session_shutdown') return shutdown.push(handler);
    return pi.on(name,(event,ctx)=>{ if (active(ctx)) return handler(event,ctx); });
  };
  project.events=Object.create(pi.events);
  project.events.on=(name,handler)=>pi.events.on(name,event=>{ if (root) return handler(event); });
  project.registerCommand=(name,command)=>pi.registerCommand(name,{...command,handler(args,ctx){
    if (active(ctx)) return command.handler(args,ctx);
    ctx.ui.notify('Waterfall is inactive. Use /aw-enable for project work.');
  }});
  project.registerTool=tool=>{
    tools.add(tool.name);
    pi.registerTool({...tool,execute(id,args,signal,update,ctx){
      if (active(ctx)) return tool.execute(id,args,signal,update,ctx);
      return {isError:true,content:[{type:'text',text:'Waterfall is inactive'}]};
    }});
  };
  workflow(project);
}
