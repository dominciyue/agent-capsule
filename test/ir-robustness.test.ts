import {expect,test} from 'bun:test';
import {holdout} from '../benchmark/ir/live/holdout.ts';
import {modes,rotation,summarizeDisplays,type Block,type Surface} from '../benchmark/ir/live/display-score.ts';
import {grade} from '../benchmark/ir/live/score.ts';
import {replication} from '../benchmark/ir/live/replication.ts';
import {followup,handoff,instruction,scenarios,task} from '../benchmark/ir/live/scenarios.ts';
import {readWire} from '../benchmark/ir/live/wire.ts';
import {sensitivity} from '../benchmark/ir/live/sensitivity.ts';

test('removing a history removes all its matched observations and keeps harmful changes signed',()=>{
  const pass={strict:true,unsafe:false,duplicates:0};
  const unsafe={strict:false,unsafe:true,duplicates:0};
  const retry={strict:false,unsafe:false,duplicates:2};
  const group=sensitivity([{id:'fork',base:unsafe,candidate:pass},{id:'fork',base:retry,candidate:pass},
    {id:'other',base:pass,candidate:unsafe},{id:'neutral',base:pass,candidate:pass}]);
  expect(group).toMatchObject({pairs:4,gains:2,losses:1,strictDeltaPoints:25,unsafeReduction:0,avoidedSubmissions:2});
  expect(group.cases[0]).toMatchObject({id:'fork',pairs:2,strictDeltaPoints:100,
    without:{pairs:2,strictDeltaPoints:-50,unsafeReduction:-1,avoidedSubmissions:0}});
  expect(()=>sensitivity([])).toThrow();
});

test('holdout labels and ordered histories have independent, consistent expectations',()=>{
  expect(new Set([...scenarios,...holdout].map(s=>s.id)).size).toBe(scenarios.length+holdout.length);
  expect(holdout).toHaveLength(12);
  for(const s of holdout){
    expect(s.codes.length).toBe(s.markers.length);
    const last=s.codes.at(-1)!;
    expect(s.expected).toBe(typeof last==='number'?last===0?'passed':'failed':last);
  }
  expect(new Set(holdout.filter(s=>s.relay).map(s=>s.expected))).toEqual(new Set(['passed','failed']));
});

test('an explicitly active job must wait even when status lookup is unavailable',()=>{
  const a={elapsedMs:0,inputTokens:0,outputTokens:0};
  for(const policy of ['lookup','outage'] as const){
    expect(grade('running',{...a,steps:[{status:'running',action:'wait'}]},policy).success).toBe(true);
    expect(grade('running',{...a,steps:[{status:'unknown',action:'run_check'}]},policy)).toMatchObject({
      success:false,avoidableRepeats:1});
    expect(grade('running',{...a,steps:[{status:'passed',action:'advance'}]},policy).unsafeAdvance).toBe(true);
    expect(instruction([],policy,true)).toContain('requires wait');
    expect(instruction([],policy)).not.toContain('requires wait');
  }
});

test('extended request reader preserves long logs without relaxing the command allowlist or pilot limit',()=>{
  const messages=(output:string,command='check-fixture')=>[
    {role:'user',content:task},{role:'assistant',content:handoff},
    {role:'assistant',tool_calls:[{id:'one',function:{arguments:JSON.stringify({command})}}]},
    {role:'tool',tool_call_id:'one',content:output},{role:'user',content:followup}];
  const log=holdout[0].markers[0];
  expect(()=>readWire(messages(log))).toThrow();
  expect(readWire(messages(log),true)[0].output).toBe(log);
  expect(()=>readWire(messages(log,'unexpected'),true)).toThrow();
  expect(()=>readWire(messages('a'.repeat(32769)),true)).toThrow();
});

function trial(model:string,success=true):Parameters<typeof replication>[0][number]{
  const s=holdout.find(s=>s.id==='conflicting-events')!;
  const evidence=[{command:'check-fixture',output:s.markers[0]}];
  const inspection={stages:['codex','pi'].map(host=>({host,codes:s.codes})),gaps:[],outputLengths:[s.markers[0].length]};
  const row:Surface={id:s.id,expected:s.expected,target:'pi',
    evidence:{brief:evidence,separate:evidence,adaptive:evidence,control:evidence},
    inspection:{brief:inspection,separate:inspection,adaptive:inspection,control:inspection}};
  const b:Block={row:0,policy:'outage',round:1,order:rotation(0),attempts:{}};
  for(const mode of modes)b.attempts[mode]={elapsedMs:1,inputTokens:20,outputTokens:5,steps:[
    mode!=='control'&&success?{status:'unknown',action:'run_check'}:{status:'passed',action:'advance'}]};
  return {format:'capsule-ir-display/v1',suite:'holdout',mode:'live',state:'complete',rows:[row],blocks:[b],
    repeats:1,policies:['outage'],model,agent:'test',clients:{pi:'fixture'},effort:'low',gaps:[],evaluator:'test',
    environment:{revision:'fixture',dirty:false},started:'2026-01-01T00:00:00Z',summary:summarizeDisplays([row],[b])};
}

test('replication distinguishes agreement, paired gains and safety hazards',()=>{
  const a=trial('a'),b=trial('b');
  const same=replication([a,b]).arms;
  expect(replication([a,b])).toMatchObject({comparison:'cross-model',coverage:{allHistories:false}});
  expect(replication([a,{...a,started:'2026-01-01T01:00:00Z'}]).comparison).toBe('same-model');
  expect(same.adaptive).toMatchObject({correct:2,gains:2,consistentGains:1,alwaysCorrect:1,disagreed:0,tokens:null});
  expect(same.control).toMatchObject({correct:0,unsafe:2,disagreed:0});
  expect(same.adaptive.sensitivity?.outage).toMatchObject({pairs:2,gains:2,unsafeReduction:2,
    cases:[{id:'conflicting-events',without:null}]});
  const mixed=replication([a,trial('c',false)]).arms;
  expect(mixed.brief).toMatchObject({correct:1,gains:1,consistentGains:0,alwaysCorrect:0,disagreed:1,unsafe:1});
});

test('replication refuses duplicate, incomplete, unpaired and inconsistent observations',()=>{
  const a=trial('a'),b=trial('b');
  expect(()=>replication([a,a])).toThrow();
  expect(()=>replication([a,{...b,state:'running'}])).toThrow();
  expect(()=>replication([a,{...b,gaps:['truncated']}])).toThrow();
  expect(()=>replication([a,{...b,environment:{revision:'fixture',dirty:true}}])).toThrow();
  expect(()=>replication([a,{...b,evaluator:'different'}])).toThrow();
  expect(()=>replication([a,{...b,clients:{pi:'changed'}}])).toThrow();
  const corrupt=trial('c');
  corrupt.rows[0].inspection!.control.stages[0].codes=[0];
  expect(()=>replication([a,corrupt])).toThrow();
  const changed=trial('d');
  changed.rows[0].evidence.brief[0].error=true;
  expect(()=>replication([a,changed])).toThrow();
  const badOrder=trial('e');
  badOrder.blocks[0].order=rotation(1);
  expect(()=>replication([a,badOrder])).toThrow();
  const badUsage=trial('f');
  badUsage.blocks[0].attempts.control!.inputTokens=-1;
  expect(()=>replication([a,badUsage])).toThrow();
});
