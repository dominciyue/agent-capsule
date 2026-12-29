import {isDeepStrictEqual as equal,parseArgs} from 'node:util';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {targets} from '../fixtures.ts';
import {current,provenance} from '../product.ts';
import {probe,version} from './run.ts';
import {deliveryFiles,evaluatorId,verifyRevision} from './revision.ts';
import {decide} from './agent.ts';
import {deliveries,deliver} from './delivery-fixture.ts';
import {displays,displayOrder,deliveryScore,verifyDelivery,type Row} from './delivery-score.ts';
import {countStrings} from './token-count.ts';

const format='capsule-ir-delivery/v1';
export function replayDelivery(r:{format:string;mode:string;state:string;rows:Row[];summary:ReturnType<typeof deliveryScore>;
  tokenizer?:unknown;environment:{dirty:boolean;revision:string};model:string;clients:Record<string,string>;evaluator:string;agent:string},retest=false){
  if(r.format!==format||r.mode!=='live'||r.state!=='complete'||!r.model||!r.agent||!r.evaluator||
    !targets.every(t=>r.clients[t])||r.environment.dirty!==false||!r.environment.revision)
    throw new Error('Expected a clean completed delivery report');
  verifyDelivery(r.rows,true,!!r.tokenizer);
  const summary=deliveryScore(r.rows);
  if(!equal(summary,r.summary))throw new Error('Inconsistent delivery summary');
  if(retest&&r.tokenizer){
    const fresh=countStrings(r.rows.flatMap(row=>displays.map(m=>JSON.stringify(row.trials[m].entries))));
    if(!equal(fresh.tokenizer,r.tokenizer)||!equal(fresh.counts,r.rows.flatMap(row=>displays.map(m=>row.tokens![m]))))
      throw new Error('Delivery evidence token replay mismatch');
  }
  if(retest)for(const row of r.rows){
    const d=deliveries.find(x=>x.id===row.id)!;
    for(const m of displays){
      const a=row.attempts[m]!;
      if(!equal(deliver(d,a.steps),a.artifact))throw new Error('Acceptance replay mismatch for '+row.id);
    }
  }
  return summary;
}

type Recorded=Parameters<typeof replayDelivery>[0]&{started:string;node:string;effort:string;environment:ReturnType<typeof provenance>};
export function compareDeliveries(runs:Recorded[],retest=false){
  if(!runs.length)throw new Error('Missing reports');
  const signatures=new Set<string>();
  let previous:unknown;
  const summaries=runs.map(r=>{
    const summary=replayDelivery(r,retest);
    verifyRevision(r.environment,r.evaluator,deliveryFiles);
    const {revision,...rest}=r.environment;
    if(!revision||!r.node||!r.effort||!Number.isFinite(Date.parse(r.started)))throw new Error('Missing environment');
    const signature={environment:rest,node:r.node,clients:r.clients,agent:r.agent,effort:r.effort,tokenizer:r.tokenizer,
      evaluator:r.evaluator,rows:r.rows.map(({attempts,...row})=>row)};
    const key=r.model+'/'+r.started;
    if(signatures.has(key)||previous&&!equal(previous,signature))throw new Error('Duplicate or incompatible delivery trials');
    signatures.add(key);
    previous=signature;
    return summary;
  });
  if(runs.length===1)return summaries[0];
  if(summaries.some(s=>s.issues))throw new Error('Incomplete matched delivery trials');
  return {format:'capsule-ir-delivery-review/v1',models:runs.map(r=>r.model),...deliveryScore(runs.flatMap(r=>r.rows))};
}

async function main(){
  const {values:v}=parseArgs({options:{mode:{type:'string',default:'wire'},model:{type:'string'},tokens:{type:'boolean'},
    output:{type:'string'},report:{type:'string',multiple:true},retest:{type:'boolean'},concurrency:{type:'string',default:'2'},help:{type:'boolean'}}});
  if(v.help){console.log('bun run benchmark:ir:delivery --output NEW.json [--tokens] [--mode live --model ID --concurrency 1..3] | --report COMPLETED.json [--report SECOND.json] [--retest]');return;}
  if(v.report){
    const summary=compareDeliveries(v.report.map(file=>JSON.parse(readFileSync(file,'utf8'))),v.retest);
    console.log(JSON.stringify(summary,null,2));
    if(summary.issues)process.exitCode=1;
    return;
  }
  const live=v.mode==='live',cli=process.env.CAPSULE_CODEX_BINARY??'codex',concurrency=Number(v.concurrency);
  if(!v.output||v.retest||!['wire','live'].includes(v.mode!)||live&&!v.model?.trim()||
    !Number.isInteger(concurrency)||concurrency<1||concurrency>3)throw new Error('Invalid selection. Use --help.');
  const output=resolve(v.output),environment=provenance(current);
  if(live&&environment.dirty)throw new Error('Use a clean checkout for live delivery');
  const evaluator=evaluatorId(deliveryFiles);
  if(live)verifyRevision(environment,evaluator,deliveryFiles);
  const meta={format,mode:v.mode,evaluator,started:new Date().toISOString(),environment,
    node:version('node'),clients:{pi:version(process.env.CAPSULE_IR_PI_CLI??'pi'),claude:version(process.env.CAPSULE_CLAUDE_BINARY??'claude')},
    ...(live?{agent:version(cli),model:v.model,effort:'low',concurrency}:{})};
  writeFileSync(output,JSON.stringify({...meta,state:'probing'}),{flag:'wx',mode:0o600});
  const rows:Row[]=[];
  for(const target of targets){
    const [a,b]=await Promise.all(displays.map(display=>probe(current,target,deliveries.map(d=>d.id),display)));
    if(!equal(a.environment,environment)||!equal(b.environment,environment))throw new Error('Checkout changed during probe');
    for(const [i,d] of deliveries.entries())rows.push({target,id:d.id,trials:{separate:a.trials[i],attributed:b.trials[i]},
      order:displayOrder(d,target),attempts:{}});
    console.log(target,'verified projects',deliveries.length);
  }
  const counts=v.tokens?countStrings(rows.flatMap(r=>displays.map(m=>JSON.stringify(r.trials[m].entries)))):undefined;
  if(counts)rows.forEach((r,i)=>r.tokens={separate:counts.counts[2*i],attributed:counts.counts[2*i+1]});
  verifyDelivery(rows,false,!!counts);
  function save(state:string){
    const summary=deliveryScore(rows);
    writeFileSync(output+'.tmp',JSON.stringify({...meta,tokenizer:counts?.tokenizer,state,rows,summary},null,2)+'\n',{flag:'wx',mode:0o600});
    renameSync(output+'.tmp',output);
    return summary;
  }
  save('wire');
  if(live){
    let next=0,errors=0,stop=false;
    async function worker(){
      while(!stop&&next<rows.length){
        const row=rows[next++],d=deliveries.find(x=>x.id===row.id)!;
        for(const m of row.order){
          if(stop)return;
          const trial=row.trials[m];
          const a=await decide(trial.entries,v.model!,cli,'lookup',true,trial.project!.received.exit,undefined,true);
          const artifact=deliver(d,a.steps);
          row.attempts[m]={...a,artifact};
          errors=a.issue==='provider'||a.issue==='timeout'?errors+1:0;
          if(errors>=3)stop=true;
          console.log(save('running').attempted,row.target,d.id,m,a.issue??a.steps.map(s=>s.action).join('/'),artifact.accepted);
        }
      }
    }
    await Promise.all(Array.from({length:concurrency},worker));
    if(stop){save('incomplete');throw new Error('Three consecutive provider or timeout failures');}
    verifyDelivery(rows,true,!!counts);
  }
  const summary=save('complete');
  console.log(JSON.stringify(summary.all));
  if(summary.issues)process.exitCode=1;
}
if(import.meta.main)main().catch(e=>{console.error(e);process.exitCode=2;});
