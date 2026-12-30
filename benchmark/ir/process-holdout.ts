import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual as same,parseArgs} from 'node:util';
import {fixture,targets} from './fixtures.ts';
import {holdout,parallelHistory} from './holdout-fixtures.ts';
import {scoreBatch,type Issue} from './process-score.ts';
import {scoreNative} from './process-native.ts';
import {current,provenance} from './product.ts';
import {withProduct} from './run.ts';

const format='capsule-process-holdout/v1';
const routes=['source',...targets.flatMap(h=>[h+'/file',h+'/view',h+'/codex/file',h+'/codex/view'])];
const viewFields=['call-count','result-count','call-name','command','result-name','output','error','source','state','code','detail-code'];
const fileFields=['result-count','output','payload'];
const evidenceFields=new Set(['status','receipt','state','code','source','detail-code','wrapper-status']);
function fieldsFor(route:string){
  if(route.endsWith('/codex/file'))return [...fileFields,'receipt'];
  if(route.endsWith('/file'))return [...fileFields,'error',route==='pi/file'?'status':'receipt'];
  return route==='source'?[...viewFields,'wrapper-status']:viewFields;
}
type Observation={id:string;kind:string;route:string;failures:string[]};
type Extras=Record<string,number>;
type Environment=ReturnType<typeof provenance>;

function evaluator(){
  const hash=createHash('sha256');
  for(const file of ['process-holdout.ts','holdout-fixtures.ts','process-native.ts','process-score.ts'])
    hash.update(file).update('\0').update(readFileSync(join(import.meta.dir,file),'utf8').replaceAll('\r\n','\n')).update('\0');
  return hash.digest('hex');
}

export function totals(rows:Observation[],extras:Extras){
  const bad=rows.filter(r=>r.failures.length);
  const byKind:Extras={},byRoute:Extras={},byField:Extras={};
  for(const r of bad){
    byKind[r.kind]=(byKind[r.kind]??0)+1;
    byRoute[r.route]=(byRoute[r.route]??0)+1;
    for(const field of r.failures)byField[field]=(byField[field]??0)+1;
  }
  const evidenceOnly=bad.filter(r=>r.failures.every(f=>evidenceFields.has(f))).length;
  return {observations:rows.length,mismatched:bad.length,evidenceOnly,extraRecords:Object.values(extras).reduce((n,x)=>n+x,0),
    byKind,byRoute,byField};
}

function plan(seed:number,rounds:number,batchSize:number){
  if(!Number.isInteger(batchSize)||batchSize<1||batchSize>128)throw new Error('Use 1..128 calls per session');
  const samples=holdout(seed,rounds);
  const inputs=createHash('sha256').update(JSON.stringify(samples)).digest('hex');
  const rows:Observation[]=samples.flatMap(({id,kind})=>routes.map(route=>({id,kind,route,failures:[]})));
  return {samples,inputs,rows};
}

export async function trial(directory:string,seed:number,rounds:number,batchSize:number){
  const {samples,inputs,rows}=plan(seed,rounds,batchSize);
  const environment=provenance(directory),scorer=evaluator();
  const index=new Map(rows.map(r=>[r.id+'/'+r.route,r]));
  const extras:Extras={};
  const visited=new Set<string>();
  const record=(start:number,route:string,issues:Issue[])=>{
    const key=start+'/'+route;
    if(!routes.includes(route)||visited.has(key))throw new Error('Unexpected or repeated route '+key);
    visited.add(key);
    for(const issue of issues){
      if(issue.job===null){
        const key=route+'/'+issue.field;
        extras[key]=(extras[key]??0)+1;
      }else{
        const row=index.get(issue.job+'/'+route);
        if(!row||row.failures.includes(issue.field))throw new Error('Invalid observation '+route);
        row.failures.push(issue.field);
      }
    }
  };
  await withProduct(directory,async(root,api)=>{
    for(let start=0;start<samples.length;start+=batchSize){
      const batch=samples.slice(start,start+batchSize);
      const f=fixture(join(root,'batch-'+start),api);
      const source=f.source('codex',parallelHistory(batch));
      record(start,'source',scoreBatch(batch,f.view(source)));
      for(const host of targets){
        const first=f.receive(source,host);
        record(start,host+'/file',scoreNative(batch,first.rows,host));
        const image=first.recapture();
        record(start,host+'/view',scoreBatch(batch,f.view(image),{host}));
        const back=f.receive(image,'codex');
        record(start,host+'/codex/file',scoreNative(batch,back.rows,host,true));
        record(start,host+'/codex/view',scoreBatch(batch,f.view(back.recapture()),{host,returned:true}));
      }
    }
  });
  if(visited.size!==Math.ceil(samples.length/batchSize)*routes.length)throw new Error('Missing holdout routes');
  if(!same(environment,provenance(directory))||scorer!==evaluator())throw new Error('Changed checkout or evaluator during trial');
  return {format,environment,evaluator:scorer,inputs,seed,rounds,batchSize,rows,extras,summary:totals(rows,extras)};
}

type Report=Awaited<ReturnType<typeof trial>>;
function validate(report:Report){
  if(report?.format!==format||report.evaluator!==evaluator()||!Array.isArray(report.rows))
    throw new Error('Incompatible holdout evaluator');
  const env:Environment=report.environment;
  if(!env||env.dirty!==false||!/^[a-f0-9]{40}$/.test(env.revision)||
    ![env.sources,env.workers,env.suite,env.pins].every(x=>/^[a-f0-9]{64}$/.test(x))||
    ![env.bun,env.platform,env.arch].every(x=>typeof x==='string'&&x.length))
    throw new Error('Expected a clean product and complete environment');
  const {inputs,rows}=plan(report.seed,report.rounds,report.batchSize);
  if(inputs!==report.inputs||rows.length!==report.rows.length)throw new Error('Incomplete holdout or changed inputs');
  for(const [i,row] of report.rows.entries()){
    const expected=rows[i];
    if(!row||row.id!==expected.id||row.kind!==expected.kind||row.route!==expected.route||
      !Array.isArray(row.failures)||new Set(row.failures).size!==row.failures.length||
      !row.failures.every(f=>fieldsFor(row.route).includes(f)))
      throw new Error('Invalid holdout row '+i);
  }
  if(!report.extras||typeof report.extras!=='object'||Array.isArray(report.extras)||
    Object.entries(report.extras).some(([k,n])=>!Number.isSafeInteger(n)||n<=0||
      !routes.some(route=>k===route+'/extra-result'||!route.endsWith('/file')&&k===route+'/extra-call'||
        route.endsWith('/codex/file')&&k===route+'/invented-event')))
    throw new Error('Invalid unmatched records');
  if(!same(totals(report.rows,report.extras),report.summary))throw new Error('Inconsistent holdout summary');
}

// Pair each field of the same job and route. An improvement elsewhere cannot
// cancel a new failure, even if the number of affected jobs does not change.
export function compareHoldout(base:Report,candidate:Report){
  validate(base);validate(candidate);
  for(const key of ['suite','pins','platform','arch','bun'] as const)
    if(base.environment[key]!==candidate.environment[key])throw new Error('Incompatible '+key);
  if(base.inputs!==candidate.inputs)throw new Error('Different holdout inputs');
  if(base.batchSize!==candidate.batchSize&&!same(base.environment,candidate.environment))
    throw new Error('Vary batch size or product independently');
  const improvements:string[]=[],regressions:string[]=[];
  for(const [i,old] of base.rows.entries()){
    const next=candidate.rows[i],key=old.id+'/'+old.route+'/';
    for(const f of next.failures)if(!old.failures.includes(f))regressions.push(key+f);
    for(const f of old.failures)if(!next.failures.includes(f))improvements.push(key+f);
  }
  for(const k of new Set([...Object.keys(base.extras),...Object.keys(candidate.extras)])){
    const delta=(candidate.extras[k]??0)-(base.extras[k]??0);
    if(delta)(delta>0?regressions:improvements).push(k+' x'+Math.abs(delta));
  }
  return {base:base.summary,candidate:candidate.summary,improvements,regressions};
}

async function main(){
  const {values:v}=parseArgs({options:{checkout:{type:'string'},seed:{type:'string'},rounds:{type:'string'},
    'batch-size':{type:'string'},base:{type:'string'},candidate:{type:'string'},output:{type:'string'},
    check:{type:'boolean'},help:{type:'boolean'}}});
  if(v.help){
    console.log('bun run benchmark:ir:holdout [--checkout TRUSTED_DIR] [--seed N] [--rounds 1..32] [--batch-size 1..128] [--check] [--output NEW.json] | --base BEFORE.json --candidate AFTER.json');
    return;
  }
  if(v.base!==undefined||v.candidate!==undefined){
    if(!v.base||!v.candidate||Object.keys(v).length!==2)throw new Error('Comparison requires exactly two report files');
    const read=(p:string):Report=>JSON.parse(readFileSync(p,'utf8'));
    const result=compareHoldout(read(v.base),read(v.candidate));
    console.log(JSON.stringify(result,null,2));
    if(result.regressions.length)process.exitCode=1;
    return;
  }
  if(v.checkout!==undefined&&!v.checkout.trim()||v.output!==undefined&&!v.output.trim())throw new Error('Expected nonempty paths');
  const number=(s:string)=>{if(!/^\d+$/.test(s))throw new Error('Expected unsigned decimal integers');return Number(s);};
  const report=await trial(resolve(v.checkout??current),number(v.seed??'73621'),number(v.rounds??'1'),number(v['batch-size']??'16'));
  if(v.output){
    validate(report);
    writeFileSync(v.output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
  }
  console.log(JSON.stringify({revision:report.environment.revision,seed:report.seed,rounds:report.rounds,
    batchSize:report.batchSize,summary:report.summary},null,2));
  if(v.check&&(report.summary.mismatched||report.summary.extraRecords))process.exitCode=1;
}
if(import.meta.main)main().catch(error=>{console.error(error);process.exitCode=2;});
