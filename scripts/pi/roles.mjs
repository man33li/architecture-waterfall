import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';

export const piRoles = Object.freeze({astra:'architect',luna:'scout',terra:'researcher',sol:'reviewer',
  'workflow-builder':'builder','workflow-complex-builder':'complex-builder',
  'workflow-tester':'tester','workflow-critic':'critic'});
const profiles = Object.fromEntries(Object.entries(piRoles).map(([agent,role])=>[role,agent]));

// Managed Pi supplies the extension's peers, not the project's node_modules.
let preflight;
function loadPreflight() {
  const home = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi/agent');
  const req = createRequire(path.join(home,'npm/package.json'));
  const install = process.env.PI_MANAGED_INSTALL_ROOT || path.join(os.userInfo().homedir,'.pi/agent/install');
  const release = path.join(install,'releases','1.11.0');
  const sdk = createRequire(path.join(release,'package.json'));
  const {createJiti} = sdk('jiti');
  const peers = ['pi-coding-agent','pi-agent-core','pi-ai','pi-tui'];
  const alias = {typebox:sdk.resolve('typebox')};
  for (const peer of peers) {
    const name = '@earendil-works/'+peer;
    alias[name] = path.join(release,'node_modules',name,'dist/index.js');
  }
  return createJiti(import.meta.url,{alias}).import(req.resolve('pi-subagents/preflight'));
}

export async function checkPreflight() {
  const api = await (preflight ??= loadPreflight());
  if (typeof api.resolveSubagentLaunchContract!=='function') throw Error('Missing pi-subagents preflight API');
  return api;
}

export async function resolveProfile(pi,ctx,role,optional) {
  const {resolveSubagentLaunchContract} = await checkPreflight();
  const availableModels = ctx.modelRegistry.getAvailable();
  const result = await resolveSubagentLaunchContract({
    agent:profiles[role], agentScope:'user', cwd:ctx.cwd, context:'fresh', artifacts:false, projectTrusted:ctx.isProjectTrusted(),
    parentSessionId:ctx.sessionManager.getSessionId(), parentModel:ctx.model, runtimeSnapshotHost:pi,
    availableModels, knownProviders:()=>ctx.modelRegistry.getAll().map(model=>model.provider),
  });
  if (!result.ok) {
    if (optional || result.code==='missing_agent') return;
    throw Error(result.message);
  }
  const selector = result.contract.model;
  if (!selector) return;
  const match = availableModels.find(m=>`${m.provider}/${m.id}`===selector) ??
    availableModels.find(m=>`${m.provider}/${m.id}`===selector.replace(/:(off|minimal|low|medium|high|xhigh|max)$/,''));
  if (match) return {id:match.id,selector};
}
