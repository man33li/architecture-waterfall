import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {parseArgs} from 'node:util';
import {inspectArgs} from '../scripts/capabilities.mjs';

// Project and bindings come from operator configuration, never a tool request.
export function configuration() {
  const string = {type:'string'};
  const {values} = parseArgs({options:{project:string, binary:string, run:string, session:string,
    code:{type:'boolean'}, print:string}});
  for (const key of ['project','binary']) {
    if (!values[key] || !path.isAbsolute(values[key])) throw Error(`Supply --${key} with an absolute path`);
    values[key] = fs.realpathSync(values[key]);
  }
  const {project,binary} = values;
  if (project === path.parse(project).root || !fs.statSync(project).isDirectory() ||
      [binary,import.meta.filename].some(p => p.startsWith(project+path.sep)))
    throw Error('Keep the trusted bridge and helper outside the project');
  if (!fs.statSync(binary).isFile()) throw Error('Expected a regular aw executable');
  fs.accessSync(binary, fs.constants.X_OK);
  for (const id of [values.run,values.session]) {
    if (id !== undefined && (!/^[a-zA-Z0-9_.-]{1,96}$/.test(id) || id === '.' || id === '..'))
      throw Error('Invalid product or session identifier');
  }
  return values;
}

export function snippet(server, {project,binary,run,session,code,print}) {
  const command = process.execPath;
  const args = [server,'--project',project,'--binary',binary];
  if (run) args.push('--run',run);
  if (session) args.push('--session',session);
  if (code) args.push('--code');
  switch (print) {
    case 'prime-agent': case 'claude':
      return JSON.stringify({mcpServers:{waterfall:{type:'stdio',command,args}}},null,2);
    case 'opencode':
      return JSON.stringify({mcp:{servers:{waterfall:{type:'local',command:[command,...args]}}}},null,2);
    case 'codex':
      return `[mcp_servers.waterfall]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}`;
    default: throw Error('Use --print prime-agent, claude, opencode or codex');
  }
}

const secret = /BEGIN [A-Z ]*PRIVATE KEY|(?:password|api[_ -]?key|access[_ -]?token|client[_ -]?secret)["']?\s*[:=]|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})/i;
export function bind({project,binary,run,session}) {
  const identity = fs.statSync(project,{bigint:true});
  const env = {HOME:process.env.HOME,XDG_STATE_HOME:process.env.XDG_STATE_HOME,LC_ALL:'C.UTF-8'};
  let running = 0;
  return async function inspect(args, signal) {
    signal.throwIfAborted();
    const request = inspectArgs(args);
    const now = fs.lstatSync(project,{bigint:true,throwIfNoEntry:false});
    if (!now || identity.dev !== now.dev || identity.ino !== now.ino || fs.realpathSync(project) !== project)
      throw Error('Project changed; review its binding');
    if (running >= 8) throw Error('Too many concurrent inspections');
    running++;
    try {
      return await new Promise((resolve,reject) => {
        const child = execFile(binary,['--root',project,'inspect'],
          {cwd:'/',env,signal,timeout:3500,maxBuffer:2*1024*1024,encoding:'utf8'}, (error,stdout) => {
            if (error) return reject(Error('Inspection failed; check the helper and project state'));
            if (secret.test(stdout)) return reject(Error('Sensitive result withheld'));
            try { resolve(JSON.parse(stdout)); } catch { reject(Error('Invalid inspection response')); }
          });
        child.stdin.on('error', () => reject(Error('Inspection input failed')));
        child.stdin.end(JSON.stringify({...request,run,session}));
      });
    } finally { running--; }
  };
}
