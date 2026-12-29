import {isDeepStrictEqual as equal,parseArgs} from 'node:util';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {targets} from '../fixtures.ts';
import {current,provenance} from '../product.ts';
import {probe,version} from './run.ts';
import {decide} from './agent.ts';
import {deliver} from './delivery-fixture.ts';
import {projects,driftPrompt} from './drift-projects.ts';
import {arms,driftScore,sequence,verifyDrift,type DriftRow} from './drift-score.ts';
import {countStrings} from './token-count.ts';
import {evaluatorId,verifyRevision} from './revision.ts';

const files=['drift.ts','drift-projects.ts','drift-score.ts','delivery-score.ts','receipts.ts','sensitivity.ts',
  'token-count.ts','revision.ts','../validation-scope.ts'];
const format='capsule-ir-drift/v1';
type Trial={format:string;state:string;mode:string;rows:DriftRow[];summary:ReturnType<typeof driftScore>;model:string;
  environment:ReturnType<typeof provenance>;agent:string;clients:Record<string,string>;tokenizer?:unknown;evaluator:string};

export function reviewDrift(r:Trial,retest:boolean){
  if(r.format!==format||r.mode!=='live'||r.state!=='complete'||!r.agent||!r.model||!targets.every(t=>r.clients[t]))
    throw new Error('Expected a completed live drift trial');
  verifyRevision(r.environment,r.evaluator,files);
  verifyDrift(r.rows,true,!!r.tokenizer);
  const summary=driftScore(r.rows);
  if(!equal(summary,r.summary))throw new Error('Drift summary mismatch');
  if(retest)for(const row of r.rows)for(const m of arms){
    const p=projects.find(p=>p.scenario.id===row.trial.id)!,a=row.attempts[m]!;
    if(!equal(deliver(p.target,a.steps),a.artifact))throw new Error('Acceptance replay mismatch');
  }
  return summary;
}

async function main(){
  const {values:v}=parseArgs({options:{mode:{type:'string',default:'wire'},model:{type:'string'},tokens:{type:'boolean'},
    output:{type:'string'},report:{type:'string'},retest:{type:'boolean'},help:{type:'boolean'}}});
  if(v.help){console.log('bun run benchmark:ir:drift --output NEW.json [--tokens] [--mode live --model ID] | --report COMPLETED.json [--retest]');return;}
  if(v.report){
    const summary=reviewDrift(JSON.parse(readFileSync(v.report,'utf8')),!!v.retest);
    console.log(JSON.stringify(summary,null,2));
    if(summary.issues)process.exitCode=1;
    return;
  }
  const live=v.mode==='live',cli=process.env.CAPSULE_CODEX_BINARY??'codex';
  if(!v.output||v.retest||!['wire','live'].includes(v.mode!)||live&&!v.model?.trim())throw new Error('Invalid options. Use --help.');
  const output=resolve(v.output),environment=provenance(current),evaluator=evaluatorId(files);
  if(live)verifyRevision(environment,evaluator,files);
  const meta={format,mode:v.mode,environment,evaluator,started:new Date().toISOString(),node:version('node'),
    clients:{pi:version(process.env.CAPSULE_IR_PI_CLI??'pi'),claude:version(process.env.CAPSULE_CLAUDE_BINARY??'claude')},
    ...(live?{agent:version(cli),model:v.model,effort:'low',concurrency:2}:{})};
  writeFileSync(output,JSON.stringify({...meta,state:'probing'}),{flag:'wx',mode:0o600});
  const rows:DriftRow[]=[];
  for(const target of targets){
    const result=await probe(current,target,projects.map(p=>p.scenario.id),'attributed');
    if(!equal(result.environment,environment))throw new Error('Product changed during capture');
    for(const [i,trial] of result.trials.entries())rows.push({target,trial,order:sequence(projects[i],target),attempts:{}});
  }
  verifyDrift(rows,false,false);
  const counts=v.tokens?countStrings(rows.flatMap(r=>[driftPrompt(r.trial.entries),driftPrompt(r.trial.entries,r.trial.drift!.state)])):undefined;
  if(counts)rows.forEach((r,i)=>r.addedTokens=counts.counts[i*2+1]-counts.counts[i*2]);
  function save(state:string){
    const summary=driftScore(rows);
    writeFileSync(output+'.tmp',JSON.stringify({...meta,state,rows,summary,tokenizer:counts?.tokenizer},null,2)+'\n',{flag:'wx',mode:0o600});
    renameSync(output+'.tmp',output);
    return summary;
  }
  save('wire');
  if(live){
    let next=0,errors=0,stop=false;
    async function worker(){
      while(!stop&&next<rows.length){
        const row=rows[next++],x=row.trial.drift!,p=projects.find(p=>p.scenario.id===row.trial.id)!;
        for(const m of row.order){
          if(stop)return;
          const prompt=driftPrompt(row.trial.entries,m==='compared'?x.state:undefined);
          const a=await decide(row.trial.entries,v.model!,cli,'lookup',true,x.receiver.exit,undefined,{prompt});
          row.attempts[m]={...a,artifact:deliver(p.target,a.steps)};
          errors=a.issue==='provider'||a.issue==='timeout'?errors+1:0;
          if(errors>=3)stop=true;
          console.log(save('running').attempted,row.target,p.scenario.id,m,a.issue??a.steps.map(s=>s.action).join('/'));
        }
      }
    }
    await Promise.all([worker(),worker()]);
    if(stop){save('incomplete');throw new Error('Three consecutive provider or timeout failures');}
  }
  verifyDrift(rows,live,!!counts);
  const summary=save('complete');
  console.log(JSON.stringify(summary.all));
  if(summary.issues)process.exitCode=1;
}
if(import.meta.main)main().catch(e=>{console.error(e);process.exitCode=2;});
