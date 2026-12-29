import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {brotliCompressSync,brotliDecompressSync,constants as z,gzipSync,gunzipSync,zstdCompressSync,zstdDecompressSync} from 'node:zlib';
import {parseArgs} from 'node:util';
import {frameBytes} from '../../src/binary-frames.ts';
import {fixture,content,item,event,tools} from './fixtures.ts';
import {outputBody,shapes} from './outputs.ts';
import {current,provenance} from './product.ts';
import {withProduct} from './run.ts';

const signature=Buffer.from('IRREUSE1');
const maximum=64*1024*1024;
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
type Copy={from:number;to:number;length:number};

// The private benchmark envelope can only copy earlier bytes from its own
// decoded stream. It has no external dictionary. Hints come exclusively
// from the selected image and are never serialized into the envelope.
export function encodeReuse(bundle:Buffer,hints:string[]){
  if(!bundle.length||bundle.length>maximum)throw new Error('Outside the experiment size limit');
  const copies:Copy[]=[];
  for(const text of new Set(hints)){
    const literal=Buffer.from(JSON.stringify(text).slice(1,-1)),length=literal.length;
    if(length<128||length>bundle.length/2)continue;
    const from=bundle.indexOf(literal);
    if(from<0)continue;
    for(let to=bundle.indexOf(literal,from+length);to>=0&&copies.length<256;to=bundle.indexOf(literal,to+length)){
      if(!copies.some(c=>to<c.to+c.length&&c.to<to+length))copies.push({from,to,length});
    }
  }
  copies.sort((a,b)=>a.to-b.to);
  const header=frameBytes({size:bundle.length,original:sha(bundle),copies});
  const parts:Buffer[]=[signature,header];
  let cursor=0;
  for(const copy of copies){
    parts.push(bundle.subarray(cursor,copy.to));
    cursor=copy.to+copy.length;
  }
  parts.push(bundle.subarray(cursor));
  return {packet:Buffer.concat(parts),copies:copies.length,reused:copies.reduce((n,c)=>n+c.length,0)};
}

export function decodeReuse(packet:Buffer){
  if(packet.length<12||!packet.subarray(0,8).equals(signature))throw new Error('Invalid reuse packet');
  const first=12+packet.readUInt32BE(8);
  if(first>packet.length||first>32780)throw new Error('Invalid reuse header');
  const h=JSON.parse(packet.toString('utf8',12,first));
  if(!Number.isSafeInteger(h?.size)||h.size<1||h.size>maximum||!Array.isArray(h.copies)||h.copies.length>256||
    typeof h.original!=='string'||!/^[a-f0-9]{64}$/.test(h.original))throw new Error('Invalid reuse plan');
  let cursor=0,removed=0;
  for(const c of h.copies){
    if(!c||![c.from,c.to,c.length].every(Number.isSafeInteger)||c.from<0||c.length<128||c.to<cursor||
      c.from+c.length>c.to||c.to+c.length>h.size)throw new Error('Invalid reuse span');
    cursor=c.to+c.length;
    removed+=c.length;
  }
  if(packet.length-first+removed!==h.size)throw new Error('Wrong literal length');
  const bytes=Buffer.alloc(h.size);
  let read=first;
  cursor=0;
  for(const c of h.copies){
    const length=c.to-cursor;
    packet.copy(bytes,cursor,read,read+length);
    read+=length;
    bytes.copy(bytes,c.to,c.from,c.from+c.length);
    cursor=c.to+c.length;
  }
  packet.copy(bytes,cursor,read);
  if(sha(bytes)!==h.original)throw new Error('Wrong reconstructed bundle');
  return bytes;
}

const profiles=[...shapes,'escaped','alternate'] as const;
type Profile=typeof profiles[number];
function body(size:number,profile:Profile,index:number){
  if(profile!=='escaped')return outputBody(size,profile==='alternate'?'varied':profile,index);
  const prefix='diagnostic '+index+'\n',unit='样例 "path\\file"\t🧭\n';
  const n=size-prefix.length,width=Buffer.byteLength(unit);
  return prefix+unit.repeat(Math.floor(n/width))+'x'.repeat(n%width);
}

// Compare with standard compression over exactly the same bytes. Measure
// before choosing the envelope. A large compressor window may already span
// the distance between Native and View without an application-level codec.
export function compressionTrial(standard:Buffer,packet:Buffer){
  const methods=[
    {name:'gzip-6',encode:(b:Buffer)=>gzipSync(b,{level:6}),decode:gunzipSync},
    {name:'brotli-4-w24',encode:(b:Buffer)=>brotliCompressSync(b,{params:{
      [z.BROTLI_PARAM_QUALITY]:4,[z.BROTLI_PARAM_LGWIN]:24}}),decode:brotliDecompressSync},
    {name:'zstd-3',encode:(b:Buffer)=>zstdCompressSync(b,{params:{[z.ZSTD_c_compressionLevel]:3}}),decode:zstdDecompressSync},
    ...[3,9].map(level=>({name:'zstd-'+level+'-w24',encode:(b:Buffer)=>zstdCompressSync(b,{params:{
      [z.ZSTD_c_windowLog]:24,[z.ZSTD_c_compressionLevel]:level}}),decode:zstdDecompressSync})),
  ];
  return methods.map(method=>{
    function measure(input:Buffer){
      const before=performance.now(),compressed=method.encode(input),middle=performance.now();
      const restored=method.decode(compressed),end=performance.now();
      if(!restored.equals(input))throw new Error('Lossy compression control');
      return {bytes:compressed.length,encodeMs:middle-before,decodeMs:end-middle};
    }
    return {name:method.name,standard:measure(standard),packet:measure(packet)};
  });
}

export async function reuseMatrix(sizes:number[],codecs=false){
  if(!sizes.length||new Set(sizes).size!==sizes.length||sizes.some(n=>!Number.isInteger(n)||n<128||n>1048576))
    throw new Error('Invalid output size');
  return withProduct(current,async(root,api)=>{
    const rows=[];
    for(const size of sizes)for(const profile of profiles){
      const f=fixture(join(root,'sender'+rows.length),api),file=f.sourceFile('codex');
      const outputs=[0,1,2,3].map(i=>body(size,profile,i));
      const history=tools(outputs.flatMap((output,i)=>{
        const call_id='call'+i;
        return [item({type:'function_call',name:'exec_command',call_id,arguments:JSON.stringify({cmd:'check-fixture'})}),
          event({type:'exec_command_end',call_id,exit_code:i%2?17:0}),item({type:'function_call_output',call_id,output})];
      }));
      let source=f.source('codex',[event({type:'user_message',message:'Inspect the recorded jobs.'}),...history]);
      if(profile==='alternate'){
        // Equal decoded strings with a different JSON spelling at input.
        const original=readFileSync(file,'utf8');
        writeFileSync(file,original.replaceAll('IR_HEAD_','\\u0049R_HEAD_'));
        source=f.capture('codex',f.work,file);
      }
      const input=readFileSync(file);
      const native=Buffer.concat(f.store.image(source).native.map(k=>f.store.get(k)));
      // Capture itself can reserialize input JSONL. Separate this from any
      // change to the already committed Native records during transmission.
      const inputExact=native.equals(input);
      if(!inputExact&&native.toString('utf8')!==input.toString('utf8').trimEnd().split('\n')
        .map(line=>JSON.stringify(JSON.parse(line))+'\n').join(''))throw new Error('Unexpected capture transformation');
      for(const mode of ['archive','calls'] as const){
        const id=mode==='archive'?source:(await api.deriveWithReview(f.store,source,{
          ...api.saveSettings({chat:'calls',workspace:'none',skills:'none'}),ref:'without-results'})).image;
        const hints=f.view(id).filter(m=>m.role==='toolResult').map(content);
        if(hints.length!==4||hints.some((t,i)=>t!==(mode==='archive'?outputs[i]:'[omitted]')))
          throw new Error('Incorrect View hints');
        const path=f.path('full')+'.capsule';
        await api.createBundle(f.store,id,path);
        const original=readFileSync(path),start=performance.now();
        const {packet,copies,reused}=encodeReuse(original,hints),encoded=performance.now();
        const reconstructed=decodeReuse(packet),end=performance.now();
        if(!original.equals(reconstructed))throw new Error('Original bytes changed');
        if(mode==='calls'&&(copies||outputs.some(s=>packet.includes(Buffer.from(JSON.stringify(s).slice(1,-1))))))
          throw new Error('Omitted data reached transport');
        const dest=fixture(f.path('receiver'),api),recovered=dest.path('rebuilt')+'.capsule';
        writeFileSync(recovered,reconstructed,{flag:'wx'});
        if((await api.unbundle(dest.store,recovered)).image!==id)throw new Error('Wrong image at receiver');
        if(mode==='archive'&&!Buffer.concat(dest.store.image(id).native.map(k=>dest.store.get(k))).equals(native))
          throw new Error('Native archive changed '+profile+' '+size);
        const gzip=gzipSync(original).length,packetGzip=gzipSync(packet).length;
        rows.push({size,profile,mode,inputExact,copies,reused,standard:original.length,packet:packet.length,
          gzip,packetGzip,chooseSmaller:Math.min(original.length,packet.length),chooseSmallerGzip:Math.min(gzip,packetGzip),
          encodeMs:encoded-start,decodeMs:end-encoded,...(codecs?{compression:compressionTrial(original,packet)}:{})});
      }
    }
    return rows;
  });
}

if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{size:{type:'string',multiple:true},codecs:{type:'boolean'},output:{type:'string'},help:{type:'boolean'}}});
    if(v.help)console.log('bun --no-env-file benchmark/ir/reuse.ts [--size 128..1048576] [--codecs] [--output NEW.json]');
    else{
      const hash=createHash('sha256');
      for(const file of ['reuse.ts','outputs.ts'])
        hash.update(file).update('\0').update(readFileSync(join(import.meta.dir,file),'utf8').replaceAll('\r\n','\n')).update('\0');
      const report={format:'capsule-ir-reuse/v1',environment:provenance(current),evaluator:hash.digest('hex'),
        rows:await reuseMatrix(v.size?.map(Number)??[128,16384,131072,1048576],v.codecs)};
      if(v.output)writeFileSync(v.output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log(JSON.stringify(report.rows.filter(r=>r.mode==='archive').map(({compression,...r})=>({
        ...r,...(compression?{minStandard:Math.min(...compression.map(c=>c.standard.bytes)),
          minPacket:Math.min(...compression.map(c=>c.packet.bytes))}:{})}))));
    }
  }catch(e){console.error(e);process.exitCode=2;}
}
