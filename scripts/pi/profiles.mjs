import fs from 'node:fs';
import path from 'node:path';
import { piRoles } from './roles.mjs';

const [source,destination]=process.argv.slice(2);
if (!source || !destination) throw Error('Usage: node profiles.mjs EXISTING_AGENT_DIR NEW_DIRECTORY');
const profiles=[];
for (const [name,role] of Object.entries(piRoles)) {
  const file=name+'.md';
  const text=fs.readFileSync(path.join(source,file),'utf8');
  const tools=/^tools: ([\w, -]+)$/m.exec(text);
  if (!tools || !text.startsWith('---\n') || tools.index>text.indexOf('\n---\n') || !text.includes('\nname: '+name+'\n'))
    throw Error('Review native profile before migration: '+file);
  const allowed=role==='tester' ? ['tester_ui'] : role.endsWith('builder') ? ['builder_read','builder_write','builder_test'] : ['read','grep','find','ls','recall'];
  const current=tools[1].split(',').map(t=>t.trim());
  if (current.some(t=>t!=='aw_work' && !allowed.includes(t))) throw Error('Unexpected profile privileges: '+file);
  profiles.push([file,current.includes('aw_work') ? text : text.replace(tools[0],tools[0]+', aw_work')]);
}
fs.mkdirSync(destination,{mode:0o700});
for (const [file,text] of profiles) fs.writeFileSync(path.join(destination,file),text,{mode:0o600,flag:'wx'});
