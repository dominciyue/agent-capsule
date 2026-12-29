import {expect,test} from 'bun:test';
import {outputBody} from '../benchmark/ir/outputs.ts';
import {measureVisibility,visibilitySummary} from '../benchmark/ir/live/visibility.ts';
import {readWire} from '../benchmark/ir/live/wire.ts';
import {task,followup,handoff} from '../benchmark/ir/live/scenarios.ts';

const input={mode:'selected',size:128,shape:'varied',target:'pi'} as const;
const body=outputBody(128,input.shape,0);
const entries=(output:string,error?:boolean)=>[{command:'check-fixture',output,...(error===undefined?{}:{error})}];

test('visibility separates a missing exit from a failure and counts truncation independently',()=>{
  const record=measureVisibility(input,[entries(body),entries(body,true),entries(body)],body);
  expect(record).toMatchObject({distinct:2,failureVsZero:true,zeroVsAbsent:false,failureVsAbsent:true});
  expect(JSON.stringify(record)).not.toContain(body);
  const clipped=measureVisibility(input,[entries(body.slice(0,32)),entries(body),entries(body.slice(-32))],body);
  expect(clipped.observations.map(r=>[r.head,r.tail,r.complete])).toEqual([[true,false,false],[true,true,true],[false,true,false]]);
  expect(visibilitySummary([record,clipped])).toEqual({contrasts:2,requests:6,distinguishable:1,failureVsZero:2,
    zeroVsAbsent:1,expectedBodies:6,completeBodies:4});
  expect(()=>measureVisibility(input,[entries(body)],body)).toThrow();
  expect(()=>measureVisibility({...input,mode:'calls'},Array(3).fill(entries('[omitted] '+body.slice(-32))),body)).toThrow();
  expect(()=>measureVisibility({...input,mode:'calls'},Array(3).fill(entries('[omitted] '+body.slice(48,80))),body)).toThrow();
  expect(()=>measureVisibility(input,Array(3).fill(entries(body+body)),body)).toThrow();
  expect(()=>measureVisibility({...input,mode:'text'},[[],entries(body),[]],body)).toThrow();
  expect(measureVisibility({...input,mode:'text'},[[],[],[]],body).distinct).toBe(1);
});

test('only the isolated large-output profile raises the provider result size limit',()=>{
  const payload='x'.repeat(32769);
  const request=[{role:'user',content:task},
    {role:'assistant',tool_calls:[{id:'one',function:{arguments:JSON.stringify({command:'check-fixture'})}}]},
    {role:'tool',tool_call_id:'one',content:payload},{role:'assistant',content:handoff},{role:'user',content:followup}];
  expect(()=>readWire(request)).toThrow();
  expect(()=>readWire(request,true)).toThrow();
  expect(readWire(request,'large')).toEqual(entries(payload));
  expect(()=>readWire(request.map(m=>m.role==='tool'?{...m,content:'y'.repeat(2*1024*1024+1)}:m),'large')).toThrow();
});
