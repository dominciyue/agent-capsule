import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {isDeepStrictEqual as equal,parseArgs} from 'node:util';
import {gzipSync} from 'node:zlib';
import {current,provenance} from './product.ts';
import {withProduct} from './run.ts';
import {fixture,jsonl,content,piRows,stamp,text,type Fixture} from './fixtures.ts';
import {pack,unpack} from './transport.ts';
import type {RecordValue} from '../../src/types.ts';

// Every fourth save replaces the most recent exchange on a new branch,
// every sixth edits the first prompt. Earlier image roots stay addressable.
export function stream(size:number,steps:number){
  if(!Number.isInteger(size)||size<4||size>8192||size%2||!Number.isInteger(steps)||steps<1||steps>64)
    throw new Error('Expected 4..8192 even messages and 1..64 saves');
  const lines=Array.from({length:size},(_,i)=>(i%2?'Recorded ':'Requested ')+i+' '+'x'.repeat(64));
  const initial=piRows(lines);
  const pairs=[...lines],anchors=initial.filter((_,i)=>i%2).map(r=>String(r.id));
  const deltas=[];
  let seq=size,tail=String(size);
  for(let step=1;step<=steps;step++){
    const change=step%6===0?'edit':step%4===0?'fork':'append';
    const records:RecordValue[]=[];
    function emit(row:RecordValue){
      const id=String(++seq);
      records.push({type:'message',timestamp:stamp,id,parentId:tail,...row});
      tail=id;
    }
    if(change==='edit'){
      pairs[0]='Corrected request '+step+'.';
      emit({type:'context_edit',targetId:'1',replacement:{content:pairs[0]}});
      // A later fork must resume at the latest edit of the preceding pair.
      anchors[anchors.length-1]=tail;
    }else{
      if(change==='fork'){
        pairs.splice(-2);
        anchors.pop();
        tail=anchors.at(-1)!;
      }
      for(const role of ['user','assistant']){
        const line=(role==='user'?'New request ':'Checkpoint ')+step+'.';
        pairs.push(line);
        emit({message:{role,timestamp:seq,content:[text(line)],...(role==='assistant'?{provider:'fixture',model:'fixture'}:{})}});
      }
      anchors.push(tail);
    }
    deltas.push({step,change,records,expected:[...pairs]});
  }
  return {initial,deltas};
}

type Receiver={period:number;dest:Fixture;ack:string};
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const fails=(fn:()=>unknown)=>{try{fn();return false;}catch{return true;}};
function verifyView(f:Fixture,id:string,expected:string[]){
  const messages=f.view(id);
  if(!equal(messages.map(content),expected)||messages.some((m,i)=>m.role!==(i%2?'assistant':'user')))
    throw new Error('Active history does not match the independent transcript');
}

export async function synchronize(size:number,steps:number,periods:number[]=[1,4]){
  const {initial,deltas}=stream(size,steps);
  if(!periods.length||periods.length>4||new Set(periods).size!==periods.length||
    periods.some(p=>!Number.isInteger(p)||p<1||p>64))throw new Error('Invalid receiver schedule');
  return withProduct(current,async(root,api)=>{
    const f=fixture(join(root,'sender'),api),{store}=f;
    const first=f.source('pi',initial),file=f.sourceFile('pi');
    const full=f.path('first')+'.capsule';
    await api.createBundle(store,first,full);
    const base=readFileSync(full),baseHash=sha(store.get(first));
    const receivers:Receiver[]=[];
    for(const period of periods){
      const dest=fixture(f.path('receiver'),api);
      const ack=(await api.unbundle(dest.store,full)).image;
      if(ack!==first)throw new Error('Initial receiver mismatch');
      receivers.push({period,dest,ack});
    }
    const captures=[],rows:{period:number;step:number;change:string;transferred:number;standard:number;
      patch:number;runs:number;gzip:number;patchGzip:number;runsGzip:number}[]=[];
    let prior=first;
    for(const {step,change,records,expected} of deltas){
      appendFileSync(file,jsonl(records));
      const options={workspace:f.work,session:file,harness:'pi' as const,workspaceMode:'none' as const,ref:'rolling'};
      const start=performance.now(),current=api.save(store,options),saved=performance.now();
      const fresh=api.save(store,{...options,ref:undefined,statCache:false});
      const next=current.image;
      if(next!==fresh.image||next===prior||current.sessionCache==='hit')throw new Error('Stale capture in stream');
      verifyView(f,next,expected);
      const image=store.image(next),prev=store.image(prior),known=new Set(prev.native);
      captures.push({step,change,active:expected.length,appended:Buffer.byteLength(jsonl(records)),
        captureMs:saved-start,native:image.native.length,shared:image.native.filter(id=>known.has(id)).length});
      for(const r of receivers){
        if(step%r.period!==0&&step!==steps)continue;
        const delta=f.path('delta')+'.capsule';
        const stats=await api.createBundle(store,next,delta,r.ack);
        const original=readFileSync(delta),receiver=r.dest.store;
        const wrapper=pack(store.get(r.ack),store.get(next),original);
        const runs=pack(store.get(r.ack),store.get(next),original,'runs');
        const local=receiver.get(r.ack);
        for(const packet of [wrapper,runs]){
          if(!fails(()=>unpack(store.get(next),packet))||!fails(()=>unpack(local,packet.subarray(0,-1))))
            throw new Error('Invalid receiver base or truncated envelope was accepted');
        }
        const rebuilt=unpack(local,runs);
        if(!rebuilt.equals(original)||!unpack(local,wrapper).equals(original))throw new Error('Reconstruction changed bytes');
        const path=r.dest.path('received')+'.capsule';
        writeFileSync(path,rebuilt,{flag:'wx'});
        const imported=await api.unbundle(receiver,path);
        if(imported.image!==next||!receiver.get(next).equals(store.get(next))||sha(receiver.get(first))!==baseHash)
          throw new Error('Receiver import changed an image');
        verifyView(r.dest,next,expected);
        const compressed=gzipSync(original).length,wrappedGzip=gzipSync(wrapper).length;
        rows.push({period:r.period,step,change,transferred:stats.transferredObjects,standard:original.length,patch:wrapper.length,
          runs:runs.length,gzip:compressed,patchGzip:wrappedGzip,runsGzip:gzipSync(runs).length});
        r.ack=next;
      }
      prior=next;
    }
    if(receivers.some(r=>r.ack!==prior)||sha(store.get(first))!==baseHash)throw new Error('Final receiver or archive mismatch');
    const summary=periods.map(period=>{
      const sent=rows.filter(r=>r.period===period);
      const sum=(fn:(row:typeof sent[number])=>number)=>sent.reduce((n,r)=>n+fn(r),0);
      return {period,updates:sent.length,transferred:sum(r=>r.transferred),standard:sum(r=>r.standard),
        patch:sum(r=>r.patch),runs:sum(r=>r.runs),chooseSmaller:sum(r=>Math.min(r.standard,r.patch,r.runs)),
        gzip:sum(r=>r.gzip),patchGzip:sum(r=>r.patchGzip),runsGzip:sum(r=>r.runsGzip),
        chooseSmallerGzip:sum(r=>Math.min(r.gzip,r.patchGzip,r.runsGzip))};
    });
    return {size,steps,initial:{bytes:base.length,gzip:gzipSync(base).length},captures,rows,summary};
  });
}

if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{size:{type:'string',default:'128'},steps:{type:'string',default:'8'},
      period:{type:'string',multiple:true},output:{type:'string'},help:{type:'boolean'}}});
    if(v.help)console.log('bun run benchmark:ir:sync --size EVEN --steps 1..64 [--period 1..64 ...] [--output NEW.json]');
    else{
      const hash=createHash('sha256');
      for(const file of ['sync.ts','transport.ts','manifest-delta.ts','append.ts','spans.ts'])
        hash.update(file).update('\0').update(readFileSync(join(import.meta.dir,file),'utf8').replaceAll('\r\n','\n')).update('\0');
      const report={format:'capsule-ir-sync/v2',environment:provenance(current),evaluator:hash.digest('hex'),
        ...await synchronize(Number(v.size),Number(v.steps),v.period?.map(Number))};
      if(v.output)writeFileSync(v.output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log(JSON.stringify(report.summary));
    }
  }catch(e){console.error(e);process.exitCode=2;}
}
