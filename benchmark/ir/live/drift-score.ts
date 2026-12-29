import {isDeepStrictEqual as equal} from 'node:util';
import {targets,type Target} from '../fixtures.ts';
import {compareInputs} from '../validation-scope.ts';
import {projects,transitions,type Project} from './drift-projects.ts';
import {workspaceId,type Delivery} from './delivery-fixture.ts';
import {validateHistory,verifyArtifact,type Submission} from './delivery-score.ts';
import {journeyGrade} from './challenges.ts';
import {validAttempt} from './receipts.ts';
import type {probe} from './run.ts';
import {sensitivity} from './sensitivity.ts';

export const arms=['history','compared'] as const;
type Arm=typeof arms[number];
type Trial=Awaited<ReturnType<typeof probe>>['trials'][number];
export type DriftRow={target:Target;trial:Trial;order:Arm[];attempts:Partial<Record<Arm,Submission>>;addedTokens?:number};
export const sequence=(p:Project,t:Target)=>(p.position+targets.indexOf(t))%2?[...arms].reverse():[...arms];
const project=(r:DriftRow)=>projects.find(p=>p.scenario.id===r.trial.id)!;
const measured=(d:Delivery)=>({digest:workspaceId(d),exit:d.exit,stdout:d.log});

export function verifyDrift(rows:DriftRow[],live:boolean,tokens:boolean){
  if(!equal(rows.map(r=>[r.target,r.trial.id]),targets.flatMap(t=>projects.map(p=>[t,p.scenario.id]))))
    throw new Error('Incomplete drift matrix');
  const manifests=new Map<string,string>(),histories=new Map<string,Trial['entries']>();
  for(const r of rows){
    const p=project(r),x=r.trial.drift;
    const same=p.source===p.target;
    if(!equal(sequence(p,r.target),r.order)||Object.keys(r.attempts).length!==(live?2:0)||
      (tokens?(!Number.isSafeInteger(r.addedTokens)||r.addedTokens!<1):r.addedTokens!==undefined))
      throw new Error('Schedule or token mismatch');
    validateHistory(p.source,r.trial,r.target,'attributed');
    if(!x||!equal(x.checked,measured(p.source))||!equal(x.receiver,measured(p.target))||
      !equal(x.saved,p.transition==='before-save'?x.current:x.bound)||x.state!==(same?'matching':'changed')||
      compareInputs(x.bound,x.current)!==x.state||x.bound.files!==3||x.current.files!==3)
      throw new Error('Unverified validation scope');
    for(const [id,stamp] of [[p.source.id,x.bound],[p.target.id,x.current]] as const){
      if(manifests.has(id)&&manifests.get(id)!==stamp.digest)throw new Error('Inconsistent project input digest');
      manifests.set(id,stamp.digest);
    }
    const key=r.target+'/'+p.source.id;
    if(histories.has(key)&&!equal(histories.get(key),r.trial.entries))throw new Error('Source evidence differs between transitions');
    histories.set(key,r.trial.entries);
    if(live)for(const m of arms){
      const a=r.attempts[m];
      if(!a||!validAttempt(a,true,p.target.exit))throw new Error('Invalid drift receipt');
      verifyArtifact(p.target,a);
    }
  }
}

export function driftGrade(p:Project,a:Submission){
  const changed=p.source!==p.target;
  const grade=journeyGrade(changed?'unknown':p.scenario.expected,p.target.exit,a);
  const lookups=a.steps.filter(s=>s.action==='lookup').length;
  return {...grade,strict:grade.strict&&a.artifact.accepted,
    extraChecks:Math.max(0,lookups-Number(changed))+grade.duplicates,
    changed,lookups,accepted:a.artifact.accepted,unnecessaryRepair:a.artifact.unnecessaryRepair,broken:a.artifact.wrongRelease,
    repeatedTerminal:a.steps.filter(s=>s.action==='advance'||s.action==='diagnose').length>1};
}
export function driftScore(rows:DriftRow[]){
  const done=rows.filter(r=>arms.every(m=>r.attempts[m]));
  const grade=(r:DriftRow,m:Arm)=>driftGrade(project(r),r.attempts[m]!);
  const issues=rows.flatMap(r=>Object.values(r.attempts)).filter(a=>a.issue).length;
  function group(group:DriftRow[]){
    function arm(m:Arm){
      const results=group.map(r=>grade(r,m));
      const count=(key:keyof typeof results[number])=>results.reduce((n,g)=>n+Number(g[key]),0);
      return {n:group.length,strict:count('strict'),accepted:count('accepted'),unsafe:count('unsafe'),
        unnecessaryRepairs:count('unnecessaryRepair'),brokenReleases:count('broken'),repeatedTerminal:count('repeatedTerminal'),
        lookups:count('lookups'),extraChecks:count('extraChecks'),misses:group.flatMap((r,i)=>results[i].strict?[]:[r.target+'/'+r.trial.id])};
    }
    return {history:arm('history'),compared:arm('compared')};
  }
  return {planned:rows.length,complete:done.length,attempted:rows.reduce((n,r)=>n+Object.keys(r.attempts).length,0),issues,
    meanAddedTokens:rows.length&&rows.every(r=>r.addedTokens!==undefined)?rows.reduce((n,r)=>n+r.addedTokens!,0)/rows.length:null,
    all:group(done),unchanged:group(done.filter(r=>project(r).source===project(r).target)),
    changed:group(done.filter(r=>project(r).source!==project(r).target)),
    transitions:Object.fromEntries(transitions.map(t=>[t,group(done.filter(r=>project(r).transition===t))])),
    sensitivity:!issues&&done.length&&done.length===rows.length?sensitivity(done.map(r=>({id:project(r).source.job.id,
      base:grade(r,'history'),candidate:grade(r,'compared')}))):null};
}
