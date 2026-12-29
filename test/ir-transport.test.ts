import {test,expect} from 'bun:test';
import {createHash} from 'node:crypto';
import {canonical} from '../src/object-format.ts';
import {frameBytes} from '../src/binary-frames.ts';
import {encodeManifest,decodeManifest} from '../benchmark/ir/manifest-delta.ts';
import {pack,unpack} from '../benchmark/ir/transport.ts';

const digest=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');
const image=(ids:string)=>Buffer.from(canonical({kind:'image',version:1,native:[...ids].map(digest),
  view:{messages:[...ids].reverse().map(digest),note:'preserve unrelated fields'}}));

for(const codec of ['edges','runs'] as const){
  test(codec+' reconstructs empty, overlapping, duplicated and replaced indices from the right base',()=>{
    for(const before of ['','a','aa','aba','abc'])for(const after of ['','a','aa','aba','dbc','abd','abca']){
      const base=image(before),target=image(after),patch=encodeManifest(base,target,codec);
      expect(decodeManifest(base,patch,digest(target))).toEqual(target);
      expect(()=>decodeManifest(image('wrong'),patch,digest(target))).toThrow();
      expect(()=>decodeManifest(base,patch,digest('wrong'))).toThrow();
    }
  });

  test(codec+' detects damaged packet headers, truncated bytes and ambiguous root offsets',()=>{
    const base=image('aba'),target=image('abca');
    const bundle=Buffer.concat([Buffer.from([0,255,3]),target,Buffer.from('suffix')]);
    const packet=pack(base,target,bundle,codec);
    expect(unpack(base,packet)).toEqual(bundle);
    expect(()=>pack(base,target,Buffer.concat([bundle,target]),codec)).toThrow();
    expect(()=>pack(base,target,base,codec)).toThrow();
    expect(()=>unpack(image('other'),packet)).toThrow();
    const end=12+packet.readUInt32BE(8);
    const h=JSON.parse(packet.toString('utf8',12,end));
    for(const patch of [{version:2},{offset:-1},{offset:h.offset+1},{offset:0.5},{size:h.size+1},
      {size:Number.MAX_SAFE_INTEGER},{base:digest('bad')},{target:digest('bad')},{original:digest('bad')}]){
      const damaged=Buffer.concat([packet.subarray(0,8),frameBytes({...h,...patch}),packet.subarray(end)]);
      expect(()=>unpack(base,damaged)).toThrow();
    }
    for(const length of [0,8,11,end-1,end,packet.length-1])expect(()=>unpack(base,packet.subarray(0,length))).toThrow();
    const changed=Buffer.from(packet);
    changed[changed.length-1]^=1;
    expect(()=>unpack(base,changed)).toThrow();
  });
}

test('edge codec rejects overlapping copies and invalid inserted IDs before manifest reconstruction',()=>{
  const base=image('aba'),target=image('abc');
  const patch=JSON.parse(encodeManifest(base,target).toString('utf8'));
  for(const change of [{head:3,tail:1},{tail:-1},{head:1.5},{insert:['short']},{insert:null}]){
    const bytes=Buffer.from(canonical({...patch,native:{...patch.native,...change}}));
    expect(()=>decodeManifest(base,bytes,digest(target))).toThrow();
  }
});
