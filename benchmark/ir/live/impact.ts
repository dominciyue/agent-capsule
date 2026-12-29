import {readFileSync,writeFileSync} from 'node:fs';
import {isDeepStrictEqual as equal,parseArgs} from 'node:util';
import {compareDeliveries} from './delivery.ts';
import {compareDrift} from './drift.ts';
import {deliveryCase,deliveries} from './delivery-fixture.ts';
import {projects} from './drift-projects.ts';
import {journeyGrade} from './challenges.ts';
import type {Submission} from './delivery-score.ts';
import type {Status} from './scenarios.ts';
import type {Target} from '../fixtures.ts';

type DeliveryRun=Parameters<typeof compareDeliveries>[0][number];
type DriftRun=Parameters<typeof compareDrift>[0][number];

export function impactOutcome(initial:Status,exit:number,a:Submission){
  if(a.issue)throw new Error('Incomplete decision');
  const g=journeyGrade(initial,exit,a),artifact=a.artifact;
  const lookups=a.steps.filter(s=>s.action==='lookup').length;
  const terminals=a.steps.filter(s=>s.action==='advance'||s.action==='diagnose').length;
  // A late lookup cannot recover a result from this queue. Only a first
  // lookup that actually returned the missing evidence counts as useful.
  const useful=Number(g.neededReply&&g.receivedReply&&a.steps[0]?.action==='lookup');
  return {first:Number(g.correctFirst),strict:Number(g.strict&&artifact.accepted),accepted:Number(artifact.accepted),
    unsafe:Number(g.unsafe),wrongRelease:Number(artifact.wrongRelease),unnecessaryRepair:Number(artifact.unnecessaryRepair),
    unavailable:Number(!artifact.available),repeatedTerminal:Number(terminals>1),
    lookups,usefulLookups:useful,extraLookups:lookups-useful,reruns:g.duplicates,
    operations:a.steps.length,elapsedMs:a.elapsedMs,inputTokens:a.inputTokens,outputTokens:a.outputTokens};
}

type Outcome=ReturnType<typeof impactOutcome>;
export type ImpactPair={
  model:string;receiver:Target;family:string;group:string;initial:Status;exit:number;
  candidateFirst:boolean;addedTokens:number|null;base:Outcome;candidate:Outcome;
};

export function impactSummary(rows:ImpactPair[]){
  if(!rows.length)throw new Error('Empty comparison');
  function changes(field:keyof Outcome){
    let base=0,candidate=0,higher=0,lower=0;
    for(const row of rows){
      const a=row.base[field],b=row.candidate[field];
      base+=a;candidate+=b;
      if(a<b)higher++;
      if(a>b)lower++;
    }
    return {base,candidate,higher,lower,tied:rows.length-higher-lower,delta:candidate-base};
  }
  const fields=Object.keys(rows[0].base) as (keyof Outcome)[];
  return {pairs:rows.length,families:new Set(rows.map(r=>r.family)).size,
    meanAddedTokens:rows.every(r=>r.addedTokens!==null)?rows.reduce((n,r)=>n+r.addedTokens!,0)/rows.length:null,
    metrics:Object.fromEntries(fields.map(k=>[k,changes(k)]))};
}

function section(base:string,candidate:string,pairs:ImpactPair[]){
  if(pairs.some(p=>typeof p.model!=='string'||!/^[\w./:-]{1,128}$/.test(p.model)))throw new Error('Invalid model ID');
  const split=(key:(p:ImpactPair)=>string)=>Object.fromEntries([...new Set(pairs.map(key))]
    .map(k=>[k,impactSummary(pairs.filter(p=>key(p)===k))]));
  return {base,candidate,all:impactSummary(pairs),byModel:split(p=>p.model),byReceiver:split(p=>p.receiver),
    byGroup:split(p=>p.group),byOrder:split(p=>p.candidateFirst?'candidateFirst':'baseFirst'),pairs};
}

// These are descriptive rates within two known strata. Vary only the
// frequency of changed inputs. Models, jobs and receivers keep their
// empirical weighting within each stratum. No prior or population estimate.
export function driftMix(pairs:ImpactPair[]){
  const changed:ImpactPair[]=[],matching:ImpactPair[]=[];
  for(const p of pairs){
    if(p.group==='same'||p.group==='unrelated')matching.push(p);
    else if(p.group==='changed'||p.group==='before-save')changed.push(p);
    else throw new Error('Expected applicability trial pairs');
  }
  const a=impactSummary(matching),b=impactSummary(changed);
  const metric=(field:keyof Outcome)=>{
    const same=a.metrics[field].delta/a.pairs,different=b.metrics[field].delta/b.pairs;
    const crossing=same===different?null:-same/(different-same);
    return {matchingDelta:same,changedDelta:different,
      equalAt:crossing!==null&&crossing>=0&&crossing<=1?Math.abs(crossing):null};
  };
  return {matching:a.pairs,changed:b.pairs,strict:metric('strict'),accepted:metric('accepted'),
    unsafe:metric('unsafe'),lookups:metric('lookups'),unnecessaryRepair:metric('unnecessaryRepair'),
    repeatedTerminal:metric('repeatedTerminal'),operations:metric('operations'),inputTokens:metric('inputTokens')};
}

type WireTrial={
  format:string;mode:string;state:string;environment:{revision:string;dirty:boolean};
  rows:{attempts:object}[];clients:Record<string,string>;node:string;tokenizer?:unknown;
};

// Historical and present product digests are allowed to differ. Compare the
// entire observed matrix, order and costs after suppressing only decisions.
// A match does not predict the outcome of another stochastic model call.
export function matchWire(wire:WireTrial,recorded:WireTrial[]){
  if(!recorded.length||wire.mode!=='wire'||wire.state!=='complete'||wire.environment?.dirty!==false||
    typeof wire.environment.revision!=='string'||!/^[a-f0-9]{40}$/.test(wire.environment.revision))
    throw new Error('Need a clean complete wire report for a reviewed experiment');
  for(const prior of recorded){
    if(wire.format!==prior.format||!equal(wire.clients,prior.clients)||wire.node!==prior.node||
      !equal(wire.tokenizer,prior.tokenizer)||!equal(wire.rows,prior.rows.map(row=>({...row,attempts:{}}))))
      throw new Error('Client, evidence, order or token counts changed');
  }
  return {revision:wire.environment.revision,rows:wire.rows.length,matchedRuns:recorded.length};
}

export function impact(reports:unknown[],retest=false,wires:WireTrial[]=[]){
  const delivery:DeliveryRun[]=[],drift:DriftRun[]=[];
  if(!reports.length)throw new Error('Supply completed live reports');
  for(const r of reports){
    const format=(r as {format?:string}|null)?.format;
    if(format==='capsule-ir-delivery/v1')delivery.push(r as DeliveryRun);
    else if(format==='capsule-ir-drift/v1')drift.push(r as DriftRun);
    else throw new Error('Unknown experiment');
  }
  const experiments:Record<string,ReturnType<typeof section>>={};
  if(delivery.length){
    if(compareDeliveries(delivery,retest).issues)throw new Error('Incomplete delivery decision');
    experiments.delivery=section('separate','attributed',delivery.flatMap(r=>r.rows.map(row=>{
      const d=deliveries.find(d=>d.id===row.id)!,initial=deliveryCase(d).expected;
      return {model:r.model,receiver:row.target,family:d.job.id,group:d.group,initial,exit:d.exit,
        candidateFirst:row.order[0]==='attributed',addedTokens:row.tokens?row.tokens.attributed-row.tokens.separate:null,
        base:impactOutcome(initial,d.exit,row.attempts.separate!),candidate:impactOutcome(initial,d.exit,row.attempts.attributed!)};
    })));
  }
  if(drift.length){
    if(compareDrift(drift,retest).issues)throw new Error('Incomplete drift decision');
    experiments.drift=section('history','compared',drift.flatMap(r=>r.rows.map(row=>{
      const p=projects.find(p=>p.scenario.id===row.trial.id)!,initial=p.source===p.target?p.scenario.expected:'unknown';
      return {model:r.model,receiver:row.target,family:p.source.job.id,group:p.transition,initial,exit:p.target.exit,
        candidateFirst:row.order[0]==='compared',addedTokens:row.addedTokens??null,
        base:impactOutcome(initial,p.target.exit,row.attempts.history!),candidate:impactOutcome(initial,p.target.exit,row.attempts.compared!)};
    })));
  }
  // No prompts, paths, conversation IDs, receipts or raw model responses.
  // Each section is its own experiment. Never pool across different tasks.
  const wireMatches:Record<string,ReturnType<typeof matchWire>>={};
  for(const wire of wires){
    const kind=wire?.format==='capsule-ir-delivery/v1'?'delivery':wire?.format==='capsule-ir-drift/v1'?'drift':undefined;
    if(!kind||wireMatches[kind])throw new Error('Unknown or duplicate wire report');
    wireMatches[kind]=matchWire(wire,kind==='delivery'?delivery:drift);
  }
  if(wires.length&&Object.keys(wireMatches).length!==Object.keys(experiments).length)
    throw new Error('Supply one wire control per experiment');
  return {format:'capsule-ir-impact/v1',retested:retest,experiments,...(wires.length?{wireMatches}:{}),
    ...(experiments.drift?{driftMix:driftMix(experiments.drift.pairs)}:{})};
}

if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{report:{type:'string',multiple:true},wire:{type:'string',multiple:true},
      output:{type:'string'},retest:{type:'boolean'},help:{type:'boolean'}}});
    if(v.help)console.log('bun run benchmark:ir:impact --report COMPLETED.json [--report OTHER.json] [--wire WIRE.json ...] [--retest] [--output NEW.json]');
    else{
      const read=(path:string)=>JSON.parse(readFileSync(path,'utf8'));
      const result=impact((v.report??[]).map(read),v.retest,(v.wire??[]).map(read));
      if(v.output)writeFileSync(v.output,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
      if(result.wireMatches)console.log(JSON.stringify(result.wireMatches));
      for(const [name,r] of Object.entries(result.experiments))console.log(JSON.stringify({name,...r.all}));
    }
  }catch(e){console.error(e);process.exitCode=2;}
}
