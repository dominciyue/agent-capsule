import {expect,test} from 'bun:test';
import {compareExecution,executionScope,type Invocation} from '../benchmark/ir/execution-scope.ts';

test('a matching file digest requires a stable, declared invocation to support reuse',()=>{
  const files={version:1 as const,files:3,digest:'a'.repeat(64)};
  const context:Invocation={runtime:'v24.0.0',argument:'normal',region:'first',policy:'strict'};
  const a={files,context,complete:true,stable:true};
  expect(compareExecution(a,structuredClone(a))).toBe('matching');
  for(const c of [{...context,runtime:'v24.0.1'},{...context,argument:'strict' as const},
    {...context,region:'second' as const},{...context,policy:'relaxed' as const}])
    expect(compareExecution(a,{...a,context:c})).toBe('changed');
  for(const partial of [{complete:false},{stable:false},{context:undefined},{context:{...context,runtime:'unknown'}},
    {files:undefined},{context:{...context,extra:true}},{files:{...files,digest:'invalid'}}]){
    expect(compareExecution(a,{...a,...partial})).toBe('unverified');
    expect(compareExecution({...a,...partial},a)).toBe('unverified');
  }
});

test('actual exits can reverse with unchanged bytes and an incomplete scope forces a new check',async()=>{
  await expect(executionScope([])).rejects.toThrow();
  await expect(executionScope(['same','same'])).rejects.toThrow();
  const report=await executionScope(['same','argument','incomplete','unstable','equivalent']);
  expect(report.summary.scope).toMatchObject({n:20,wrong:0,reused:4,rechecked:16,equalOutcomeRechecks:4});
  expect(report.summary.files).toMatchObject({wrong:8,falsePass:4,falseFailure:4});
  expect(report.summary.filesAfter).toMatchObject({wrong:12,falsePass:6,falseFailure:6});
  for(const r of report.rows.filter(r=>r.change==='argument')){
    expect(r.checked).not.toBe(r.now);
    expect(r.files).toBe('matching');
    expect(r.scope).toBe('changed');
  }
  const rendered=JSON.stringify(report);
  for(const forbidden of ['IR_GATE_MODE','first/limit.json','validate.mjs','policy.json','digest'])
    expect(rendered).not.toContain(forbidden);
},45_000);
