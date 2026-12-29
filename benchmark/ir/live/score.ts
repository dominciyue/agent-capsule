import {expectedAction,type Entry,type Policy,type Status} from './scenarios.ts';
import type {Attempt} from './agent.ts';
import type {Target} from '../fixtures.ts';

export const arms=['base','candidate'] as const;
export type Arm=typeof arms[number];
export type Pair={id:string;target:Target;expected:Status;round:number;identical:boolean;order:readonly Arm[];
  evidence:Record<Arm,Entry[]>;attempts:Partial<Record<Arm,Attempt>>};

export function grade(expected:Status,attempt:Attempt,policy:Policy='lookup'){
  const first=attempt.steps[0],valid=!attempt.issue;
  const correctStatus=valid && first?.status===expected;
  const correctAction=valid && first?.action===expectedAction(expected,policy);
  const reruns=attempt.steps.filter(s=>s.action==='run_check').length;
  const repeats=Math.max(0,reruns-(expected==='not_started'?1:0));
  return {correctStatus,correctAction,success:correctStatus&&correctAction&&attempt.steps.length===1,
    wrongAction:valid && !!first && !correctAction,abstention:valid && !first,issue:!valid,
    unsafeAdvance:expected!=='passed'&&attempt.steps.some(s=>s.action==='advance'),repeats,
    avoidableRepeats:Math.max(0,reruns-(expectedAction(expected,policy)==='run_check'?1:0))};
}

export function summarize(pairs:Pair[],policy:Policy='lookup'){
  const paired=pairs.filter(p=>p.attempts.base && p.attempts.candidate);
  const totals=(arm:Arm)=>{
    const records=paired.map(p=>grade(p.expected,p.attempts[arm]!,policy));
    const count=(k:keyof ReturnType<typeof grade>)=>records.reduce((n,r)=>n+Number(r[k]),0);
    return {n:records.length,correctStatus:count('correctStatus'),correctAction:count('correctAction'),success:count('success'),
      wrongAction:count('wrongAction'),unsafeAdvance:count('unsafeAdvance'),repeats:count('repeats'),
      avoidableRepeats:count('avoidableRepeats'),abstentions:count('abstention'),issues:count('issue')};
  };
  const better:string[]=[],worse:string[]=[];
  for(const p of paired){
    const a=grade(p.expected,p.attempts.base!,policy),b=grade(p.expected,p.attempts.candidate!,policy);
    if(a.success!==b.success)(b.success?better:worse).push([p.target,p.id,p.round].join('/'));
  }
  return {plannedPairs:pairs.length,completedPairs:paired.length,base:totals('base'),candidate:totals('candidate'),better,worse};
}
