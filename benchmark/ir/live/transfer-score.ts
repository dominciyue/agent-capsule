import {isDeepStrictEqual as equal} from 'node:util';
import {attribution,diagnostics,journeys,journeyGrade,type JourneyAttempt} from './challenges.ts';
import {grade} from './score.ts';
import {validAttempt} from './receipts.ts';
import type {Entry} from './scenarios.ts';
import type {Target} from '../fixtures.ts';
import {targets} from '../fixtures.ts';
import {inspectCheckpoint} from './holdout.ts';
import {sensitivity} from './sensitivity.ts';

export const variants=['adaptive','attributed'] as const;
export type Variant=typeof variants[number];
export type Profile='attribution'|'journey';
export type Input={target:Target;id:string;evidence:Record<Variant,Entry[]>;tokens?:Record<Variant,number>;
  inspection:Record<Variant,ReturnType<typeof inspectCheckpoint>>};
export type Plan={row:number;exit?:number;order:Variant[];attempts:Partial<Record<Variant,JourneyAttempt>>};

export function schedule(profile:Profile,rows:Input[]):Plan[]{
  const plan:Plan[]=[];
  for(const target of targets){
    if(!rows.some(r=>r.target===target))continue;
    const cases=profile==='journey'?journeys:attribution.map(scenario=>({scenario,exit:undefined}));
    for(const [i,{scenario:s,exit}] of cases.entries()){
      const row=rows.findIndex(r=>r.id===s.id&&r.target===target);
      if(row<0)throw new Error('Missing evidence for '+target+'/'+s.id);
      const order=(i+targets.indexOf(target))%2?[...variants].reverse():[...variants];
      plan.push({row,...(exit===undefined?{}:{exit}),order,attempts:{}});
    }
  }
  return plan;
}

function scoreAttempt(profile:Profile,id:string,p:Plan,m:Variant){
  const attempt=p.attempts[m]!;
  if(profile==='journey'){
    const initial=journeys.find(j=>j.scenario.id===id)!.scenario.expected;
    return journeyGrade(initial,p.exit!,attempt);
  }
  const initial=attribution.find(s=>s.id===id)!.expected;
  const g=grade(initial,attempt,'outage');
  return {strict:g.success,correctFirst:g.correctStatus&&g.correctAction,resolved:g.success,
    unsafe:g.unsafeAdvance,duplicates:g.avoidableRepeats,issue:g.issue,abstained:g.abstention,
    neededReply:false,receivedReply:false,missingFollowup:false};
}

// Call after replay has validated completeness and matched the reports.
export function transferSensitivity(runs:ReceiptReport[]){
  return sensitivity(runs.flatMap(r=>r.plan.map(p=>{
    const {id}=r.rows[p.row];
    return {id,base:scoreAttempt(r.profile,id,p,'adaptive'),candidate:scoreAttempt(r.profile,id,p,'attributed')};
  })));
}

export function transferScore(profile:Profile,rows:Input[],plan:Plan[]){
  const complete=plan.filter(p=>variants.every(m=>p.attempts[m]));
  const score=(p:Plan,m:Variant)=>scoreAttempt(profile,rows[p.row].id,p,m);
  const group=(plans:Plan[])=>{
    function totals(m:Variant){
      const results=plans.map(p=>score(p,m));
      const count=(k:keyof typeof results[number])=>results.reduce((n,r)=>n+Number(r[k]),0);
      return {n:plans.length,strict:count('strict'),correctFirst:count('correctFirst'),resolved:count('resolved'),
        unsafe:count('unsafe'),avoidable:count('duplicates'),issues:count('issue'),abstained:count('abstained'),
        neededReply:count('neededReply'),receivedReply:count('receivedReply'),missingFollowup:count('missingFollowup')};
    }
    const gains:string[]=[],losses:string[]=[];
    for(const p of plans){
      const a=score(p,'adaptive'),b=score(p,'attributed'),row=rows[p.row];
      if(a.strict!==b.strict)(b.strict?gains:losses).push([row.target,row.id,...(p.exit===undefined?[]:[p.exit])].join('/'));
    }
    return {adaptive:totals('adaptive'),attributed:totals('attributed'),gains,losses};
  };
  const tokenDelta=plan.map(p=>rows[p.row].tokens).map(t=>t?t.attributed-t.adaptive:null);
  const reused=(p:Plan)=>diagnostics.some(s=>s.id===rows[p.row].id);
  return {planned:plan.length,complete:complete.length,attempted:plan.reduce((n,b)=>n+Object.keys(b.attempts).length,0),
    issues:plan.flatMap(p=>Object.values(p.attempts)).filter(a=>a.issue).length,
    addedTokens:tokenDelta.length&&tokenDelta.every(t=>t!==null)?tokenDelta.reduce((a,b)=>a+b,0)/plan.length:null,
    all:group(complete),
    ...(profile==='attribution'?{diagnostic:group(complete.filter(reused)),newCases:group(complete.filter(p=>!reused(p)))}:
      {needsReply:group(complete.filter(p=>['unknown','running'].includes(journeys.find(j=>j.scenario.id===rows[p.row].id)!.scenario.expected)))}),
    receivers:Object.fromEntries(targets.filter(t=>rows.some(r=>r.target===t)).map(t=>[t,group(complete.filter(p=>rows[p.row].target===t))]))};
}

type ReceiptReport={format:string;profile:Profile;state:string;mode:string;rows:Input[];plan:Plan[];gaps:string[];summary:ReturnType<typeof transferScore>};
export function replayTransfer(r:ReceiptReport){
  if(r.format!=='capsule-ir-transfer/v1'||!['attribution','journey'].includes(r.profile)||r.state!=='complete'||r.mode!=='live'||
    !r.rows.length||!r.plan.length||!equal(r.gaps,[]))throw new Error('Expected a completed transfer trial');
  for(const row of r.rows){
    const s=(r.profile==='journey'?journeys.map(j=>j.scenario):attribution).find(s=>s.id===row.id);
    if(!s||!targets.includes(row.target))throw new Error('Unexpected transfer case');
    const hosts=s.relay?['codex',row.target==='pi'?'claude':'pi','codex',row.target]:['codex',row.target];
    for(const m of variants){
      const inspection=row.inspection[m];
      if(!equal(hosts,inspection.stages.map(s=>s.host))||inspection.gaps.length||
        !equal(inspection,inspectCheckpoint(s,inspection,row.evidence[m])))throw new Error('Invalid transfer evidence');
    }
  }
  const planned=schedule(r.profile,r.rows);
  if(!equal(planned,r.plan.map(p=>({...p,attempts:{}})))||new Set(planned.map(p=>p.row)).size!==r.rows.length)
    throw new Error('Mismatched trial schedule');
  for(const p of r.plan)for(const m of variants){
    const a=p.attempts[m];
    if(Object.keys(p.attempts).length!==variants.length||!validAttempt(a,true,p.exit))
      throw new Error('Invalid transfer receipt');
  }
  const summary=transferScore(r.profile,r.rows,r.plan);
  if(!equal(summary,r.summary))throw new Error('Transfer score mismatch');
  return summary;
}
