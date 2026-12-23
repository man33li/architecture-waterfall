export interface Note {
  key: string; fact: string; why: string; revisit: string; files: string[];
}
export interface Worker {
  worker: string; read: string[]; write: string[]; uses: string[]; defines: string[]; drift: string[];
}
export interface Verification {
  run: string; revision: number; phase: 'Plan' | 'Build' | 'Verify' | 'Proven'; next: string;
  blocked: string | null; passed: number[];
  remaining: {criterion: number; outcome: string; manual: boolean}[];
}
export interface Views {
  memory: {notes: Note[]; stale: string[]; truncated: boolean};
  workers: Worker[] | null;
  verification: Verification | null;
  plans: {run: string; goal: string; phase: string}[];
}
export type Section = keyof Views;
export type Selection = readonly [Section, ...Section[]];
export type Request<S extends Selection = Selection> = {
  include: S; query?: 'memory' extends S[number] ? string : never;
};
export type Inspect = <const S extends Selection>(args: Request<S>) => Promise<Pick<Views, S[number]>>;
export interface Waterfall {
  inspect: Inspect;
  recall(query?: string): Promise<Views['memory']>;
  workers: {status(): Promise<Views['workers']>};
  verification: {status(): Promise<Views['verification']>};
  plans(): Promise<Views['plans']>;
}
export const sections: readonly Section[];
export const inspectDescription: string;
export const inputSchema: {type: 'object'; properties: Record<string, object>; required: string[]; additionalProperties: false};
export const outputSchema: typeof inputSchema;
export function inspectArgs(args: unknown): Request;
export function createWaterfall(call: Inspect): Waterfall;
