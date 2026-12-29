import {expect,test} from 'bun:test';
import {encodeRuns,decodeRuns,type Runs} from '../benchmark/ir/spans.ts';

const [a,b,c,d]=['a','b','c','d'].map(s=>s.repeat(64));

test('ordered copies recover an unchanged middle between a corrected first prompt and appended tail',()=>{
  const before=[a,b,c,b,c],after=[d,b,c,b,c,a];
  const encoded=encodeRuns(before,after);
  expect(encoded).toEqual({length:6,spans:[{insert:[d]},{copy:1,count:4},{insert:[a]}]});
  expect(decodeRuns(before,encoded)).toEqual(after);
  expect(encodeRuns([a,a,a],[a,a,a,a]).spans).toEqual([{copy:0,count:3},{insert:[a]}]);
});

test('every pair of short vectors over repeated IDs round-trips exactly',()=>{
  let alphabet:string[][]=[[]];
  for(let n=0;n<5;n++)alphabet=[[],...alphabet.flatMap(s=>[[...s,a],[...s,b]])];
  expect(alphabet).toHaveLength(63);
  for(const before of alphabet)for(const after of alphabet)
    expect(decodeRuns(before,encodeRuns(before,after))).toEqual(after);
});

test('malformed, overlapping, out-of-order or unbounded intervals cannot request an allocation',()=>{
  const copy={copy:0,count:1};
  const bad:Runs[]=[
    {length:1,spans:[]},{length:0,spans:[copy]},{length:-1,spans:[]},
    {length:Number.MAX_SAFE_INTEGER,spans:[copy]},
    {length:2,spans:[copy,copy]},{length:2,spans:[{copy:1,count:1},copy]},
    {length:1,spans:[{copy:-1,count:1}]},{length:1,spans:[{copy:0,count:0}]},
    {length:1,spans:[{copy:0,count:1.5}]},{length:1,spans:[{copy:2,count:1}]},
    {length:1,spans:[{copy:0,count:Number.MAX_SAFE_INTEGER}]},
    {length:1,spans:[{insert:[]}]},{length:1,spans:[{insert:[a,b]}]},{length:1,spans:[{insert:['bad']}]}];
  for(const r of bad)expect(()=>decodeRuns([a,b],r)).toThrow();
  expect(()=>decodeRuns([a],{length:1,spans:[{...copy,insert:[a]}]})).toThrow();
  expect(()=>encodeRuns([a,'bad'],[])).toThrow();
});
