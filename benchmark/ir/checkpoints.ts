import {parseArgs} from 'node:util';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {stamp as fileStamp} from '../../src/session-io.ts';
import {SessionCheckpoint} from '../../src/session-cache.ts';
import {current,provenance} from './product.ts';
import {withProduct} from './run.ts';
import {fixture,content,jsonl,message,piRows,stamp,sessionId,type Fixture} from './fixtures.ts';
import type {RecordValue} from '../../src/types.ts';

const MiB=1024**2;
const hosts=['pi','codex'] as const;
type Host=typeof hosts[number];

// Keep the JSONL file length exact on both sides of a cache boundary.
// Each row remains small so the size is independent of the record limit.
function history(f:Fixture,host:Host,bytes:number){
  const records=Math.ceil(bytes/32768)*2;
  const header:RecordValue=host==='pi'?{type:'session',version:3,id:sessionId,cwd:f.work,timestamp:stamp}:
    {type:'session_meta',timestamp:stamp,payload:{id:sessionId,cwd:f.work,timestamp:stamp,originator:'codex_exec',cli_version:'0.135.0'}};
  const compose=(lines:string[])=>jsonl([header,...(host==='pi'?piRows(lines):lines.map((s,i)=>message(i%2?'assistant':'user',s)))]);
  const lines=Array.from({length:records},(_,i)=>i?'entry '+i+' ':'original request ');
  const extra=bytes-Buffer.byteLength(compose(lines));
  if(extra<0)throw new Error('Fixture too small');
  for(let i=0;i<lines.length;i++)lines[i]+='output '.repeat(Math.ceil(extra/records/7)).slice(0,Math.floor(extra/records)+Number(i<extra%records));
  const data=compose(lines);
  if(Buffer.byteLength(data)!==bytes)throw new Error('Inconsistent log size');
  return data;
}

export function boundary(f:Fixture,host:Host,bytes:number){
  if(!hosts.includes(host)||!Number.isSafeInteger(bytes)||bytes<8192||bytes>20*MiB)throw new Error('Use 8192 bytes to 20 MiB');
  const file=f.sourceFile(host),data=history(f,host,bytes);
  const options={harness:host,workspaceMode:'none' as const,workspace:f.work,session:file,ref:'measured'};
  const save=()=>f.api.save(f.store,options);
  writeFileSync(file,data);
  const original=fileStamp(file),observedMs=Date.now();
  let start=performance.now();
  const first=save(),initialMs=performance.now()-start;
  start=performance.now();
  const second=save(),repeatMs=performance.now()-start;
  if(first.image!==second.image)throw new Error('Unchanged session root mismatch');
  const checkpoint=new SessionCheckpoint(f.store,{...options,ref:'simulated'},original);
  checkpoint.remember(second.image,0,observedMs,checkpoint.racyDigest(observedMs));
  const readable=!!checkpoint.read(second.image);
  writeFileSync(file,data.replaceAll('original request ','modified request '));
  // Deliberately give the reader the original tuple to simulate a timestamp
  // collision. Its content proof must reject a same-length changed file.
  if(fileStamp(file).size!==original.size||checkpoint.read(second.image))throw new Error('Stale checkpoint survived a same-size change');
  start=performance.now();
  const edited=save(),editedMs=performance.now()-start;
  if(edited.sessionCache==='hit'||edited.image===first.image)throw new Error('Missed a rewritten session');
  const clean=f.api.save(f.store,{...options,ref:undefined,statCache:false});
  if(edited.image!==clean.image||!content(f.view(first.image)[0]).startsWith('original request ')||
    !content(f.view(edited.image)[0]).startsWith('modified request '))throw new Error('Cached and uncached evidence differ');
  return {host,bytes,cache:second.sessionCache,readable,initialMs,repeatMs,editedMs};
}

export async function checkpoints(sizes:number[],repeats:number){
  if(!sizes.length||sizes.length>10||new Set(sizes).size!==sizes.length||
    !Number.isSafeInteger(repeats)||repeats<1||repeats>5)throw new Error('Invalid checkpoint matrix');
  return withProduct(current,async(root,api)=>{
    const rows=[];
    for(let round=0;round<repeats;round++)for(const size of round%2?[...sizes].reverse():sizes)
      for(const host of round%2?[...hosts].reverse():hosts){
        const row=boundary(fixture(join(root,host+'-'+round+'-'+size),api),host,size);
        rows.push({...row,round:round+1});
        console.error(host,size,round+1,row.cache,Math.round(row.repeatMs));
      }
    return rows;
  });
}

if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{bytes:{type:'string',multiple:true},repeats:{type:'string',default:'1'},
      output:{type:'string'},help:{type:'boolean'}}});
    if(v.help)console.log('bun run benchmark:ir:checkpoints [--bytes N ...] [--repeats 1..5] [--output NEW.json]');
    else{
      const evaluator=createHash('sha256').update(readFileSync(import.meta.path,'utf8').replaceAll('\r\n','\n')).digest('hex');
      const sizes=v.bytes?.map(Number)??[MiB,4*MiB,4*MiB+1,8*MiB,16*MiB,16*MiB+1];
      const report={format:'capsule-ir-checkpoint/v1',environment:provenance(current),evaluator,rows:await checkpoints(sizes,Number(v.repeats))};
      if(v.output)writeFileSync(v.output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log(JSON.stringify(report.rows));
    }
  }catch(e){console.error(e);process.exitCode=2;}
}
