import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual as same,parseArgs} from 'node:util';
import {targets,type Target} from '../fixtures.ts';
import {provenance} from '../product.ts';
import {decide} from './agent.ts';
import {deliver} from './delivery-fixture.ts';
import {evidenceId,jobFor,metrics,schedule,verifyRows,type Row} from './process-metrics.ts';
import {seeds,type Capture} from './process-probe.ts';
import {evaluatorId} from './revision.ts';
import {version} from './run.ts';
import {arms,type Arm} from './score.ts';

const format='capsule-process-continuation/v1';
export const processEvaluator=()=>evaluatorId(['process-probe.ts','process-metrics.ts','process-trial.ts',
  '../holdout-fixtures.ts','../run.ts','receipts.ts','delivery-score.ts','revision.ts']);
type Environments=Record<Arm,ReturnType<typeof provenance>>;
function checkProducts(env:Environments){
  for(const arm of arms){
    const e=env[arm];
    if(!e||e.dirty!==false||!/^([a-f0-9]{40})$/.test(e.revision)||
      ![e.sources,e.suite,e.workers,e.pins].every(v=>/^[a-f0-9]{64}$/.test(v))||
      ![e.platform,e.arch,e.bun].every(s=>typeof s==='string'&&s.length))
      throw new Error('Use two clean built product revisions');
  }
  for(const k of ['suite','pins','platform','arch','bun'] as const)
    if(env.base[k]!==env.candidate[k])throw new Error('Incompatible '+k);
}

type Report={format:string;started:string;state:string;mode:string;model?:string;agent?:string;effort?:string;
  environments:Environments;evaluator:string;node:string;clients:Record<string,string>;
  inputDigest:string;rows:Row[];summary:ReturnType<typeof metrics>};
export function review(r:Report,retest=false){
  if(r?.format!==format||r.mode!=='live'||r.state!=='complete'||r.evaluator!==processEvaluator()||
    !Number.isFinite(Date.parse(r.started))||!r.model?.trim()||!r.agent||r.effort!=='low'||!r.node||
    !targets.every(t=>r.clients?.[t]))throw new Error('Expected a completed compatible live trial');
  checkProducts(r.environments);
  if(r.inputDigest!==evidenceId(r.rows))throw new Error('Changed process evidence');
  verifyRows(r.rows,true,retest);
  const summary=metrics(r.rows);
  if(!same(r.summary,summary))throw new Error('Inconsistent continuation metrics');
  if(summary.issues)throw new Error('Infrastructure issues prevent a clean comparison');
  return summary;
}

async function collect(directory:string,target:Target,seed:number,expected:Environments[Arm]){
  const child=Bun.spawn([process.execPath,'--no-env-file',join(import.meta.dir,'process-probe.ts'),directory,target,String(seed)],
    {stdin:'ignore',stdout:'pipe',stderr:'inherit',timeout:450000});
  const [code,text]=await Promise.all([child.exited,new Response(child.stdout).text()]);
  if(code!==0)throw new Error('Could not collect '+target+' process evidence');
  const r:Capture=JSON.parse(text);
  if(!same(r.environment,expected)||r.target!==target||r.seed!==seed||
    !same(r.rows.map(t=>t.id),schedule.filter(p=>p.seed===seed&&p.target===target).map(p=>p.id)))
    throw new Error('Product changed or incomplete probe');
  return r.rows;
}

async function main(){
  const {values:v}=parseArgs({options:{mode:{type:'string'},base:{type:'string'},candidate:{type:'string'},
    model:{type:'string'},output:{type:'string'},concurrency:{type:'string'},report:{type:'string'},
    retest:{type:'boolean'},help:{type:'boolean'}}});
  if(v.help){
    console.log('bun run benchmark:ir:holdout:live --base DIR --candidate DIR --output NEW.json [--mode live --model ID --concurrency 1..3] | --report COMPLETED.json [--retest]');
    console.log('Default wire mode uses loopback only. Live mode uses '+schedule.length*2+' fresh Codex sessions.');
    return;
  }
  if(v.report){
    if(Object.keys(v).some(k=>!['report','retest'].includes(k)))throw new Error('Unexpected review options');
    console.log(JSON.stringify(review(JSON.parse(readFileSync(v.report,'utf8')),v.retest),null,2));return;
  }
  const mode=v.mode??'wire',live=mode==='live',concurrency=Number(v.concurrency??'2');
  if(!v.output?.trim()||!v.base?.trim()||!v.candidate?.trim()||v.retest||v.report!==undefined||
    !['wire','live'].includes(mode)||live&&!v.model?.trim()||!live&&v.model!==undefined||
    !Number.isInteger(concurrency)||concurrency<1||concurrency>3)throw new Error('Invalid trial options. Use --help.');
  const output=resolve(v.output),base=resolve(v.base),candidate=resolve(v.candidate);
  const cli=process.env.CAPSULE_CODEX_BINARY??'codex';
  const environments={base:provenance(base),candidate:provenance(candidate)};
  checkProducts(environments);
  const meta={format,mode,started:new Date().toISOString(),environments,evaluator:processEvaluator(),
    node:version('node'),clients:{pi:version(process.env.CAPSULE_IR_PI_CLI??'pi'),claude:version(process.env.CAPSULE_CLAUDE_BINARY??'claude')},
    ...(live?{agent:version(cli),model:v.model,effort:'low',concurrency}:{})};
  writeFileSync(output,JSON.stringify({...meta,state:'probing'}),{flag:'wx',mode:0o600});
  const rows:Row[]=[];
  for(const seed of seeds)for(const target of targets){
    const [a,b]=await Promise.all([collect(base,target,seed,environments.base),collect(candidate,target,seed,environments.candidate)]);
    for(const [i,left] of a.entries())rows.push({...schedule[rows.length],evidence:{base:left,candidate:b[i]},attempts:{}});
    console.log(seed,target,a.length,'matched histories');
  }
  verifyRows(rows,false);
  if(meta.evaluator!==processEvaluator()||!same(environments,{base:provenance(base),candidate:provenance(candidate)}))
    throw new Error('Changed evaluator or product during capture');
  const inputDigest=evidenceId(rows);
  function save(state:string){
    const summary=metrics(rows);
    writeFileSync(output+'.tmp',JSON.stringify({...meta,state,inputDigest,rows,summary},null,2)+'\n',{flag:'wx',mode:0o600});
    renameSync(output+'.tmp',output);
    return summary;
  }
  save('wire');
  console.log(rows.length,'pairs,',rows.filter(r=>!same(r.evidence.base.entries,r.evidence.candidate.entries)).length,'with changed agent inputs');
  if(!live)return;
  let next=0,errors=0,stop=false;
  async function worker(){
    while(!stop&&next<rows.length){
      const row=rows[next++],d=jobFor(row).delivery;
      for(const arm of row.order){
        if(stop)return;
        const evidence=row.evidence[arm];
        const a=await decide(evidence.entries,v.model!,cli,'lookup',true,evidence.received.exit,undefined,true);
        row.attempts[arm]={...a,artifact:deliver(d,a.steps)};
        errors=a.issue==='provider'||a.issue==='timeout'?errors+1:0;
        if(errors>=3)stop=true;
        console.log(save('running').attempted,row.target,row.id,arm,a.issue??a.steps.map(s=>s.action).join('/'));
      }
    }
  }
  await Promise.all(Array.from({length:concurrency},worker));
  if(stop){save('incomplete');throw new Error('Three consecutive provider or timeout failures');}
  verifyRows(rows,true);
  if(meta.evaluator!==processEvaluator()||evidenceId(rows)!==inputDigest)throw new Error('Trial protocol changed');
  const result=save('complete');
  console.log(JSON.stringify(result.all));
  if(result.issues)process.exitCode=1;
}
if(import.meta.main)main().catch(e=>{console.error(e);process.exitCode=2;});
