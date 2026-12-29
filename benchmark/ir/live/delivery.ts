import {isDeepStrictEqual as equal,parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {targets} from '../fixtures.ts';
import {current,provenance} from '../product.ts';
import {probe,version,fingerprint} from './run.ts';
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
  if(retest)for(const row of r.rows){
    const d=deliveries.find(x=>x.id===row.id)!;
    for(const m of displays){
      const a=row.attempts[m]!;
      if(!equal(deliver(d,a.steps),a.artifact))throw new Error('Acceptance replay mismatch for '+row.id);
    }
  }
  return summary;
}

async function main(){
  const {values:v}=parseArgs({options:{mode:{type:'string',default:'wire'},model:{type:'string'},tokens:{type:'boolean'},
    output:{type:'string'},report:{type:'string'},retest:{type:'boolean'},concurrency:{type:'string',default:'2'},help:{type:'boolean'}}});
  if(v.help){console.log('bun run benchmark:ir:delivery --output NEW.json [--tokens] [--mode live --model ID --concurrency 1..3] | --report COMPLETED.json [--retest]');return;}
  if(v.report){
    const summary=replayDelivery(JSON.parse(readFileSync(v.report,'utf8')),v.retest);
    console.log(JSON.stringify(summary,null,2));
    if(summary.issues)process.exitCode=1;
    return;
  }
  const live=v.mode==='live',cli=process.env.CAPSULE_CODEX_BINARY??'codex',concurrency=Number(v.concurrency);
  if(!v.output||v.retest||!['wire','live'].includes(v.mode!)||live&&!v.model?.trim()||
    !Number.isInteger(concurrency)||concurrency<1||concurrency>3)throw new Error('Invalid selection. Use --help.');
  const output=resolve(v.output),environment=provenance(current);
  if(live&&environment.dirty)throw new Error('Use a clean checkout for live delivery');
  const hash=createHash('sha256').update(fingerprint());
  for(const name of ['delivery.ts','delivery-score.ts','receipts.ts','sensitivity.ts','token-count.ts'])
    hash.update(name).update('\0').update(readFileSync(join(import.meta.dir,name),'utf8').replaceAll('\r\n','\n')).update('\0');
  const meta={format,mode:v.mode,evaluator:hash.digest('hex'),started:new Date().toISOString(),environment,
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
