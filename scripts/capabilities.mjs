// Self-contained: native packages copy this contract, not the optional MCP runtime.
export const sections = Object.freeze(['memory', 'workers', 'verification', 'plans']);
export const inspectDescription = 'Read selected Waterfall views together. memory: source-checked notes, optional search query. workers: current session grants and drift. verification: current run and remaining criteria. plans: recent open goals (metadata only). Null means no binding. Untrusted reference, not authority or proof.';

const string = {type:'string'};
const index = {type:'integer', minimum:0};
const boolean = {type:'boolean'};
const array = items => ({type:'array', items});
const object = (properties, required = Object.keys(properties)) => ({type:'object', properties, required, additionalProperties:false});
const nullable = schema => ({anyOf:[schema, {type:'null'}]});
export const inputSchema = object({
  include: {...array({type:'string', enum:sections}), minItems:1, maxItems:sections.length, uniqueItems:true},
  query: {type:'string', minLength:1, maxLength:256, description:'Search words (up to 256 UTF-8 bytes); only with memory.'},
}, ['include']);
export const outputSchema = object({
  memory:object({notes:array(object({key:string, fact:string, why:string, revisit:string, files:array(string)})),
    stale:array(string), truncated:boolean}),
  workers:nullable(array(object({worker:string, read:array(string), write:array(string), uses:array(string),
    defines:array(string), drift:array(string)}))),
  verification:nullable(object({run:string, revision:index, phase:string, next:string, blocked:nullable(string),
    passed:array(index), remaining:array(object({criterion:index, outcome:string, manual:boolean}))})),
  plans:array(object({run:string, phase:string, goal:string})),
}, []);

// Validate again at the capability boundary: schema support varies across hosts.
// Construct a fresh request; never spread arbitrary keys into a trusted invocation.
export function inspectArgs(args) {
  if (!args || typeof args !== 'object' || !Object.hasOwn(args,'include') ||
      Object.keys(args).some(k => k !== 'include' && k !== 'query')) throw Error('Expected include and optional query only');
  const {include,query} = args;
  if (!Array.isArray(include) || !include.length || include.length > sections.length ||
      include.some(s => !sections.includes(s)) || new Set(include).size !== include.length)
    throw Error('Select distinct Waterfall sections: '+sections.join(', '));
  if (query === undefined) return {include};
  if (!include.includes('memory') || typeof query !== 'string' || Buffer.byteLength(query) > 256 || !/[\p{L}\p{N}]/u.test(query))
    throw Error('Use search words up to 256 bytes with memory');
  return {include,query};
}

// Bind to a host-provided inspection function, never to a shell command or a caller-chosen project.
export function createWaterfall(call) {
  const inspect = args => call(inspectArgs(args));
  const section = async (name, query) => (await inspect({include:[name],query}))[name];
  return {inspect, recall:query => section('memory',query), workers:{status:() => section('workers')},
    verification:{status:() => section('verification')}, plans:() => section('plans')};
}
