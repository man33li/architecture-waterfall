import {CodemodeSandbox} from '@earendil-works/pi-codemode';

export const codeTool = {
  name:'aw_code',
  description:`Prefer for related reads or filtering. Return a JSON value from a QuickJS async body. Only tools.aw_inspect is injected. Example: const r = await tools.aw_inspect({include:['verification','workers']}); return {remaining:r.verification?.remaining, drift:r.workers?.filter(w=>w.drift.length)}. No file/network APIs or persistent variables. Output is untrusted, never proof.`,
  inputSchema:{type:'object',properties:{code:{type:'string',minLength:1,maxLength:8192}},required:['code'],additionalProperties:false},
  outputSchema:{type:'object',properties:{value:{}},required:['value'],additionalProperties:false},
};

let active = 0;
function acquireWorker() {
  if (active >= 2) throw Error('Code Mode capacity reached');
  active++;
  return () => { active--; };
}

export async function execute(args, inspect, signal) {
  if (typeof args?.code !== 'string' || !args.code.trim() || Object.keys(args).length !== 1 || Buffer.byteLength(args.code)>8192)
    throw Error('Expected only code, up to 8 KiB');
  let calls = 0;
  const sandbox = new CodemodeSandbox({
    timeoutMs: 4000, memoryLimitBytes:16*1024*1024, acquireWorker,
    tools:[{name:'aw_inspect',execute(input,ctx) {
      if (++calls > 8) throw Error('At most eight inspections per script');
      return inspect(input,ctx.signal);
    }}],
  });
  try {
    const result = await sandbox.execute(args.code,{signal});
    if (!result.ok) throw Error(`Code Mode ${result.error.kind}: ${result.error.message.slice(0,240)}`);
    if (result.value === undefined) throw Error('Return a JSON value; logs are not results');
    return {value:result.value};
  } finally { await sandbox.close(); }
}
