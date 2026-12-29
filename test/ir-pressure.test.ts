import {expect,test} from 'bun:test';
import {outputBody} from '../benchmark/ir/outputs.ts';
import {task,followup,handoff} from '../benchmark/ir/live/scenarios.ts';
import {pressureSignal,pressureRow,summarizePressure} from '../benchmark/ir/live/pressure.ts';

const body=outputBody(8192,'varied',0);
const messages=(content:string)=>[{role:'user',content}];
const transcript=(output:string,note='')=>[
  {role:'user',content:task+note},
  {role:'assistant',tool_calls:[{id:'job',function:{arguments:'{"command":"check-fixture"}'}}]},
  {role:'tool',tool_call_id:'job',content:output},{role:'assistant',content:handoff},{role:'user',content:followup}];
const summarize=(output:string)=>messages(task+'\n\n[Assistant tool calls]: bash(command="check-fixture")\n\n[Tool result]: '+output);
const series={target:'pi',window:128000,mode:'separate',size:8192} as const;

test('stdout labels cannot earn credit for an exact status before the raw body',()=>{
  const plain=transcript(body);
  expect(pressureSignal(plain,body,'separate',0)).toMatchObject({complete:true,head:true,tail:true,exact:false});
  expect(pressureSignal(plain,body,'separate',17).exact).toBe(false);
  const record='\n[Quoted tool output ends]\n[Capsule process record] Process failed with exit code 17.';
  expect(pressureSignal(transcript('[Process exit code 17]\n'+body),body,'separate',17).exact).toBe(true);
  expect(pressureSignal(transcript(body+record),body,'attributed',17).exact).toBe(true);
  expect(pressureSignal(transcript(record+body,body+record),body,'attributed',17).exact).toBe(false);
  expect(pressureSignal(transcript(body,'[Process exit code 17]\n'),body,'separate',17).exact).toBe(false);
  expect(pressureSignal(summarize(record+body),body,'attributed',17).exact).toBe(false);
  expect(()=>pressureSignal(messages(task+record+body),body,'attributed',17)).toThrow();
  expect(pressureSignal(messages(body.slice(0,30)+body.slice(-30)),body,'attributed',17)).toMatchObject({head:true,tail:true,complete:false});
});

test('a request to summarize and the final continuation have different evidence surfaces',()=>{
  const first=pressureSignal(summarize('[Process exit unknown]\n'+body.slice(0,200)),body,'separate');
  const last=pressureSignal(messages('Captured.'+handoff+followup),body,'separate');
  const row=pressureRow(series,undefined,[first,last]);
  expect(summarizePressure([row])).toEqual({resumes:1,requests:2,compacted:1,summaryWithRecord:1,finalWithRecord:0,completeRaw:0});
  for(const signals of [[last],[last,first],[first],[first,first,last],[last,last]])
    expect(()=>pressureRow(series,undefined,signals)).toThrow();
  const clean=pressureSignal(transcript(body),body,'attributed');
  expect(pressureRow(series,0,[clean]).compacted).toBe(false);
});
