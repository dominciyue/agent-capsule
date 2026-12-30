import {readFileSync,writeFileSync} from 'node:fs';
import {isDeepStrictEqual as same,parseArgs} from 'node:util';
import {holdout} from './holdout-fixtures.ts';
import {compareHoldout,type trial} from './process-holdout.ts';

type Report=Awaited<ReturnType<typeof trial>>;
// The first study was fixed before measurement. Require the whole grid,
// including isolated calls and the incomplete last parallel batch.
export const study={seeds:[187125961,3860963077],batches:[1,7,32],rounds:3};
const label=(seed:number,batch:number)=>seed+'-'+batch;

function index(reports:Report[]){
  const map=new Map<string,Report>();
  for(const r of reports){
    const key=label(r.seed,r.batchSize);
    if(!study.seeds.includes(r.seed)||!study.batches.includes(r.batchSize)||r.rounds!==study.rounds||map.has(key))
      throw new Error('Duplicate or unexpected run '+key);
    if(!same(reports[0].environment,r.environment))throw new Error('Mixed product versions within an arm');
    map.set(key,r);
  }
  if(map.size!==study.seeds.length*study.batches.length)throw new Error('Incomplete holdout study');
  return map;
}

function outcomes(report:Report){
  const jobs=holdout(report.seed,report.rounds);
  const keys=new Map(jobs.map(job=>[job.id,job]));
  const affected=new Set<string>();
  let expectedError=0,expectedClear=0;
  for(const row of report.rows){
    if(row.failures.length)affected.add(row.id);
    if(!row.failures.includes('error'))continue;
    const job=keys.get(row.id)!;
    // A Desktop wrapper has no child exit on the source View. Only the
    // projected results are expected to expose that child's failure.
    const error=!(row.route==='source'&&job.desktop)&&(job.toolError||typeof job.expected==='number'&&job.expected!==0);
    if(error)expectedError++;else expectedClear++;
  }
  return {jobs:jobs.length,affectedJobs:affected.size,
    wrongFlags:{expectedError,expectedClear},...report.summary};
}

export function reviewStudy(before:Report[],after:Report[]){
  const base=index(before),candidate=index(after);
  const comparisons=[],batchChanges=[];
  let regressions=0;
  for(const seed of study.seeds){
    for(const batch of study.batches){
      const key=label(seed,batch);
      const a=base.get(key)!,b=candidate.get(key)!;
      const diff=compareHoldout(a,b);
      regressions+=diff.regressions.length;
      comparisons.push({seed,batch,base:outcomes(a),candidate:outcomes(b),
        improvements:diff.improvements.length,regressions:diff.regressions});
      if(batch===study.batches[0])continue;
      for(const [arm,map] of [['base',base],['candidate',candidate]] as const){
        const delta=compareHoldout(map.get(label(seed,study.batches[0]))!,map.get(key)!);
        if(delta.regressions.length||delta.improvements.length)
          batchChanges.push({arm,seed,batch,added:delta.regressions,removed:delta.improvements});
      }
    }
  }
  // Keep repackings separate. A single job can appear in three batch sizes
  // and nine observations without representing 27 independent user sessions.
  return {format:'capsule-process-study/v1',study,evaluator:before[0].evaluator,
    base:before[0].environment,candidate:after[0].environment,regressions,batchChanges,comparisons};
}

if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{base:{type:'string'},candidate:{type:'string'},output:{type:'string'},help:{type:'boolean'}}});
    if(v.help)console.log('bun --no-env-file benchmark/ir/review-holdout.ts --base PREFIX --candidate PREFIX [--output NEW.json]');
    else{
      if(!v.base||!v.candidate)throw new Error('Supply two report prefixes');
      const read=(prefix:string)=>study.seeds.flatMap(seed=>study.batches.map(batch=>{
        const result:Report=JSON.parse(readFileSync(prefix+'-'+label(seed,batch)+'.json','utf8'));
        if(result.seed!==seed||result.batchSize!==batch)throw new Error('Run name disagrees with its contents');
        return result;
      }));
      const report=reviewStudy(read(v.base),read(v.candidate));
      const json=JSON.stringify(report,null,2)+'\n';
      if(v.output)writeFileSync(v.output,json,{flag:'wx',mode:0o600});
      else process.stdout.write(json);
      if(report.regressions||report.batchChanges.length)process.exitCode=1;
    }
  }catch(error){console.error(error);process.exitCode=2;}
}
