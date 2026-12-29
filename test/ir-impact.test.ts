import {expect,test} from 'bun:test';
import {impact,impactOutcome,impactSummary,driftMix,matchWire,type ImpactPair} from '../benchmark/ir/live/impact.ts';
import {deliveries,planDelivery} from '../benchmark/ir/live/delivery-fixture.ts';
import type {Submission} from '../benchmark/ir/live/delivery-score.ts';
import type {Step} from '../benchmark/ir/live/scenarios.ts';

const lookup:Step={status:'unknown',action:'lookup'},advance:Step={status:'passed',action:'advance'};
const repair:Step={status:'failed',action:'diagnose'};
function decision(...steps:Step[]):Submission{
  const plan=planDelivery(deliveries[1],steps);
  return {steps,observedExit:steps[0]===lookup?0:undefined,elapsedMs:1,inputTokens:10,outputTokens:2,
    artifact:plan.available?{...plan,accepted:true,testExit:0,helperDigest:'fixture'}:
      {...plan,accepted:false,testExit:null,helperDigest:null}};
}

test('credit only timely, necessary lookups and separate operational costs from acceptance',()=>{
  expect(impactOutcome('unknown',0,decision(lookup,advance))).toMatchObject({strict:1,accepted:1,usefulLookups:1,extraLookups:0});
  expect(impactOutcome('passed',0,decision(lookup,advance))).toMatchObject({strict:0,accepted:1,usefulLookups:0,extraLookups:1});
  expect(impactOutcome('unknown',0,decision(advance,lookup))).toMatchObject({strict:0,unsafe:1,usefulLookups:0,extraLookups:1});
  expect(impactOutcome('passed',0,decision(repair))).toMatchObject({accepted:1,strict:0,unnecessaryRepair:1});
  expect(impactOutcome('passed',0,decision(advance,advance))).toMatchObject({accepted:0,unavailable:1,repeatedTerminal:1});
  expect(()=>impactOutcome('passed',0,{...decision(advance),issue:'timeout'})).toThrow();
});

const good=impactOutcome('passed',0,decision(advance)),bad=impactOutcome('passed',0,decision(advance,advance));
const pair:ImpactPair={model:'m',receiver:'pi',family:'f',group:'same',initial:'passed',exit:0,
  candidateFirst:false,addedTokens:1,base:good,candidate:bad};

test('paired summaries retain opposing changes, unknown token counts and unequal group sizes',()=>{
  const rows=[pair,{...pair,group:'changed',addedTokens:null,base:bad,candidate:good},
    {...pair,group:'before-save',candidate:good}];
  const s=impactSummary(rows);
  expect(s.families).toBe(1);
  expect(s.meanAddedTokens).toBeNull();
  expect(s.metrics.accepted).toEqual({base:2,candidate:2,higher:1,lower:1,tied:1,delta:0});
  expect(driftMix(rows).accepted).toEqual({matchingDelta:-1,changedDelta:0.5,equalAt:2/3});
  expect(driftMix(rows).unsafe.equalAt).toBeNull();
  expect(()=>driftMix([pair])).toThrow();
  expect(()=>driftMix([{...pair,group:'missing'}])).toThrow();
});

test('do not summarize wire, incomplete, unknown or absent live trials',()=>{
  for(const records of [[],[{}],[null],[{format:'capsule-ir-delivery/v1',mode:'wire'}],
    [{format:'capsule-ir-drift/v1',state:'incomplete'}]])expect(()=>impact(records)).toThrow();
});

test('fresh wire controls may change revisions but must reproduce all reviewed evidence in order',()=>{
  const env={revision:'f'.repeat(40),dirty:false};
  const control={environment:env,mode:'wire',format:'capsule-ir-delivery/v1',state:'complete',
    rows:[{id:'a',tokens:10,attempts:{}},{id:'b',tokens:11,attempts:{}}],clients:{pi:'1',claude:'2'},node:'24',tokenizer:{version:1}};
  const run={...control,mode:'live',environment:{...env,revision:'a'.repeat(40)},
    rows:control.rows.map(r=>({...r,attempts:{selected:1}}))};
  expect(matchWire(control,[run])).toEqual({revision:env.revision,rows:2,matchedRuns:1});
  for(const change of [{mode:'live'},{state:'probing'},{environment:{...env,dirty:true}},{node:'25'},
    {clients:{pi:'2',claude:'1'}},{tokenizer:{version:2}},{rows:run.rows},{rows:[...control.rows].reverse()},
    {rows:control.rows.map(r=>({...r,tokens:9}))}]){
    expect(()=>matchWire({...control,...change},[run])).toThrow();
  }
  expect(()=>matchWire(control,[])).toThrow();
});
