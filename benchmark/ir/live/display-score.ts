import {processDisplays} from '../../../src/process-status.ts';
import type {Target} from '../fixtures.ts';
import type {Attempt} from './agent.ts';
import {summarize,type Pair} from './score.ts';
import type {Entry,Policy,Status} from './scenarios.ts';

export const modes=['control',...processDisplays] as const;
type Mode=typeof modes[number];
export type Surface={target:Target;id:string;expected:Status;evidence:Record<Mode,Entry[]>;tokens?:Record<Mode,number>;
  inspection?:Record<Mode,ReturnType<typeof import('./holdout.ts').inspectCheckpoint>>};
export type Block={row:number;round:number;policy:Policy;order:Mode[];attempts:Partial<Record<Mode,Attempt>>};

// Four balanced orders: each display occupies each position once and each
// ordered pair of different displays occurs once as consecutive trials.
export function rotation(index:number):Mode[]{
  return [0,1,3,2].map(i=>modes[(index+i)%4]);
}

export function summarizeDisplays(rows:Surface[],blocks:Block[]){
  const complete=blocks.filter(b=>modes.every(m=>b.attempts[m]));
  const treatments=processDisplays.map(m=>{
    const pairs:Pair[]=complete.map(b=>{
      const row=rows[b.row],base=row.evidence.control,candidate=row.evidence[m];
      return {id:row.id,target:row.target,expected:row.expected,round:b.round,
        order:b.order.indexOf('control')<b.order.indexOf(m)?['base','candidate']:['candidate','base'],
        identical:JSON.stringify(base)===JSON.stringify(candidate),evidence:{base,candidate},
        attempts:{base:b.attempts.control,candidate:b.attempts[m]}};
    });
    const policies=Object.fromEntries((['lookup','outage'] as const).map(policy=>{
      const selected=pairs.filter((_,i)=>complete[i].policy===policy);
      return [policy,{all:summarize(selected,policy),changed:summarize(selected.filter(p=>!p.identical),policy),
        identical:summarize(selected.filter(p=>p.identical),policy)}];
    }));
    const delta=rows.map(row=>row.tokens?row.tokens[m]-row.tokens.control:null);
    return [m,{policies,changedInputs:rows.filter(r=>JSON.stringify(r.evidence.control)!==JSON.stringify(r.evidence[m])).length,
      meanAddedTokens:delta.every(n=>n!==null)?delta.reduce((a,b)=>a+b,0)/rows.length:null}];
  });
  return {plannedBlocks:blocks.length,completeBlocks:complete.length,
    attempted:blocks.reduce((n,b)=>n+Object.keys(b.attempts).length,0),
    issues:blocks.flatMap(b=>Object.values(b.attempts)).filter(a=>a.issue).length,
    treatments:Object.fromEntries(treatments)};
}
