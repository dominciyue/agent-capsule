import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {gzipSync} from 'node:zlib';
import {frameBytes} from '../../src/binary-frames.ts';
import {encodeManifest,decodeManifest} from './manifest-delta.ts';
import {timeline,changes,type Change} from './append.ts';
import {fixture} from './fixtures.ts';
import {withProduct} from './run.ts';
import {current,provenance} from './product.ts';

const magic=Buffer.from('IRPATCH1');
const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const valid=(n:number)=>Number.isSafeInteger(n)&&n>=0;

// Only the benchmark writes this envelope. A recipient first reconstructs
// the exact original bytes. The standard import path still validates every
// object and the receiver's original base graph.
export function pack(base:Buffer,target:Buffer,bundle:Buffer,codec:'edges'|'runs'='edges'){
  const offset=bundle.indexOf(target);
  if(offset<0||bundle.indexOf(target,offset+1)!==-1)throw new Error('Expected one root payload');
  const patch=encodeManifest(base,target,codec);
  const header=frameBytes({version:1,offset,size:patch.length,base:digest(base),target:digest(target),original:digest(bundle)});
  return Buffer.concat([magic,header,bundle.subarray(0,offset),patch,bundle.subarray(offset+target.length)]);
}

export function unpack(base:Buffer,transport:Buffer){
  if(transport.length<12||!transport.subarray(0,8).equals(magic))throw new Error('Invalid experimental transport');
  const size=transport.readUInt32BE(8),first=12+size;
  if(size>4096||first>transport.length)throw new Error('Invalid experimental header');
  const h=JSON.parse(transport.toString('utf8',12,first));
  if(h?.version!==1||h.base!==digest(base)||!valid(h.offset)||!valid(h.size)||h.offset>transport.length-first||
    h.size>transport.length-first-h.offset)throw new Error('Incompatible experimental transport');
  const start=first+h.offset,end=start+h.size;
  const root=decodeManifest(base,transport.subarray(start,end),h.target);
  const reconstructed=Buffer.concat([transport.subarray(first,start),root,transport.subarray(end)]);
  if(digest(reconstructed)!==h.original)throw new Error('Different reconstructed bundle bytes');
  return reconstructed;
}

export async function transportMatrix(size:number,padding:number,selection:readonly Change[]=changes){
  if(!selection.length||new Set(selection).size!==selection.length||selection.some(m=>!changes.includes(m)))
    throw new Error('Invalid transport matrix');
  return withProduct(current,async(root,api)=>{
    const f=fixture(join(root,'sender'),api);
    const originalRows=timeline(size,padding,'append').base;
    const first=f.source('pi',originalRows),before=f.store.get(first),full=f.path('base')+'.capsule';
    await api.createBundle(f.store,first,full);
    const rows=[];
    for(const change of selection){
      const {added,rewrite}=timeline(size,padding,change);
      const next=f.source('pi',rewrite?added:[...originalRows,...added]),after=f.store.get(next);
      const path=f.path('delta')+'.capsule';
      await api.createBundle(f.store,next,path,first);
      const bytes=readFileSync(path),start=performance.now();
      const wrapped=pack(before,after,bytes),encoded=performance.now();
      const recipient=new api.Store(f.path('recipient'));
      const base=(await api.unbundle(recipient,full)).image;
      const local=recipient.get(base),started=performance.now();
      const rebuilt=unpack(local,wrapped),finished=performance.now();
      if(base!==first||!rebuilt.equals(bytes))throw new Error('Reconstruction changed the capsule');
      const file=f.path('verified')+'.capsule';
      writeFileSync(file,rebuilt,{flag:'wx'});
      if((await api.unbundle(recipient,file)).image!==next||!recipient.get(next).equals(after))
        throw new Error('Rebuilt delta import mismatch');
      rows.push({size,padding,change,manifest:after.length,standard:bytes.length,experimental:wrapped.length,
        standardGzip:gzipSync(bytes).length,experimentalGzip:gzipSync(wrapped).length,
        choose:wrapped.length<bytes.length?'experimental':'standard',encodedMs:encoded-start,decodedMs:finished-started});
    }
    return rows;
  });
}
if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{size:{type:'string',default:'128'},padding:{type:'string',default:'64'},
      change:{type:'string',multiple:true},output:{type:'string'},help:{type:'boolean'}}});
    if(v.help)console.log('bun run benchmark:ir:transport [--size EVEN] [--padding BYTES] [--change append|fork|edit|rewrite] [--output NEW.json]');
    else{
      const hash=createHash('sha256');
      for(const file of ['transport.ts','append.ts','manifest-delta.ts','spans.ts'])
        hash.update(file).update('\0').update(readFileSync(join(import.meta.dir,file),'utf8').replaceAll('\r\n','\n')).update('\0');
      const report={format:'capsule-ir-transport/v1',environment:provenance(current),evaluator:hash.digest('hex'),
        rows:await transportMatrix(Number(v.size),Number(v.padding),v.change as Change[]|undefined)};
      if(v.output)writeFileSync(v.output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log(JSON.stringify(report.rows));
    }
  }catch(e){console.error(e);process.exitCode=2;}
}
