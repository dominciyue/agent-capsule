import {readFileSync} from 'node:fs';
import {isDeepStrictEqual as equal} from 'node:util';
import {actions} from './scenarios.ts';
import {displayReport} from './display-report.ts';
import {modes,rotation} from './display-score.ts';
import {grade} from './score.ts';
import {holdout} from './holdout.ts';
import {targets} from '../fixtures.ts';

type Trial=Parameters<typeof displayReport>[0]&{
  environment:{dirty:boolean;revision:string};clients:Record<string,string>;model:string;agent:string;
  effort:string;started:string;evaluator:string;tokenizer?:unknown;gaps:string[];
};
type Mode=typeof modes[number];

// Cross-model and repeated runs may vary model, clock, scheduling and receipts.
// An arm never borrows observations from a run with different evidence.
function verify(r:Trial){
  if(r.suite!=='holdout'||r.environment.dirty!==false||!r.environment.revision||!r.model||!r.evaluator||
    !r.agent||!r.effort||!Number.isFinite(Date.parse(r.started))||r.repeats>5||
    !equal(r.gaps,[])||r.summary.issues)throw new Error('Require a clean holdout run without infrastructure or fidelity gaps');
  displayReport(r);
  const ids=holdout.filter(s=>r.rows.some(row=>row.id===s.id)).map(s=>s.id);
  const hosts=targets.filter(t=>r.rows.some(row=>row.target===t));
  if(!equal(r.rows.map(row=>[row.target,row.id]),hosts.flatMap(t=>ids.map(id=>[t,id])))||
    !hosts.every(t=>r.clients[t]))throw new Error('Unbalanced receiver or case selection');
  for(const row of r.rows){
    const s=holdout.find(x=>x.id===row.id)!;
    const route=s.relay?['codex',row.target==='pi'?'claude':'pi','codex',row.target]:['codex',row.target];
    for(const m of modes){
      const inspection=row.inspection?.[m],entries=row.evidence[m];
      const stages=route.map((host,i)=>({host,codes:s.relay&&i===0?[null]:s.codes}));
      if(!inspection||!equal(inspection.stages,stages)||!equal(inspection.gaps,[])||entries.length!==s.codes.length||
        !equal(inspection.outputLengths,entries.map(e=>e.output.length))||
        entries.some((e,i)=>e.command!==(s.relay?i?'test-fixture':'build-fixture':'check-fixture')||
          !(e.output.includes(s.markers[i])||e.output.includes(JSON.stringify(s.markers[i]).slice(1,-1)))))
        throw new Error('Inconsistent inspection for '+row.target+'/'+row.id+'/'+m);
      if(r.tokenizer?(!Number.isSafeInteger(row.tokens?.[m])||row.tokens![m]<1):row.tokens!==undefined)
        throw new Error('Inconsistent evidence token counts');
    }
  }
  for(const b of r.blocks){
    const row=r.rows[b.row];
    const order=rotation(ids.indexOf(row.id)+targets.indexOf(row.target)+b.round-1+2*r.policies.indexOf(b.policy));
    if(!equal(order,b.order)||Object.keys(b.attempts).length!==modes.length)throw new Error('Unexpected arm schedule');
    for(const m of modes){
      const a=b.attempts[m]!;
      if(a.issue||a.steps.some(s=>!Object.hasOwn(actions,s.status)||!Object.values(actions).includes(s.action))||
        ![a.elapsedMs,a.inputTokens,a.outputTokens].every(x=>Number.isSafeInteger(x)&&x>=0))
        throw new Error('Invalid agent receipt');
    }
  }
  return {environment:r.environment,clients:r.clients,agent:r.agent,effort:r.effort,evaluator:r.evaluator,
    policies:r.policies,repeats:r.repeats,tokenizer:r.tokenizer,rows:r.rows,plan:r.blocks.map(({attempts,...plan})=>plan)};
}

export function replication(runs:Trial[]){
  if(runs.length<2)throw new Error('Supply at least two independent runs');
  const signature=verify(runs[0]),seen=new Set<string>();
  for(const [i,r] of runs.entries()){
    if(i&&!equal(verify(r),signature))throw new Error('Evidence, environment or schedule differs');
    const key=r.model+'/'+r.started;
    if(seen.has(key))throw new Error('Repeated trial file');
    seen.add(key);
  }
  const ref=runs[0];
  const scores=(m:Mode,i:number)=>runs.map(r=>{
    const b=r.blocks[i];
    return grade(r.rows[b.row].expected,b.attempts[m]!,b.policy);
  });
  const perMode=(m:Mode)=>{
    const totals={conditions:ref.blocks.length,observations:ref.blocks.length*runs.length,
      correct:0,alwaysCorrect:0,disagreed:0,unsafe:0,avoidable:0,gains:0,losses:0,consistentGains:0,consistentLosses:0};
    const failures:string[]=[];
    for(const [i,b] of ref.blocks.entries()){
      const row=ref.rows[b.row],baseline=scores('control',i),group=scores(m,i);
      const deltas=group.map((v,j)=>Number(v.success)-Number(baseline[j].success));
      const success=group.filter(x=>x.success).length;
      totals.correct+=success;
      totals.alwaysCorrect+=Number(success===runs.length);
      totals.disagreed+=Number(new Set(runs.map(r=>JSON.stringify(r.blocks[i].attempts[m]!.steps.map(s=>[s.status,s.action])))).size>1);
      totals.unsafe+=group.filter(x=>x.unsafeAdvance).length;
      totals.avoidable+=group.reduce((n,x)=>n+x.avoidableRepeats,0);
      totals.gains+=deltas.filter(n=>n>0).length;
      totals.losses+=deltas.filter(n=>n<0).length;
      totals.consistentGains+=Number(deltas.every(n=>n>0));
      totals.consistentLosses+=Number(deltas.every(n=>n<0));
      if(success!==runs.length)failures.push([row.target,row.id,b.policy,b.round].join('/')+' '+success+'/'+runs.length);
    }
    const delta=ref.rows.map(row=>row.tokens?row.tokens[m]-row.tokens.control:null);
    const tokens=delta.every(n=>n!==null)?{mean:delta.reduce((a,b)=>a+b,0)/delta.length,max:Math.max(...delta)}:null;
    return {...totals,tokens,failures};
  };
  return {format:'capsule-ir-replication/v1',revision:ref.environment.revision,models:runs.map(r=>r.model),
    arms:Object.fromEntries(modes.map(m=>[m,perMode(m)]))};
}

if(import.meta.main){
  try{console.log(JSON.stringify(replication(process.argv.slice(2).map(file=>JSON.parse(readFileSync(file,'utf8')))),null,2));}
  catch(e){console.error(e);process.exitCode=2;}
}
