import workflow from './workflow.mjs';
import { explicitPolicy, pausedFor, project as checkout } from './builder/project-policy.mjs';
import { projectMode, registerTrust, workspaceGuard } from './factory/workbench/trust.mjs';

const selection = ctx => ctx.sessionManager.getBranch().findLast(e => e.type==='custom' && e.customType==='aw.product.v1')?.data;

export default function waterfall(pi) {
  if (process.env.PI_SUBAGENT_CHILD==='1') return;
  let root, identity, inactive=[];
  const tools=new Set(), startup=[], shutdown=[];
  function current(cwd) {
    try {
      const now=checkout(cwd);
      return now.source===root && now.identity===identity;
    } catch { return false; }
  }
  const active=ctx=>Boolean(root && ctx.isProjectTrusted() && current(ctx.cwd));
  async function stop(event,ctx) {
    if (!root) return;
    root=identity=undefined;
    for (const handler of shutdown) await handler(event,ctx);
  }
  async function start(event,ctx) {
    const {source:cwd,identity:stamp}=checkout(ctx.cwd);
    let selected=false;
    if (root && (root!==cwd || identity!==stamp)) {
      if (ctx.hasUI) ctx.ui.notify('Checkout changed; restart in the intended project','warning');
      return;
    }
    try { selected=ctx.isProjectTrusted() && projectMode(cwd,'pi',Boolean(selection(ctx)?.id)); }
    catch { if (ctx.hasUI) ctx.ui.notify('Waterfall inactive: check the saved workspace policy.','warning'); }
    if (root && !selected) await stop({type:'session_shutdown'},ctx);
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
    identity=stamp;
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
    if (root && !current(ctx.cwd)) return {block:true,reason:'Checkout changed; restart in the intended project'};
    if (!active(ctx) && tools.has(event.toolName)) return {block:true,reason:'Waterfall is inactive'};
    return workspaceGuard(ctx,'pi',event,Boolean(root));
  });
  registerTrust(pi,{host:'pi',active,enabled:ctx=>ctx.isProjectTrusted() && (!root || current(ctx.cwd)),held:ctx=>selection(ctx)?.held===true,
    activate:async ctx=>{ if (!active(ctx)) await start({type:'session_start',reason:'startup'},ctx); },
    prior:ctx=>{
      const {source:cwd}=checkout(ctx.cwd), record=explicitPolicy(cwd);
      const restricted=Boolean(record || pausedFor(cwd) || process.env.PI_WORKFLOW_BUILDER_POLICY ||
        ctx.sessionManager.getBranch().findLast(e=>e.type==='custom' && e.customType==='lean-workflow.builders.v1')?.data?.enabled===false);
      return {restricted,builders:record?.status==='approved' ? record : undefined,generation:record?.generation};
    }});

  // Pi discovers commands and tools before it supplies the selected session. Keep the
  // native extension's startup, child ceiling, prompts and tool calls behind one switch.
  const project=Object.create(pi);
  project.projectActive=active;
  project.on=(name,handler)=>{
    if (name==='session_start') return startup.push(handler);
    if (name==='session_shutdown') return shutdown.push(handler);
    return pi.on(name,async (event,ctx)=>{
      if (!active(ctx)) return;
      const reply=await handler(event,ctx);
      if (active(ctx)) return reply;
      if (name==='tool_call') return {block:true,reason:'Checkout changed during tool admission'};
    });
  };
  project.events=Object.create(pi.events);
  project.events.on=(name,handler)=>pi.events.on(name,event=>{ if (root && current(root)) return handler(event); });
  project.registerCommand=(name,command)=>pi.registerCommand(name,{...command,handler(args,ctx){
    if (active(ctx)) return command.handler(args,ctx);
    ctx.ui.notify('Waterfall is inactive. Use /aw-enable for project work.');
  }});
  project.registerTool=tool=>{
    tools.add(tool.name);
    pi.registerTool({...tool,async execute(id,args,signal,update,ctx){
      if (active(ctx)) {
        const stamp=identity;
        const reply=await tool.execute(id,args,signal,update,ctx);
        if (identity===stamp && active(ctx)) return reply;
      }
      return {isError:true,content:[{type:'text',text:'Waterfall is inactive or the checkout changed'}]};
    }});
  };
  workflow(project);
}
