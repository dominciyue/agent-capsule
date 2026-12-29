import {expect,test} from 'bun:test';
import {schedule,validateStages} from '../benchmark/ir/verify.ts';

test('offline plans require all expected observations, including isolated event streams',()=>{
  const compact=schedule(false),full=schedule(true);
  expect(new Set(compact.map(s=>s.name)).size).toBe(11);
  expect(new Set(full.map(s=>s.name)).size).toBe(13);
  expect(full.find(s=>s.name==='receipts-1')!.expected.batches).toBe(28);
  for(const extended of [true,false]){
    const rows=schedule(extended).map(s=>({name:s.name,ms:1,metrics:s.expected}));
    expect(()=>validateStages(extended,rows)).not.toThrow();
    expect(()=>validateStages(!extended,rows)).toThrow();
    expect(()=>validateStages(extended,rows.slice(1))).toThrow();
    expect(()=>validateStages(extended,[...rows].reverse())).toThrow();
    expect(()=>validateStages(extended,[rows[0],...rows])).toThrow();
    for(const metric of ['failed','checks']){
      const changed=structuredClone(rows);
      changed[0].metrics[metric]++;
      expect(()=>validateStages(extended,changed)).toThrow();
    }
    rows[0].ms=-1;
    expect(()=>validateStages(extended,rows)).toThrow();
  }
});
