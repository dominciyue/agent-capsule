import {appendFileSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual as equal,parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {content,fixture,jsonl,piRows,sessionId,stamp,type Fixture} from './fixtures.ts';
import {current,provenance} from './product.ts';
import {withProduct} from './run.ts';
import {estimateManifest} from './manifest-delta.ts';

export const changes=['append','fork','edit','rewrite'] as const;
export type Change=typeof changes[number];
const elapsed=(start:number)=>Number((performance.now()-start).toFixed(2));

export function timeline(size:number,padding:number,change:Change){
  if(!Number.isInteger(size)||size<4||size>16384||size%2||!Number.isInteger(padding)||padding<0||padding>8192||
    size*(padding+256)>32*1024*1024)throw new Error('Expected 4..16384 even messages within a 32 MiB fixture budget');
  const history=Array.from({length:size},(_,i)=>(i%2?'Recorded ':'Request ')+i+' '+'x'.repeat(padding));
  const tail=['Keep the current implementation.','Current decision recorded.'];
  const parent=change==='fork'?size-2:size;
  const base=piRows(history);
  const next=piRows([...history,...tail],{[String(size+1)]:String(parent)}).slice(-2);
  if(change==='append'||change==='fork')
    return {base,added:next,rewrite:false,expected:[...history.slice(0,parent),...tail]};
  const expected=[...history];
  expected[0]=history[0].replace('Request','Updated');
  if(change==='rewrite')return {base,added:piRows(expected),rewrite:true,expected};
  return {base,added:[{type:'context_edit',id:String(size+1),parentId:String(size),targetId:'1',
    replacement:{content:expected[0]}}],rewrite:false,expected};
}

async function observe(f:Fixture,size:number,padding:number,change:Change){
  const {base,added,rewrite,expected}=timeline(size,padding,change);
  const {api,store}=f,session=f.sourceFile('pi');
  const header=jsonl([{type:'session',version:3,id:sessionId,cwd:f.work,timestamp:stamp}]);
  const options={harness:'pi' as const,workspaceMode:'none' as const,workspace:f.work,session,ref:'checkpoints'};
  const save=()=>api.save(store,options);
  const prefix=header+jsonl(base),suffix=jsonl(added);
  writeFileSync(session,prefix);
  let start=performance.now();
  const first=save(),initialMs=elapsed(start);
  start=performance.now();
  const repeated=save(),unchangedMs=elapsed(start);
  if(first.image!==repeated.image)throw new Error('Unchanged capture produced another image');
  const baseFile=f.path('base')+'.capsule';
  await api.createBundle(store,first.image,baseFile);
  if(rewrite)writeFileSync(session,header+suffix);
  else appendFileSync(session,suffix);
  start=performance.now();
  const second=save(),changedMs=elapsed(start);
  if(second.sessionCache==='hit'||second.image===first.image)throw new Error('Stale session cache hit');
  const cold=new api.Store(f.path('cold'));
  start=performance.now();
  const reference=api.save(cold,{...options,statCache:false}),freshMs=elapsed(start);
  if(reference.image!==second.image)throw new Error('Cached and fresh image roots disagree');
  const image=store.image(second.image),before=store.image(first.image);
  const active=image.view.messages.map(k=>store.json<Parameters<typeof content>[0]>(k));
  if(!equal(active.map(content),expected)||active.some((m,i)=>m.role!==(i%2?'assistant':'user')))
    throw new Error('Incorrect active history after '+change);
  const full=f.path('full')+'.capsule',delta=f.path('delta')+'.capsule';
  start=performance.now();
  const complete=await api.createBundle(store,second.image,full),fullMs=elapsed(start);
  start=performance.now();
  const difference=await api.createBundle(store,second.image,delta,first.image),deltaMs=elapsed(start);
  const dest=new api.Store(f.path('dest'));
  await api.unbundle(dest,baseFile);
  start=performance.now();
  const imported=await api.unbundle(dest,delta),applyMs=elapsed(start);
  if(imported.image!==second.image||!equal(dest.image(second.image),image))throw new Error('Inconsistent delta import');
  const again=await api.unbundle(dest,delta);
  if(again.image!==second.image)throw new Error('Inconsistent repeated delta');
  const shared=new Set(before.view.messages),blocks=new Set(before.native);
  const fullBytes=statSync(full).size,deltaBytes=statSync(delta).size;
  const manifest=estimateManifest(store.get(first.image),store.get(second.image),second.image,deltaBytes);
  return {size,padding,change,baseBytes:Buffer.byteLength(prefix),resultBytes:statSync(session).size,addedMessages:added.length,
    activeMessages:active.length,sharedMessages:image.view.messages.filter(id=>shared.has(id)).length,
    nativeBlocks:image.native.length,sharedBlocks:image.native.filter(k=>blocks.has(k)).length,
    unchangedCache:repeated.sessionCache,changedCache:second.sessionCache,
    reachable:complete.reachableObjects,transferred:difference.transferredObjects,fullBytes,deltaBytes,
    ratio:deltaBytes/fullBytes,initialMs,unchangedMs,changedMs,freshMs,fullMs,deltaMs,applyMs,manifest};
}

export async function appendMatrix(size:number,padding:number,selection:readonly Change[]=changes){
  if(!selection.length||selection.some(c=>!changes.includes(c))||new Set(selection).size!==selection.length)
    throw new Error('Unknown or duplicate change');
  return withProduct(current,async(root,api)=>{
    const rows=[];
    for(const change of selection)rows.push(await observe(fixture(join(root,change),api),size,padding,change));
    return rows;
  });
}

if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{size:{type:'string',default:'128'},padding:{type:'string',default:'64'},
      change:{type:'string',multiple:true},output:{type:'string'},help:{type:'boolean'}}});
    if(v.help)console.log('bun run benchmark:ir:append [--size EVEN] [--padding BYTES] [--change append|fork|edit|rewrite] [--output NEW.json]');
    else{
      const output=v.output?resolve(v.output):undefined;
      const input=[import.meta.path,join(import.meta.dir,'manifest-delta.ts'),join(import.meta.dir,'spans.ts')]
        .map(p=>readFileSync(p,'utf8').replaceAll('\r\n','\n'));
      const evaluator=createHash('sha256').update(input.join('\0')).digest('hex');
      const report={format:'capsule-ir-append/v1',environment:provenance(current),evaluator,
        rows:await appendMatrix(Number(v.size),Number(v.padding),v.change as Change[]|undefined)};
      if(output)writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log(JSON.stringify(report.rows));
    }
  }catch(e){console.error(e);process.exitCode=2;}
}
