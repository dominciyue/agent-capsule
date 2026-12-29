import {execFileSync} from 'node:child_process';
import {isDeepStrictEqual as equal} from 'node:util';
import {current} from '../product.ts';
import {journeys,journeyGrade} from './challenges.ts';
import {replayTransfer,transferSensitivity,variants,type Variant} from './transfer-score.ts';

type Trial=Parameters<typeof replayTransfer>[0]&{
  started:string;model:string;effort:string;agent:string;clients:Record<string,string>;evaluator:string;tokenizer?:unknown;
  environment:{revision:string;dirty:boolean;sources:string;workers:string;pins:string;suite:string;platform:string;arch:string;bun:string};
};

// Re-score with one implementation. When the report writer has changed,
// verify the actual probe, prompts, private replies and CLI invocation in Git.
function sameProtocol(a:Trial,b:Trial){
  if(a.evaluator===b.evaluator)return true;
  const refs=[a.environment.revision,b.environment.revision];
  if(refs[0]===refs[1]||!refs.every(s=>/^[a-f0-9]{40}$/.test(s)))return false;
  const paths=['agent.ts','workflow.mjs','scenarios.ts','challenges.ts','holdout.ts','probe.ts','wire.ts','run.ts','transfer.ts','token-count.ts'];
  try{
    execFileSync('git',['-C',current,'diff','--no-ext-diff','--no-textconv','--quiet',...refs,'--',
      ...paths.map(p=>'benchmark/ir/live/'+p),'benchmark/ir/fixtures.ts','benchmark/native-coding/messages-provider.ts'],{stdio:'ignore'});
    return true;
  }catch{return false;}
}

function signature(r:Trial){
  if(r.profile!=='journey'||r.environment.dirty!==false||!r.evaluator||!r.agent||!r.effort||!r.model||
    !Number.isFinite(Date.parse(r.started))||r.rows.some(row=>!r.clients[row.target])||replayTransfer(r).issues)
    throw new Error('Expected an independent clean journey run without infrastructure failures');
  const {revision,...environment}=r.environment;
  if(!revision||!environment.sources||!environment.workers||!environment.pins)throw new Error('Missing product provenance');
  return {environment,agent:r.agent,effort:r.effort,clients:r.clients,tokenizer:r.tokenizer,rows:r.rows,
    plan:r.plan.map(({attempts,...p})=>p)};
}

export function reviewJourneys(runs:Trial[]){
  if(runs.length<2)throw new Error('Supply at least two completed journey reports');
  const ref=runs[0],expected=signature(ref),seen=new Set<string>();
  for(const [i,r] of runs.entries()){
    if(i&&(!equal(expected,signature(r))||!sameProtocol(ref,r)))throw new Error('Incompatible journey histories, protocol or execution environment');
    const key=r.model+'/'+r.started;
    if(seen.has(key))throw new Error('Duplicate journey run');
    seen.add(key);
  }
  const conditions=ref.plan.map(p=>{
    const row=ref.rows[p.row],scenario=journeys.find(j=>j.scenario.id===row.id)!.scenario;
    return {name:[row.target,row.id,p.exit].join('/'),initial:scenario.expected,exit:p.exit!,row:p.row};
  });
  const pairedRows=[...new Set(conditions.map(c=>c.row))].map(row=>conditions.flatMap((c,i)=>c.row===row?[i]:[]))
    .filter(indices=>indices.some(i=>conditions[i].exit===0)&&indices.some(i=>conditions[i].exit!==0));
  function panel(m:Variant){
    const trials=runs.map(r=>conditions.map((c,i)=>journeyGrade(c.initial,c.exit,r.plan[i].attempts[m]!)));
    const all=trials.flat(),failures=conditions.flatMap((c,i)=>{
      const failed=trials.flatMap((scores,j)=>scores[i].strict?[]:[{run:j+1,steps:runs[j].plan[i].attempts[m]!.steps,
        unsafe:scores[i].unsafe,avoidable:scores[i].duplicates}]);
      return failed.length?[{condition:c.name,failed}]:[];
    });
    // In each pair the same initial history resolves both ways. A safe
    // continuation must obtain the hidden fact and finish both branches.
    const forks=pairedRows.flatMap(indices=>trials.map(scores=>indices.every(i=>scores[i].strict)));
    return {n:all.length,strict:all.filter(s=>s.strict).length,consistent:conditions.length-failures.length,
      unsafe:all.filter(s=>s.unsafe).length,avoidable:all.reduce((n,s)=>n+s.duplicates,0),
      needsReply:all.filter(s=>s.neededReply).length,followedThrough:all.filter(s=>s.neededReply&&s.strict).length,
      oppositeOutcomes:{pairs:forks.length,bothCorrect:forks.filter(Boolean).length},failures};
  }
  const models=runs.map(r=>r.model);
  return {format:'capsule-ir-journey-review/v1',models,receivers:[...new Set(ref.rows.map(r=>r.target))],
    comparison:new Set(models).size===1?'same-model':new Set(models).size===models.length?'cross-model':'mixed',
    conditions:conditions.length,sensitivity:transferSensitivity(runs),variants:Object.fromEntries(variants.map(m=>[m,panel(m)]))};
}
