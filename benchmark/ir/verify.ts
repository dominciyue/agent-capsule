import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join,posix,resolve} from 'node:path';
import {isDeepStrictEqual as equal,parseArgs} from 'node:util';
import {exercise} from './run.ts';
import {current,provenance} from './product.ts';
import {summary} from './score.ts';
import {invariants} from './invariants.ts';
import {branches} from './branches.ts';
import {outputMatrix} from './outputs.ts';
import {scopeMatrix} from './workspace.ts';
import {executionScope} from './execution-scope.ts';
import {deliveries} from './live/delivery-fixture.ts';
import {appendMatrix} from './append.ts';
import {transportMatrix} from './transport.ts';
import {synchronize} from './sync.ts';
import {checkpoints} from './checkpoints.ts';
import {budgetSweep} from './excerpts.ts';

type Metrics=Record<string,number>;
type Stage={name:string;expected:Metrics;run:()=>Promise<Metrics>};
type Result={name:string;metrics:Metrics;ms:number};
const format='capsule-ir-verification/v1';
const seed=3356681;

const evaluatorFiles=['verify.ts','invariants.ts','process-score.ts','branches.ts','outputs.ts','workspace.ts','execution-scope.ts',
    'validation-scope.ts','live/delivery-fixture.ts','append.ts','transport.ts','sync.ts','manifest-delta.ts',
    'checkpoints.ts','spans.ts','excerpts.ts','../native-coding/cases.ts','../../scripts/legacy-template.ts'];
function evaluator(){
  const hash=createHash('sha256');
  for(const file of evaluatorFiles){
    hash.update(file).update('\0').update(readFileSync(join(import.meta.dir,file),'utf8').replaceAll('\r\n','\n')).update('\0');
  }
  return hash.digest('hex');
}

type Environment=ReturnType<typeof provenance>;
// A newer documentation commit is harmless. A different worker build,
// implementation, runtime, fixture, pin or scoring rule is not comparable.
export function validateEnvironment(recorded:Environment,now:Environment){
  if(!recorded||typeof recorded.revision!=='string'||!/^[0-9a-f]{40}$/.test(recorded.revision)||
    recorded.dirty!==false||!equal({...recorded,revision:now.revision},now))
    throw new Error('Incompatible product, runtime or workers');
  const git=(...args:string[])=>execFileSync('git',['-C',current,...args],{stdio:'pipe',timeout:30000});
  const files=['src','integrations','runtime-pins.json','bun.lock','package.json','scripts',
    'test/regression-corpus/native-surface.ts',...['cases.ts','fixtures.ts','product.ts','score.ts','run.ts',...evaluatorFiles]
      .map(f=>posix.join('benchmark/ir',f))];
  try{
    git('merge-base','--is-ancestor',recorded.revision,now.revision);
    git('diff','--quiet',recorded.revision,'--',...files);
    if(git('status','--porcelain','--',...files).length)throw new Error();
  }catch{throw new Error('Use a clean checkout matching the recorded verification inputs');}
}

export function schedule(extended:boolean){
  const plan:Stage[]=[];
  const add=(name:string,expected:Metrics,run:Stage['run'])=>plan.push({name,expected,run});
  add('core',{cases:21,checks:119,failed:0},async()=>{
    const {cases,checks,failed}=summary(await exercise(current));
    return {cases,checks,failed};
  });
  for(const receipts of [false,true])for(const batch of extended?[1,32]:[32]){
    const count=extended?batch===1?24:1024:24;
    const batches=Math.ceil((count+4)/batch);
    add((receipts?'receipts':'native')+'-'+batch,{generated:count,measured:4,batches,restores:batches*24,
      resultChecks:(count+4)*26,failed:0},async()=>(await invariants(seed,count,true,receipts,batch)).counts);
  }
  add('branches',{exports:20,hops:60,rejected:4,excludedOccurrences:296},async()=>(await branches()).summary);
  const sizes=extended?[128,1024,16350,16351,131072,1048576]:[16350,16351];
  const images=5*sizes.length*(extended?2:1);
  add('outputs',{images,receivers:images*3,failures:0},async()=>(await outputMatrix(sizes,extended?undefined:['repeated'])).summary);
  add('excerpts',{previews:1134,edges:36,ranked:23,balanced:44},async()=>{
    const rows=budgetSweep();
    const complete=(strategy:string)=>rows.filter(r=>r.limit===1024&&r.strategy===strategy&&r.both).length;
    return {previews:rows.length,edges:complete('edges'),ranked:complete('ranked'),balanced:complete('balanced')};
  });
  const count=extended?20:2;
  add('workspace',{checks:18*count,matching:8*count,changed:6*count,unverified:4*count,opposite:4*count,errors:0},
    async()=>(await scopeMatrix(deliveries.slice(0,count))).summary);
  add('scope',{checks:56,reused:8,wrong:0,unsafeFileMatches:10},async()=>{
    const {scope,files}=(await executionScope()).summary;
    return {checks:scope.n,reused:scope.reused,wrong:scope.wrong,unsafeFileMatches:files.falsePass};
  });
  const length=extended?1024:64;
  add('append',{changes:4,distinct:4},async()=>{
    const rows=await appendMatrix(length,64);
    return {changes:rows.length,distinct:new Set(rows.map(r=>r.change)).size};
  });
  add('transport',{rebuilt:4},async()=>({rebuilt:(await transportMatrix(length,64)).length}));
  const steps=extended?12:6;
  add('sync',{captures:steps,receivers:2,updates:steps+Math.ceil(steps/4)},async()=>{
    const r=await synchronize(length,steps);
    return {captures:r.captures.length,receivers:r.summary.length,updates:r.rows.length};
  });
  const mib=1024**2;
  const bytes=extended?[mib,4*mib,4*mib+1,8*mib,16*mib,16*mib+1]:[8192];
  add('checkpoints',{trials:bytes.length*2},async()=>({trials:(await checkpoints(bytes,1)).length}));
  return plan;
}

export function validateStages(extended:boolean,rows:Result[]){
  const plan=schedule(extended);
  if(rows.length!==plan.length)throw new Error('Incomplete offline suite');
  for(const [i,r] of rows.entries()){
    const stage=plan[i];
    if(stage.name!==r.name||!equal(stage.expected,r.metrics)||!Number.isSafeInteger(r.ms)||r.ms<0)
      throw new Error('Unexpected counts or order at '+stage.name);
  }
}

async function main(){
  const {values:v}=parseArgs({options:{extended:{type:'boolean'},output:{type:'string'},review:{type:'string'},help:{type:'boolean'}}});
  if(v.help){console.log('bun run benchmark:ir:verify [--extended] [--output NEW.json] | --review COMPLETE.json');return;}
  if(v.review){
    if(v.output||v.extended)throw new Error('Review accepts a single recorded suite');
    const r=JSON.parse(readFileSync(v.review,'utf8'));
    if(r?.format!==format||r.state!=='complete'||r.evaluator!==evaluator()||typeof r.extended!=='boolean'||
      !Number.isFinite(Date.parse(r.started)))throw new Error('Incompatible evaluator or incomplete verification');
    validateEnvironment(r.environment,provenance(current));
    validateStages(r.extended,r.stages);
    console.log('Verified recorded stage counts for '+r.environment.revision);
    return;
  }
  const extended=!!v.extended,output=v.output?resolve(v.output):undefined;
  const meta={format,extended,evaluator:evaluator(),environment:provenance(current),started:new Date().toISOString()};
  if(output)validateEnvironment(meta.environment,meta.environment);
  const stages:Result[]=[];
  const serialize=(state:string)=>JSON.stringify({...meta,stages,state},null,2)+'\n';
  if(output)writeFileSync(output,serialize('running'),{flag:'wx',mode:0o600});
  const record=(state:string)=>{
    if(!output)return;
    writeFileSync(output+'.tmp',serialize(state),{flag:'wx',mode:0o600});
    renameSync(output+'.tmp',output);
  };
  // All stages share process-global temporary home bindings. Keep this
  // sequential and never call a client, a provider or a real agent.
  for(const stage of schedule(extended)){
    const start=performance.now();
    const metrics=await stage.run();
    const ms=Math.round(performance.now()-start);
    stages.push({name:stage.name,metrics,ms});
    if(!equal(metrics,stage.expected)){
      record('failed');
      console.error(stage.name,'expected',stage.expected,'observed',metrics);
      process.exitCode=1;return;
    }
    console.log(stage.name,'passed',ms+'ms');
    record('running');
  }
  validateStages(extended,stages);
  const final=provenance(current);
  if(output)validateEnvironment(meta.environment,final);
  const {revision,...env}=meta.environment,{revision:latest,...end}=final;
  if(!equal(env,end)||meta.evaluator!==evaluator())throw new Error('Product, workers or evaluator changed during verification');
  record('complete');
  console.log(stages.length+' offline stages passed, starting revision '+revision.slice(0,10)+(latest!==revision?' (HEAD advanced)':''));
}
if(import.meta.main)main().catch(e=>{console.error(e);process.exitCode=2;});
