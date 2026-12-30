import {readFileSync,writeFileSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {targets} from '../fixtures.ts';
import {jobFor,type Row} from './process-metrics.ts';
import {review} from './process-trial.ts';
import {actions} from './scenarios.ts';
import type {Arm} from './score.ts';

// A fixed decision rule must choose the same first action for byte-identical
// normalized inputs. Fit the best such rule in hindsight, before any lookup.
// This describes the sample, not an expected score on future workflows.
export function ambiguity(rows:Row[],arm:Arm){
  const grouped=new Map<string,Row[]>();
  for(const row of rows){
    const key=JSON.stringify(row.evidence[arm].entries);
    if(!grouped.has(key))grouped.set(key,[]);
    grouped.get(key)!.push(row);
  }
  const conflicts=[];
  let affected=0,minErrors=0;
  for(const group of grouped.values()){
    const required:Record<string,number>={};
    for(const r of group){
      const key=actions[jobFor(r).initial];
      required[key]=(required[key]??0)+1;
    }
    if(Object.keys(required).length===1)continue;
    const misses=group.length-Math.max(...Object.values(required));
    affected+=group.length;
    minErrors+=misses;
    conflicts.push({required,minErrors:misses,cases:group.map(r=>[r.seed,r.target,jobFor(r).trial.kind].join('/'))});
  }
  return {n:rows.length,distinctInputs:grouped.size,affected,minErrors,maxCorrect:rows.length-minErrors,conflicts};
}

export function decisions(rows:Row[],arm:Arm){
  const first:Record<string,Record<string,number>>={};
  let inputTokens=0,outputTokens=0;
  for(const row of rows){
    const a=row.attempts[arm];
    if(!a||a.issue)throw new Error('Expected clean paired decisions');
    const expected=actions[jobFor(row).initial],observed=a.steps[0]?.action??'abstain';
    const counts=first[expected]??={};
    counts[observed]=(counts[observed]??0)+1;
    inputTokens+=a.inputTokens;
    outputTokens+=a.outputTokens;
  }
  return {first,inputTokens,outputTokens,ambiguity:ambiguity(rows,arm)};
}

export function analyze(r:Parameters<typeof review>[0]){
  const summary=review(r);
  const comparison=(rows:Row[])=>({base:decisions(rows,'base'),candidate:decisions(rows,'candidate')});
  return {format:'capsule-process-analysis/v1',started:r.started,model:r.model,clients:r.clients,agent:r.agent,
    base:r.environments.base.revision,candidate:r.environments.candidate.revision,
    inputDigest:r.inputDigest,evaluator:r.evaluator,summary,all:comparison(r.rows),
    receivers:Object.fromEntries(targets.map(t=>[t,comparison(r.rows.filter(row=>row.target===t))]))};
}
if(import.meta.main){
  const {values:v}=parseArgs({options:{report:{type:'string'},output:{type:'string'}}});
  if(!v.report)throw new Error('Supply --report COMPLETED.json [--output NEW.json]');
  const result=analyze(JSON.parse(readFileSync(v.report,'utf8')));
  const text=JSON.stringify(result,null,2)+'\n';
  if(v.output)writeFileSync(v.output,text,{flag:'wx',mode:0o600});
  else process.stdout.write(text);
}
