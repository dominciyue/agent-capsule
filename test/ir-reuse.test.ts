import {expect,test} from 'bun:test';
import {frameBytes} from '../src/binary-frames.ts';
import {compressionTrial,encodeReuse,decodeReuse,reuseMatrix} from '../benchmark/ir/reuse.ts';

const a='💡 escaped "line" \\server\n'.repeat(20);
const b='second output '.repeat(24);
const bytes=Buffer.from(JSON.stringify([a,b,a,b,a]));
const {packet}=encodeReuse(bytes,[a,b]);

test('standard compressor controls decode both the original bundle and the reuse envelope',()=>{
  const trials=compressionTrial(bytes,packet);
  expect(new Set(trials.map(c=>c.name)).size).toBe(5);
  for(const c of trials){
    expect(c.standard.bytes).toBeGreaterThan(0);
    expect(c.packet.bytes).toBeGreaterThan(0);
  }
});

test('reused bytes refer only to earlier decoded output and hints cannot add private data',()=>{
  expect(encodeReuse(bytes,[a,b,a]).copies).toBe(3);
  for(const hints of [[],[a],[b,a],[a.slice(0,240),a,b],['unmatched'.repeat(100)],['short']]){
    const {packet}=encodeReuse(bytes,hints);
    expect(decodeReuse(packet)).toEqual(bytes);
    expect(packet.includes('unmatched')).toBe(false);
  }
  const repeated=Buffer.from('a'.repeat(128*270));
  const capped=encodeReuse(repeated,['a'.repeat(128)]);
  expect(capped.copies).toBe(256);
  expect(decodeReuse(capped.packet)).toEqual(repeated);
});

test('decoder rejects forward, overlapping, fractional, missing, extra and corrupt bytes',()=>{
  const offset=12+packet.readUInt32BE(8);
  const h=JSON.parse(packet.toString('utf8',12,offset));
  const changed=(delta:object)=>Buffer.concat([packet.subarray(0,8),frameBytes({...h,...delta}),packet.subarray(offset)]);
  const [first,second]=h.copies;
  for(const patch of [{size:2**31},{size:h.size-1},{copies:null},{copies:[second,first]},
    {copies:[first,first]},{copies:[{...first,from:first.to}]},{copies:[{...first,from:-1}]},
    {copies:[{...first,length:0}]},{copies:[{...first,to:256.25}]},{copies:[{...first,to:h.size}]}])
    expect(()=>decodeReuse(changed(patch))).toThrow();
  const corrupt=Buffer.from(packet);
  corrupt[corrupt.length-1]^=1;
  for(const p of [Buffer.alloc(0),packet.subarray(1),packet.subarray(0,-1),Buffer.concat([packet,Buffer.from('!')]),corrupt])
    expect(()=>decodeReuse(p)).toThrow();
});

test('real full archives can share repeated output and omitted results cannot supply a dictionary',async()=>{
  const rows=await reuseMatrix([512]);
  expect(rows.length).toBe(8);
  for(const row of rows){
    expect(row.copies).toBe(row.mode==='calls'?0:4);
    if(row.mode==='calls')expect(row.chooseSmaller).toBe(row.standard);
    if(row.mode==='archive')expect(row.packet).toBeLessThan(row.standard);
  }
},30000);
