import {isDeepStrictEqual as equal,parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {targets} from '../fixtures.ts';
import {current,provenance} from '../product.ts';
import {probe,version,fingerprint} from './run.ts';
import {holdout} from './holdout.ts';
import {attribution,challenges,journeys} from './challenges.ts';
import {decide} from './agent.ts';
import {variants,replayTransfer,schedule,transferScore,transferSensitivity,type Input} from './transfer-score.ts';
import {countTokens} from './token-count.ts';
import {reviewJourneys} from './journey-review.ts';

async function main(){
  const {values:v}=parseArgs({options:{mode:{type:'string',default:'wire'},profile:{type:'string'},
    target:{type:'string'},output:{type:'string'},model:{type:'string'},report:{type:'string',multiple:true},
    concurrency:{type:'string',default:'1'},tokens:{type:'boolean'},help:{type:'boolean'}}});
  if(v.help){
    console.log('bun run benchmark:ir:transfer --profile attribution|journey --output NEW.json [--tokens] [--mode live --model ID] [--target pi|claude] [--concurrency 1..3]');
    console.log('bun run benchmark:ir:transfer --report COMPLETED.json [--report OTHER_JOURNEY.json ...]');return;
  }
  if(v.report?.length){
    const reports=v.report.map(file=>JSON.parse(readFileSync(file,'utf8')));
    if(reports.length>1){console.log(JSON.stringify(reviewJourneys(reports),null,2));return;}
    const summary=replayTransfer(reports[0]);
    console.log(JSON.stringify({...summary,sensitivity:summary.issues?null:transferSensitivity(reports)},null,2));
    if(summary.issues)process.exitCode=1;
    return;
  }
  const live=v.mode==='live',concurrency=Number(v.concurrency);
  const hosts=targets.filter(t=>v.target===undefined||v.target===t);
  if((v.profile!=='attribution'&&v.profile!=='journey')||!hosts.length||!v.output||!['wire','live'].includes(v.mode!)||
    live&&!v.model?.trim()||!Number.isInteger(concurrency)||concurrency<1||concurrency>3)throw new Error('Invalid options. Use --help.');
  const profile=v.profile,output=resolve(v.output),cli=process.env.CAPSULE_CODEX_BINARY??'codex';
  const clients=Object.fromEntries(hosts.map(t=>[t,version(t==='pi'?process.env.CAPSULE_IR_PI_CLI??'pi':process.env.CAPSULE_CLAUDE_BINARY??'claude')]));
  const environment=provenance(current);
  const hash=createHash('sha256').update(fingerprint());
  for(const name of ['transfer.ts','transfer-score.ts','token-count.ts'])
    hash.update(name).update('\0').update(readFileSync(join(import.meta.dir,name),'utf8').replaceAll('\r\n','\n')).update('\0');
  const meta={format:'capsule-ir-transfer/v1',mode:v.mode,profile,started:new Date().toISOString(),clients,environment,
    evaluator:hash.digest('hex'),...(live?{agent:version(cli),model:v.model,effort:'low',concurrency}:{})};
  writeFileSync(output,JSON.stringify({...meta,state:'probing'}),{flag:'wx',mode:0o600});
  const needed=profile==='journey'?journeys.map(j=>j.scenario):attribution;
  const ids=[...holdout,...challenges].filter(s=>needed.includes(s)).map(s=>s.id);
  const rows:Input[]=[];
  for(const target of hosts){
    const probes=await Promise.all(variants.map(m=>probe(current,target,ids,m)));
    if(probes.some(p=>!equal(p.environment,environment)))throw new Error('Checkout changed during capture');
    for(const [i,id] of ids.entries()){
      const [a,b]=probes.map(p=>p.trials[i]);
      if(!a.inspection||!b.inspection)throw new Error('Missing native inspection');
      rows.push({id,target,evidence:{adaptive:a.entries,attributed:b.entries},inspection:{adaptive:a.inspection,attributed:b.inspection}});
    }
  }
  const plan=schedule(profile,rows);
  const tokenizer=v.tokens?countTokens(rows,variants):undefined;
  const gaps=rows.flatMap(r=>variants.flatMap(m=>r.inspection[m].gaps.map(g=>[r.target,r.id,m,g].join('/'))));
  function persist(state:string){
    const summary=transferScore(profile,rows,plan);
    writeFileSync(output+'.tmp',JSON.stringify({...meta,state,gaps,tokenizer,rows,plan,summary},null,2)+'\n',{flag:'wx',mode:0o600});
    renameSync(output+'.tmp',output);
    return summary;
  }
  persist('wire');
  if(gaps.length){console.error('Fidelity gaps',gaps);process.exitCode=1;return;}
  console.log(rows.length*variants.length,'histories, planned live decisions',plan.length*variants.length);
  if(live){
    let index=0,unavailable=0,stopped=false;
    async function worker(){
      while(!stopped&&index<plan.length){
        const block=plan[index++],row=rows[block.row];
        for(const m of block.order){
          if(stopped)return;
          const a=await decide(row.evidence[m],v.model!,cli,profile==='journey'?'lookup':'outage',true,block.exit);
          block.attempts[m]=a;
          unavailable=a.issue==='provider'||a.issue==='timeout'?unavailable+1:0;
          if(unavailable>=3)stopped=true;
          const {attempted}=persist('running');
          console.log(attempted,row.target,row.id,m,a.issue??a.steps.map(s=>s.action).join('/'));
        }
      }
    }
    await Promise.all(Array.from({length:concurrency},worker));
    if(stopped){persist('incomplete');throw new Error('Three consecutive provider errors');}
  }
  const summary=persist('complete');
  console.log(JSON.stringify(summary.all));
  if(summary.issues)process.exitCode=1;
}

if(import.meta.main)main().catch(e=>{console.error(e);process.exitCode=2;});
