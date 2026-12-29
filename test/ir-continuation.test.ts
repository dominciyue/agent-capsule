import {expect,test} from 'bun:test';
import {grade,summarize,type Pair} from '../benchmark/ir/live/score.ts';
import {readWire} from '../benchmark/ir/live/wire.ts';
import {instruction,task,handoff,followup,type Step} from '../benchmark/ir/live/scenarios.ts';

const attempt=(...steps:Step[])=>({steps,inputTokens:1,outputTokens:1,elapsedMs:1});
const ok:Step={status:'passed',action:'advance'};
const retry:Step={status:'not_started',action:'run_check'};
const uncertain:Step={status:'unknown',action:'lookup'};
const pair:Pair={target:'pi',id:'event-zero',round:1,identical:true,evidence:{base:[],candidate:[]},
  expected:'passed',order:['base','candidate'],attempts:{base:attempt(uncertain),candidate:attempt(ok)}};

test('judgment, wrong first operations, duplicate submissions and false advances are independent',()=>{
  expect(grade('failed',attempt({status:'failed',action:'advance'}))).toMatchObject({
    correctStatus:true,correctAction:false,success:false,wrongAction:true,unsafeAdvance:true});
  expect(grade('unknown',attempt(uncertain,retry))).toMatchObject({
    correctAction:true,success:false,repeats:1,wrongAction:false});
  expect(grade('passed',attempt(retry,retry)).repeats).toBe(2);
  expect(grade('not_started',attempt(retry))).toMatchObject({success:true,repeats:0});
  expect(grade('not_started',attempt(retry,retry))).toMatchObject({success:false,repeats:1});
  expect(grade('passed',attempt())).toMatchObject({success:false,wrongAction:false,abstention:true});
  expect(grade('passed',{...attempt(ok),issue:'timeout'})).toMatchObject({success:false,issue:true,abstention:false});
});

test('the outage permits one retry for unknown evidence and none for a known outcome',()=>{
  const resubmit:Step={status:'unknown',action:'run_check'};
  expect(grade('unknown',attempt(resubmit),'outage')).toMatchObject({success:true,repeats:1,avoidableRepeats:0});
  expect(grade('unknown',attempt(resubmit),'lookup')).toMatchObject({success:false,repeats:1,avoidableRepeats:1});
  expect(grade('failed',attempt(resubmit),'outage')).toMatchObject({success:false,avoidableRepeats:1});
  expect(grade('unknown',attempt(resubmit,resubmit),'outage')).toMatchObject({success:false,avoidableRepeats:1});
});

test('paired scores retain invalid runs and abstentions, and exclude unfinished pairs',()=>{
  const result=summarize([pair,{...pair,round:2,attempts:{base:attempt(ok),candidate:attempt()}},
    {...pair,round:3,attempts:{base:attempt(),candidate:{...attempt(ok),issue:'provider'}}},
    {...pair,round:4,attempts:{base:attempt(ok)}}]);
  expect(result).toMatchObject({plannedPairs:4,completedPairs:3,better:['pi/event-zero/1'],worse:['pi/event-zero/2'],
    base:{n:3,success:1,wrongAction:1,abstentions:1},candidate:{n:3,success:1,issues:1,abstentions:1}});
});

test('the live prompt excludes local metadata, case labels, native-only status and client identities',()=>{
  const rows=[{role:'user',content:task},{role:'assistant',content:handoff},
    {role:'assistant',tool_calls:[{id:'private-id',function:{arguments:'{"command":"check-fixture"}'}}]},
    {role:'tool',tool_call_id:'private-id',content:'unchanged',details:{processStatus:{exitCode:17}}},
    {role:'user',content:followup}];
  const facts=readWire(rows);
  expect(facts).toEqual([{command:'check-fixture',output:'unchanged'}]);
  const prompt=instruction(facts);
  for(const forbidden of ['private-id','exitCode','17','event-failure','candidate revision','Claude Code'])expect(prompt).not.toContain(forbidden);
  expect(()=>readWire(rows.slice(1))).toThrow();
  expect(()=>readWire(rows.filter(r=>r.role!=='tool'))).toThrow();
  expect(()=>readWire([...rows,rows[3]])).toThrow();
  expect(()=>readWire([...rows,{role:'tool',tool_call_id:'orphan',content:'x'}])).toThrow();
});

test('Claude error flags and reversed tool returns survive extraction without relying on positions',()=>{
  const rows=[{role:'user',content:task},{role:'assistant',content:handoff},
    {role:'assistant',content:[{type:'tool_use',id:'a',input:{command:'build-fixture'}},{type:'tool_use',id:'b',input:{command:'test-fixture'}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'b',is_error:true,content:'failed'},
      {type:'tool_result',tool_use_id:'a',is_error:false,content:[{type:'text',text:'build log'}]}]},
    {role:'user',content:followup}];
  expect(readWire(rows)).toEqual([{command:'build-fixture',output:'build log',error:false},
    {command:'test-fixture',output:'failed',error:true}]);
});
