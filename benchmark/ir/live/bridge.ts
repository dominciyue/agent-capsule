import {isDeepStrictEqual as equal,parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {targets,type Target} from '../fixtures.ts';
import {current,provenance} from '../product.ts';
import {fingerprint,probe,version} from './run.ts';
import {bridgeCases,receiptNote,type alignRecords} from './bridge-records.ts';
import {journeyGrade,type JourneyAttempt} from './challenges.ts';
import {inspectCheckpoint} from './holdout.ts';
import {validAttempt} from './receipts.ts';
import {countStrings} from './token-count.ts';
import {decide} from './agent.ts';
import {sensitivity} from './sensitivity.ts';
import type {Entry} from './scenarios.ts';

const arms=['visible','withReceipt'] as const;
type Arm=typeof arms[number];
type Trial={target:Target;id:string;entries:Entry[];records:ReturnType<typeof alignRecords>;
  inspection:ReturnType<typeof inspectCheckpoint>;order:Arm[];addedTokens?:number;attempts:Partial<Record<Arm,JourneyAttempt>>};
const order=(i:number,target:Target)=>(i+targets.indexOf(target))%2?[...arms].reverse():[...arms];
const cases=(row:Trial)=>bridgeCases.find(b=>b.scenario.id===row.id)!;

export function bridgeScore(rows:Trial[]){
  const done=rows.filter(r=>arms.every(m=>r.attempts[m]));
  function group(selection:Trial[]){
    function breakdown(m:Arm){
      const outcomes=selection.map(r=>{
        const {scenario,exit}=cases(r);
        return journeyGrade(scenario.expected,exit,r.attempts[m]!);
      });
      return {n:outcomes.length,strict:outcomes.filter(g=>g.strict).length,unsafe:outcomes.filter(g=>g.unsafe).length,
        avoidable:outcomes.reduce((n,g)=>n+g.duplicates,0),needsReply:outcomes.filter(g=>g.neededReply).length,
        followedThrough:outcomes.filter(g=>g.neededReply&&g.strict).length,abstained:outcomes.filter(g=>g.abstained).length,
        failures:selection.flatMap((r,i)=>outcomes[i].strict?[]:[r.target+'/'+r.id])};
    }
    const visible=breakdown('visible'),withReceipt=breakdown('withReceipt');
    return {visible,withReceipt,gains:visible.failures.filter(id=>!withReceipt.failures.includes(id)),
      losses:withReceipt.failures.filter(id=>!visible.failures.includes(id))};
  }
  const attempts=rows.flatMap(r=>Object.values(r.attempts));
  return {planned:rows.length,complete:done.length,attempted:attempts.length,issues:attempts.filter(a=>a.issue).length,
    meanAddedTokens:rows.length&&rows.every(r=>r.addedTokens!==undefined)?rows.reduce((n,r)=>n+r.addedTokens!,0)/rows.length:null,
    all:group(done),diagnostic:group(done.filter(r=>cases(r).diagnostic)),newCases:group(done.filter(r=>!cases(r).diagnostic))};
}

export function verifyBridge(rows:Trial[],live:boolean){
  const ids=bridgeCases.map(b=>b.scenario.id);
  if(!equal(rows.map(r=>[r.target,r.id]),targets.flatMap(t=>ids.map(id=>[t,id]))))throw new Error('Incomplete bridge matrix');
  for(const r of rows){
    const {scenario:s,exit}=cases(r);
    const hosts=s.relay?['codex',r.target==='pi'?'claude':'pi','codex',r.target]:['codex',r.target];
    if(!equal(order(ids.indexOf(r.id),r.target),r.order)||!equal(r.inspection.stages.map(x=>x.host),hosts)||
      !equal(r.inspection,inspectCheckpoint(s,r.inspection,r.entries))||r.inspection.gaps.length)
      throw new Error('Bridge history mismatch');
    const codes=r.inspection.stages.at(-1)!.codes;
    const facts=codes.map((code,i)=>typeof code==='number'?{call:i+1,state:'exited',exitCode:code}:{call:i+1,state:code});
    if(!equal(facts,r.records))throw new Error('Process record does not match the recaptured View');
    if(live&&(!arms.every(m=>validAttempt(r.attempts[m],true,exit))||Object.keys(r.attempts).length!==2))
      throw new Error('Invalid bridge receipt');
  }
}

async function main(){
  const {values:v}=parseArgs({options:{mode:{type:'string',default:'wire'},model:{type:'string'},tokens:{type:'boolean'},
    output:{type:'string'},report:{type:'string'},help:{type:'boolean'}}});
  if(v.help){console.log('bun run benchmark:ir:bridge --output NEW.json [--tokens] [--mode live --model ID] | --report COMPLETED.json');return;}
  const format='capsule-ir-bridge/v1';
  if(v.report){
    const r=JSON.parse(readFileSync(v.report,'utf8'));
    if(r.format!==format||r.state!=='complete'||r.mode!=='live')throw new Error('Expected complete live bridge report');
    verifyBridge(r.rows,true);
    const summary=bridgeScore(r.rows);
    if(!equal(r.summary,summary))throw new Error('Inconsistent bridge scores');
    const paired=summary.issues?null:sensitivity((r.rows as Trial[]).map(row=>{
      const {scenario,exit}=cases(row);
      const score=(arm:Arm)=>journeyGrade(scenario.expected,exit,row.attempts[arm]!);
      return {id:row.id,base:score('visible'),candidate:score('withReceipt')};
    }));
    console.log(JSON.stringify({...summary,sensitivity:paired},null,2));
    if(summary.issues)process.exitCode=1;
    return;
  }
  const live=v.mode==='live',cli=process.env.CAPSULE_CODEX_BINARY??'codex';
  if(!v.output||!['wire','live'].includes(v.mode!)||live&&!v.model?.trim())throw new Error('Invalid selection. Use --help.');
  const output=resolve(v.output),environment=provenance(current),hash=createHash('sha256').update(fingerprint());
  for(const name of ['bridge.ts','token-count.ts'])hash.update(readFileSync(join(import.meta.dir,name),'utf8').replaceAll('\r\n','\n'));
  const meta={format,mode:v.mode,evaluator:hash.digest('hex'),started:new Date().toISOString(),environment,
    clients:{pi:version(process.env.CAPSULE_IR_PI_CLI??'pi'),claude:version(process.env.CAPSULE_CLAUDE_BINARY??'claude')},
    ...(live?{agent:version(cli),model:v.model,effort:'low',concurrency:2}:{})};
  writeFileSync(output,JSON.stringify({...meta,state:'probing'}),{flag:'wx',mode:0o600});
  const rows:Trial[]=[];
  for(const target of targets){
    const observed=await probe(current,target,bridgeCases.map(b=>b.scenario.id),'attributed',true);
    if(!equal(observed.environment,environment))throw new Error('Checkout changed during probe');
    for(const [i,{id,entries,inspection,records}] of observed.trials.entries()){
      if(!inspection||!records)throw new Error('Missing independent receiver record');
      rows.push({id,target,entries,records,inspection,order:order(i,target),attempts:{}});
    }
  }
  verifyBridge(rows,false);
  const tokens=v.tokens?countStrings(rows.map(r=>'\n'+receiptNote(r.records))):undefined;
  if(tokens)rows.forEach((r,i)=>r.addedTokens=tokens.counts[i]);
  const persist=(state:string)=>{
    const summary=bridgeScore(rows);
    writeFileSync(output+'.tmp',JSON.stringify({...meta,state,tokenizer:tokens?.tokenizer,rows,summary},null,2)+'\n',{flag:'wx',mode:0o600});
    renameSync(output+'.tmp',output);
    return summary;
  };
  persist('wire');
  if(live){
    let next=0,unavailable=0,stop=false;
    async function worker(){
      while(!stop&&next<rows.length){
        const r=rows[next++];
        for(const m of r.order){
          if(stop)return;
          const a=await decide(r.entries,v.model!,cli,'lookup',true,cases(r).exit,m==='withReceipt'?r.records:undefined);
          r.attempts[m]=a;
          unavailable=a.issue==='provider'||a.issue==='timeout'?unavailable+1:0;
          if(unavailable>=3)stop=true;
          console.log(persist('running').attempted,r.target,r.id,m,a.issue??a.steps.map(s=>s.action).join('/'));
        }
      }
    }
    await Promise.all([worker(),worker()]);
    if(stop){persist('incomplete');throw new Error('Three consecutive provider errors');}
    verifyBridge(rows,true);
  }
  const summary=persist('complete');
  console.log(JSON.stringify(summary.all));
  if(summary.issues)process.exitCode=1;
}
if(import.meta.main)main().catch(e=>{console.error(e);process.exitCode=2;});
