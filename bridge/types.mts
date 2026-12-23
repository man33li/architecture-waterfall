import {createWaterfall, type Inspect, type Worker} from '../scripts/capabilities.mjs';

declare const call: Inspect;
const aw = createWaterfall(call);
const {memory, verification} = await aw.inspect({include:['memory','verification'],query:'alarm'});
const facts: string[] = memory.notes.map(n => n.fact);
const manual: string[] | undefined = verification?.remaining.filter(c => c.manual).map(c => c.outcome);
const owners: Worker[] | null = await aw.workers.status();
const recent = await aw.inspect({include:['plans']});
// @ts-expect-error A result does not implicitly include project memory.
recent.memory.notes;
// @ts-expect-error Queries require the memory projection.
await aw.inspect({include:['workers'],query:'alarm'});
// @ts-expect-error A caller cannot select another project's worker session.
await aw.inspect({include:['workers'],session:'elsewhere'});
// @ts-expect-error Worker state is not known when the host supplies no binding.
owners.map(w => w.drift);
// @ts-expect-error No general-purpose command or receipt submission surface.
await aw.inspect({include:['flow']});
