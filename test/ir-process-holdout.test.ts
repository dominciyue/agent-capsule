import {expect,test} from 'bun:test';
import {holdout,parallelHistory} from '../benchmark/ir/holdout-fixtures.ts';
import {compareHoldout,totals,trial} from '../benchmark/ir/process-holdout.ts';
import {current} from '../benchmark/ir/product.ts';
import {scoreNative} from '../benchmark/ir/process-native.ts';
import type {ProcessCase} from '../benchmark/ir/process-score.ts';
import type {RecordValue} from '../src/types.ts';

test('held-out pairs keep their raw bytes constant and vary the interpretation independently',()=>{
  const batch=holdout(724,2);
  expect(batch).toEqual(holdout(724,2));
  expect(batch).not.toEqual(holdout(725,2));
  expect(batch).toHaveLength(40);
  expect(new Set(batch.map(s=>s.kind)).size).toBe(20);
  expect(new Set(batch.map(s=>s.id)).size).toBe(40);
  const sample=(kind:string)=>batch.find(r=>r.kind===kind)!;
  expect(sample('marked').body).toBe(sample('unmarked').body);
  expect(sample('marked').expected).toBe(0);
  expect(sample('unmarked').expected).toBe('unknown');
  expect(sample('full_frame').desktop!.blocks).toEqual(sample('printed_frame').desktop!.blocks);
  expect(sample('full_frame').expected).toBe(0);
  expect(sample('printed_frame').expected).toBe('unknown');
  expect(sample('split_json').desktop!.blocks).toHaveLength(2);
  expect(sample('outer_zero')).toMatchObject({toolError:true,expected:0});
  const rows=parallelHistory(batch);
  expect(rows[1]).toEqual(batch[0].input);
  expect(rows[batch.length+1]).toEqual(batch.at(-1)!.output);
  expect(rows[batch.length*2+1].type).toBe('event_msg');
  for(const [seed,rounds] of [[-1,1],[1.5,2],[2**32,1],[7,0],[7,1.1],[7,33]])
    expect(()=>holdout(seed,rounds)).toThrow();
});

test('native file scoring rejects invented completions, missing tool errors and extra receipt fields',()=>{
  const s:ProcessCase={id:'a',kind:'outer',body:'raw',expected:0,toolError:true,origin:'capsule-history'};
  const receipt={version:1,callId:'a',state:'exited',exitCode:0,toolError:true};
  const payload={type:'function_call_output',call_id:'a',output:'[Imported pi bash failure]\n[Imported codex exec_command failure]\nraw'};
  const row={type:'response_item',agentGoImport:1,capsuleProcessStatus:receipt,payload};
  const fields=(rows:RecordValue[])=>scoreNative([s],rows,'pi',true).map(i=>i.field);
  expect(fields([row])).toEqual([]);
  expect(fields([{...row,agentGoImport:0}])).toEqual(['receipt']);
  expect(fields([{...row,capsuleProcessStatus:{...receipt,callId:'b'}}])).toEqual(['receipt']);
  expect(fields([{...row,capsuleProcessStatus:{...receipt,sessionId:4}}])).toEqual(['receipt']);
  expect(fields([{...row,capsuleProcessStatus:{version:1,callId:'a',state:'exited',exitCode:0}}])).toEqual(['receipt']);
  expect(fields([{...row,payload:{...payload,capsuleProcessStatus:receipt}}])).toEqual(['payload']);
  expect(fields([row,{type:'event_msg',payload:{type:'exec_command_end',call_id:'a',exit_code:0}}])).toEqual(['invented-event']);
  expect(fields([row,row])).toEqual(['result-count']);
  expect(fields([])).toEqual(['result-count']);
});

test('independent receiver readers reject bad flags, misbound receipt and unreported status changes',()=>{
  const s:ProcessCase={id:'a',kind:'missing',body:'raw',expected:'unknown',origin:'not-recorded'};
  const content=[{type:'text',text:'raw'}];
  const pi={role:'toolResult',toolCallId:'a',isError:false,content,details:{processStatus:{state:'unknown',source:'not-recorded'}}};
  const piFields=(m:RecordValue)=>scoreNative([s],[{type:'message',message:m}],'pi').map(i=>i.field);
  expect(piFields(pi)).toEqual([]);
  expect(piFields({...pi,isError:true})).toEqual(['error']);
  expect(piFields({...pi,details:{processStatus:{state:'exited',exitCode:0,source:'not-recorded'}}})).toEqual(['status']);
  const block={type:'tool_result',tool_use_id:'a',is_error:false,content};
  const claude={type:'user',agentGoImport:1,message:{role:'user',content:[block]},
    capsuleProcessStatus:{version:1,callId:'a',state:'unknown'}};
  const fields=(row:RecordValue)=>scoreNative([s],[row],'claude').map(i=>i.field);
  expect(fields(claude)).toEqual([]);
  expect(fields({...claude,capsuleProcessStatus:{...claude.capsuleProcessStatus,callId:'b'}})).toEqual(['receipt']);
  expect(fields({...claude,message:{role:'user',content:[{...block,is_error:true,content:[]}]}})).toEqual(['output','error']);
});

test('paired review rejects missing observations, incompatible runs and compensating field failures',async()=>{
  // Use the development seed only. Products may have genuine gaps in these
  // probes, so a complete run is distinct from a passing product.
  const sample=await trial(current,724,1,13);
  expect(sample.rows.length).toBe(180);
  expect(new Set(sample.rows.map(r=>r.route)).size).toBe(9);
  await expect(trial(current,724,1,0)).rejects.toThrow('1..128');
  const mock=(field:string)=>{
    const report=structuredClone(sample);
    report.environment.dirty=false; // Synthetic comparison unit, never saved.
    report.extras={};
    for(const row of report.rows)row.failures=[];
    report.rows[0].failures=[field];
    report.summary=totals(report.rows,report.extras);
    return report;
  };
  const first=mock('error'),second=mock('code');
  expect(first.summary.evidenceOnly).toBe(0);
  expect(second.summary.evidenceOnly).toBe(1);
  expect(()=>compareHoldout(first,mock('bogus'))).toThrow('Invalid holdout row');
  expect(()=>compareHoldout(first,mock('receipt'))).toThrow('Invalid holdout row');
  const diff=compareHoldout(first,second);
  expect(diff.improvements).toEqual([first.rows[0].id+'/source/error']);
  expect(diff.regressions).toEqual([first.rows[0].id+'/source/code']);
  expect(()=>compareHoldout(first,{...second,rows:second.rows.slice(1)})).toThrow('Incomplete');
  expect(()=>compareHoldout(first,{...second,rows:[...second.rows].reverse()})).toThrow('Invalid holdout row');
  expect(()=>compareHoldout(first,{...second,seed:725})).toThrow('changed inputs');
  expect(()=>compareHoldout(first,{...second,evaluator:'other'})).toThrow('evaluator');
  expect(()=>compareHoldout(first,{...second,summary:first.summary})).toThrow('summary');
  expect(()=>compareHoldout(first,{...second,environment:{...second.environment,dirty:true}})).toThrow('clean');
  expect(()=>compareHoldout(first,{...second,environment:{...second.environment,pins:'b'.repeat(64)}})).toThrow('pins');
  expect(()=>compareHoldout(first,{...second,batchSize:1,environment:{...second.environment,sources:'b'.repeat(64)}})).toThrow('independently');
  expect(compareHoldout(first,{...first,batchSize:1}).regressions).toEqual([]);
  const extra=mock('error');
  extra.extras={'pi/codex/file/invented-event':2};
  extra.summary=totals(extra.rows,extra.extras);
  expect(compareHoldout(first,extra).regressions).toEqual(['pi/codex/file/invented-event x2']);
},30_000);
