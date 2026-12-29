import {expect,test} from 'bun:test';
import {stream,synchronize} from '../benchmark/ir/sync.ts';

test('a delayed receiver sees the selected sibling and all earlier corrections',()=>{
  const {initial,deltas}=stream(8,13);
  expect(initial).toHaveLength(8);
  expect(deltas[3].change).toBe('fork');
  expect(deltas[3].expected).not.toContain('New request 3.');
  expect(deltas[3].expected.at(-1)).toBe('Checkpoint 4.');
  expect(deltas[5].change).toBe('edit');
  expect(deltas[7].expected[0]).toBe('Corrected request 6.');
  expect(deltas.at(-1)!.expected[0]).toBe('Corrected request 12.');
  for(const [size,steps] of [[3,12],[6,0],[16,65],[8194,1]])expect(()=>stream(size,steps)).toThrow();
});

test('delta streams use each receiver’s last acknowledged root and drain a partial final batch',async()=>{
  await expect(synchronize(16,6,[0])).rejects.toThrow();
  await expect(synchronize(16,6,[1,1])).rejects.toThrow();
  const result=await synchronize(60,9,[1,4,9]);
  expect(result.captures).toHaveLength(9);
  expect(result.captures.some(c=>c.native>1)).toBe(true);
  expect(result.summary.map(r=>r.updates)).toEqual([9,3,1]);
  expect(result.rows.filter(r=>r.period===4).map(r=>r.step)).toEqual([4,8,9]);
  for(const r of result.summary){
    expect(r.chooseSmaller).toBeLessThanOrEqual(Math.min(r.standard,r.patch,r.runs));
    expect(r.chooseSmallerGzip).toBeLessThanOrEqual(Math.min(r.gzip,r.patchGzip,r.runsGzip));
  }
  expect(result.summary[2].runs).toBeLessThan(result.summary[2].patch);
},60_000);
