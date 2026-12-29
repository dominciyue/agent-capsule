import {readFileSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {compareDeliveries} from './delivery.ts';
import {deliver,deliveries,deliveryCase} from './delivery-fixture.ts';
import {displays,type Display,type Row} from './delivery-score.ts';
import type {Step} from './scenarios.ts';
import {journeyGrade} from './challenges.ts';

// Counterfactual only. Collapse an immediate replay of an identical terminal
// operation within ONE submission. Never merge across jobs, separate handoffs,
// lookups, new builds, different assessments or changed operations.
export function collapseTerminal(steps:Step[]){
  const i=steps.findIndex(s=>s.action==='advance'||s.action==='diagnose');
  if(i<0||i===steps.length-1||i>1||i===1&&steps[0].action!=='lookup')return steps;
  const first=steps[i];
  if(!steps.slice(i+1).every(s=>s.status===first.status&&s.action===first.action))return steps;
  return steps.slice(0,i+1);
}

export function dispatchReview(rows:Row[]){
  function arm(m:Display){
    let accepted=0,failedTests=0,noArtifact=0,repeatedTerminal=0,identical=0,contradictory=0;
    let recovered=0,stillBroken=0,strict=0,newStrict=0,extraRepairs=0;
    const cases:string[]=[];
    for(const row of rows){
      const a=row.attempts[m],d=deliveries.find(p=>p.id===row.id);
      if(!a||a.issue||!d)throw new Error('Need validated completed attempts');
      const g=journeyGrade(deliveryCase(d).expected,d.exit,a);
      if(g.strict&&a.artifact.accepted)strict++;
      if(a.artifact.accepted)accepted++;
      if(a.artifact.testExit===1)failedTests++;
      if(!a.artifact.available)noArtifact++;
      const terminals=a.steps.filter(s=>s.action==='advance'||s.action==='diagnose');
      if(terminals.length>1){
        repeatedTerminal++;
        if(terminals.some(s=>s.action!==terminals[0].action||s.status!==terminals[0].status))contradictory++;
      }
      const steps=collapseTerminal(a.steps);
      if(steps===a.steps)continue;
      identical++;
      const after=deliver(d,steps);
      if(after.accepted)recovered++;
      if(after.testExit===1)stillBroken++;
      if(after.unnecessaryRepair)extraRepairs++;
      if(after.accepted&&journeyGrade(deliveryCase(d).expected,d.exit,{...a,steps}).strict)newStrict++;
      cases.push(row.target+'/'+row.id);
    }
    return {n:rows.length,observed:{accepted,strict,failedTests,noArtifact,repeatedTerminal,contradictory},
      counterfactual:{identical,accepted:accepted+recovered,strict:strict+newStrict,recovered,stillBroken,extraRepairs,cases}};
  }
  return Object.fromEntries(displays.map(m=>[m,arm(m)]));
}
if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{report:{type:'string',multiple:true},help:{type:'boolean'}}});
    if(v.help)console.log('bun run benchmark:ir:dispatch --report COMPLETED.json [--report OTHER.json]');
    else{
      if(!v.report?.length)throw new Error('Supply delivery reports');
      const runs=v.report.map(file=>JSON.parse(readFileSync(file,'utf8')));
      const summary=compareDeliveries(runs,true);
      if(summary.issues)throw new Error('Exclude trials with infrastructure issues');
      const result=runs.map(r=>({model:r.model,started:r.started,arms:dispatchReview(r.rows)}));
      console.log(JSON.stringify({format:'capsule-ir-dispatch/v1',runs:result},null,2));
    }
  }catch(e){console.error(e);process.exitCode=2;}
}
