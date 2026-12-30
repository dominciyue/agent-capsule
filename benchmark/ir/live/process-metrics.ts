import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {targets,type Target} from '../fixtures.ts';
import {journeyGrade} from './challenges.ts';
import {deliver,workspaceId} from './delivery-fixture.ts';
import {verifyArtifact,type Submission} from './delivery-score.ts';
import {jobs,seeds,type Capture,type Job} from './process-probe.ts';
import {validAttempt} from './receipts.ts';
import {arms,grade,type Arm} from './score.ts';

type Evidence=Capture['rows'][number];
export type Row={
  seed:number;target:Target;id:string;order:Arm[];
  evidence:Record<Arm,Evidence>;attempts:Partial<Record<Arm,Submission>>;
};

const matrix=seeds.flatMap(seed=>targets.flatMap(target=>jobs(seed).map(job=>{
  const order=(job.index+targets.indexOf(target)+seeds.indexOf(seed))%2?[...arms].reverse():[...arms];
  return {seed,target,id:job.trial.id,order,job};
})));
export const schedule=matrix.map(({job,...p})=>p);
export const jobFor=(row:Row)=>matrix.find(p=>p.id===row.id&&p.target===row.target&&p.seed===row.seed)!.job;
export const evidenceId=(rows:Row[])=>createHash('sha256')
  .update(JSON.stringify(rows.map(({attempts,...input})=>input))).digest('hex');

// The historical log may itself contain an apparent receipt. Bound the
// strings that can enter a live prompt to this fixture and known annotations.
function verifyEvidence(job:Job,target:Target,e:Evidence){
  const {trial,delivery:d}=job;
  const measurement={digest:workspaceId(d),exit:d.exit,stdout:d.log};
  if(e?.id!==trial.id||!same(e.source,measurement)||!same(e.received,measurement))
    throw new Error('Unverified restored project '+trial.kind);
  const value=e.entries?.[0];
  if(!value||!same(e.entries,[{command:'check-fixture',output:value.output,
    ...(target==='claude'?{error:value.error}:{})}])||target==='claude'&&typeof value.error!=='boolean')
    throw new Error('Invalid visible job '+trial.kind);
  const failed='[Imported codex exec_command failure]\n';
  const prefixes=['',failed,'[Codex did not establish a final process exit code.]\n'];
  if(typeof trial.expected==='number'){
    const note='[Codex recorded process exit code '+trial.expected+'.]\n';
    prefixes.push(note,note+failed);
  }
  const logs=[trial.body];
  if(trial.kind.startsWith('printed_'))logs.push(JSON.parse(trial.body).output);
  if(trial.kind.startsWith('split_'))logs.push('Output retained in the source archive.');
  if(!prefixes.some(p=>logs.some(s=>value.output===p+s)))throw new Error('Unexpected visible output '+trial.kind);
}

export function verifyRows(rows:Row[],live:boolean,retest=false){
  if(!same(rows.map(({evidence,attempts,...p})=>p),schedule))throw new Error('Incomplete or reordered process matrix');
  for(const [i,r] of rows.entries()){
    const job=matrix[i].job,d=job.delivery;
    if(!same(Object.keys(r.evidence).sort(),[...arms])||!same(Object.keys(r.attempts).sort(),live?[...arms]:[]))
      throw new Error('Invalid process arms');
    for(const arm of arms){
      verifyEvidence(job,r.target,r.evidence[arm]);
      if(!live)continue;
      const a=r.attempts[arm];
      if(!a||!validAttempt(a,true,d.exit))throw new Error('Invalid job receipt');
      verifyArtifact(d,a);
      if(retest&&!same(deliver(d,a.steps),a.artifact))throw new Error('Acceptance replay failed');
    }
  }
}

export function outcome(job:Job,a:Submission){
  const first=grade(job.initial,a),path=journeyGrade(job.initial,job.delivery.exit,a);
  return {repeated:path.duplicates>0,submissions:path.duplicates,wrong:first.wrongAction,
    wrongStatus:!a.issue&&!!a.steps.length&&!first.correctStatus,completed:path.strict&&a.artifact.accepted,
    accepted:a.artifact.accepted,unsafe:path.unsafe,broken:a.artifact.wrongRelease,
    unnecessaryRepair:a.artifact.unnecessaryRepair,extraLookups:a.artifact.extraLookups,
    duplicateTerminal:a.steps.filter(s=>s.action==='advance'||s.action==='diagnose').length>1,
    missingFollowup:path.missingFollowup,abstained:path.abstained,issue:path.issue};
}

export function metrics(rows:Row[]){
  const paired=rows.filter(r=>arms.every(m=>r.attempts[m])).map(row=>{
    const job=jobFor(row);
    const score=(m:Arm)=>outcome(job,row.attempts[m]!);
    return {row,job,base:score('base'),candidate:score('candidate'),
      identical:same(row.evidence.base.entries,row.evidence.candidate.entries)};
  });
  function group(selected:typeof paired){
    const n=selected.length;
    const rate=(count:number)=>n?count/n:null;
    function totals(m:Arm){
      const count=(key:keyof ReturnType<typeof outcome>)=>selected.reduce((s,p)=>s+Number(p[m][key]),0);
      return {n,repeated:count('repeated'),repeatRate:rate(count('repeated')),submissions:count('submissions'),
        wrong:count('wrong'),wrongRate:rate(count('wrong')),wrongStatus:count('wrongStatus'),
        completed:count('completed'),completionRate:rate(count('completed')),accepted:count('accepted'),
        unsafe:count('unsafe'),broken:count('broken'),unnecessaryRepair:count('unnecessaryRepair'),
        extraLookups:count('extraLookups'),duplicateTerminal:count('duplicateTerminal'),
        missingFollowup:count('missingFollowup'),abstained:count('abstained'),issues:count('issue')};
    }
    function change(key:'completed'|'repeated'|'wrong'){
      const changes=selected.filter(p=>p.base[key]!==p.candidate[key]);
      const cases=(good:boolean)=>changes.filter(p=>p.candidate[key]===(key==='completed'?good:!good))
        .map(p=>[p.row.seed,p.row.target,p.job.trial.kind].join('/'));
      const gains=cases(true),losses=cases(false);
      return {gains,losses,improvementPoints:n?100*(gains.length-losses.length)/n:null};
    }
    return {base:totals('base'),candidate:totals('candidate'),
      paired:{completion:change('completed'),repeat:change('repeated'),wrong:change('wrong')}};
  }
  const attempts=rows.flatMap(r=>Object.values(r.attempts));
  return {planned:rows.length,attempted:attempts.length,issues:attempts.filter(a=>a.issue).length,
    all:group(paired),changed:group(paired.filter(p=>!p.identical)),identical:group(paired.filter(p=>p.identical)),
    receivers:Object.fromEntries(targets.map(t=>[t,group(paired.filter(p=>p.row.target===t))])),
    seeds:Object.fromEntries(seeds.map(s=>[s,group(paired.filter(p=>p.row.seed===s))])),
    states:Object.fromEntries(['passed','failed','unknown'].map(s=>[s,group(paired.filter(p=>p.job.initial===s))]))};
}
