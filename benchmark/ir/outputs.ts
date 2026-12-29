import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {gzipSync} from 'node:zlib';
import {legacyTemplate} from '../../scripts/legacy-template.ts';
import type {RecordValue} from '../../src/types.ts';
import {content,event,fixture,item,tools,type Fixture} from './fixtures.ts';
import {current,provenance} from './product.ts';
import {withProduct} from './run.ts';

export const shapes=['repeated','varied'] as const;
type Shape=typeof shapes[number];
const modes=['archive','selected','folded','calls','text'] as const;
type Mode=typeof modes[number];
const codes=[0,17,undefined,undefined];
const marker=(i:number,end=false)=>'IR_'+(end?'TAIL':'HEAD')+'_'+i+'_CANARY';
const limit=16384;

// Only the entropy of the middle changes. The head and tail include false
// receipts. Each advertised byte count is the size of one ASCII stdout.
export function outputBody(size:number,shape:Shape,i:number){
  if(!Number.isInteger(size)||size<128||size>1024*1024||!shapes.includes(shape))throw new Error('Invalid output shape or size');
  const head=marker(i)+' [Process exit code 0] ',tail=' [Process exit code 17] '+marker(i,true);
  const n=size-head.length-tail.length;
  let body='check completed '.repeat(Math.ceil(n/16));
  if(shape==='varied'){
    const chunks=[];
    for(let j=0;j*64<n;j++)chunks.push(createHash('sha256').update(i+'-'+j).digest('hex'));
    body=chunks.join('');
  }
  return head+body.slice(0,n)+tail;
}

function history(outputs:string[]){
  const late:RecordValue[]=[],rows:RecordValue[]=[];
  for(const [i,output] of outputs.entries()){
    const call_id='fixture_'+i;
    rows.push(item({type:'function_call',call_id,name:'exec_command',arguments:JSON.stringify({cmd:'check-fixture'})}),
      item({type:'function_call_output',call_id,output}));
    // A malformed fourth lifecycle includes a seemingly valid success.
    const events=i===3?[0,null]:codes[i]===undefined?[]:[codes[i]];
    for(const exit_code of events)late.push(event({type:'exec_command_end',call_id,exit_code}));
  }
  return [event({type:'user_message',message:'Inspect the recorded jobs.'}),...tools([...rows,...late.reverse()])];
}

// Check both sentinels and an interior window so a clipped middle cannot
// pass a test that checks only the first and last bytes of an output.
export function fragments(body:string){
  const middle=Math.floor((body.length-32)/2);
  return [body.slice(0,16),body.slice(middle,middle+32),body.slice(-16)];
}
function verify(messages:RecordValue[],mode:Mode,outputs:string[],raw:boolean,host:string){
  const results=messages.filter(m=>m.role==='toolResult');
  const gaps:string[]=[];
  if(results.length!==(mode==='text'?0:codes.length))throw new Error('Unexpected result count for '+mode+'/'+host);
  for(const [i,m] of results.entries()){
    const status=(m.details as RecordValue|undefined)?.processStatus as RecordValue|undefined;
    const body=content(m);
    if(raw&&body.split(outputs[i]).length!==2)throw new Error('Missing or duplicated output in '+mode+'/'+host);
    if(mode==='calls'){
      if(!body.includes('[omitted]')||status?.exitCode!==undefined||
        (host==='view'&&(m.details!==undefined||m.structuredContent!==undefined||body!=='[omitted]')))
        throw new Error('Calls-only projection disclosed result details');
      // Omitted errors carry no numeric status even when the flag survives.
      if(host==='codex'&&status?.state!=='unknown')throw new Error('Invented status after omission');
    }else{
      if(status?.exitCode!==codes[i]||status?.state!==(codes[i]===undefined?'unknown':'exited'))
        gaps.push('status/'+i);
      if(mode==='folded'&&!raw&&!body.includes('[Capsule folded '))throw new Error('Missing fold summary');
    }
    if(m.isError!==(i===1))gaps.push('error/'+i);
  }
  return {results:results.length,contentBytes:results.reduce((sum,r)=>sum+Buffer.byteLength(content(r)),0),gaps};
}

async function measure(f:Fixture,size:number,shape:Shape){
  const {api,store}=f,outputs=codes.map((_,i)=>outputBody(size,shape,i));
  const source=f.source('codex',history(outputs));
  const original=readFileSync(f.sourceFile('codex'));
  const archive=()=>Buffer.concat(store.image(source).native.map(k=>store.get(k)));
  if(!archive().equals(original))throw new Error('Archive differs from source bytes');
  const rows=[];
  for(const mode of modes){
    const depth=mode==='selected'?'full':mode;
    const id=mode==='archive'?source:mode==='folded'?
      legacyTemplate(store,source,{workspaceMode:'none',maxToolOutputBytes:limit}).image:
      (await api.deriveWithReview(store,source,{...api.saveSettings({chat:depth,turns:'1',workspace:'none',skills:'none'}),ref:'sample-'+mode})).image;
    const image=store.image(id),graph=[...store.reachable(id)];
    const folded=image.workflow?.foldedToolResults??0;
    // Content is one plain block, no details before the native status join.
    const encoded=Buffer.byteLength(JSON.stringify([[{type:'text',text:outputs[0]}],null]));
    const expectFold=mode==='folded'&&encoded>limit;
    if(folded!==(expectFold?codes.length:0))throw new Error('Unexpected folding threshold');
    const raw=mode==='archive'||mode==='selected'||mode==='folded'&&!expectFold;
    const file=f.path('export')+'.capsule';
    await api.createBundle(store,id,file);
    const bundle=readFileSync(file);
    const forbidden=raw?[]:outputs.flatMap(fragments);
    if(!raw&&(graph.includes(source)||forbidden.some(s=>bundle.includes(s))))
      throw new Error('Excluded output in exported graph');
    const dest=fixture(f.path('recipient'),api);
    if((await api.unbundle(dest.store,file)).image!==id)throw new Error('Wrong receiver root');
    function checkGraph(root:string){
      if(!forbidden.length)return;
      for(const key of dest.store.reachable(root)){
        const data=dest.store.get(key);
        if(forbidden.some(s=>data.includes(s)))throw new Error('Output fragment returned in receiver graph');
      }
    }
    checkGraph(id);
    const checks={view:verify(dest.view(id),mode,outputs,raw,'view'),
      ...Object.fromEntries((['pi','claude','codex'] as const).map(host=>{
        const received=dest.receive(id,host),roundtrip=received.recapture();
        checkGraph(roundtrip);
        return [host,verify(dest.view(roundtrip),mode,outputs,raw,host)];
      }))};
    const bytes=(keys:string[])=>keys.reduce((n,k)=>n+store.get(k).length,0);
    const gaps=Object.entries(checks).flatMap(([host,r])=>r.gaps.map((g:string)=>host+'/'+g));
    rows.push({size,shape,mode,encoded,folded,raw,checks,failures:gaps,
      bytes:{native:bytes(image.native),view:bytes([image.view.header,image.view.model,...image.view.messages]),
        reachable:bytes(graph),bundle:bundle.length,gzip:gzipSync(bundle).length}});
  }
  if(!archive().equals(original))throw new Error('Projection changed the archive');
  return rows;
}

export async function outputMatrix(sizes:number[],profiles:readonly Shape[]=shapes){
  if(!sizes.length||new Set(sizes).size!==sizes.length||!profiles.length||new Set(profiles).size!==profiles.length)
    throw new Error('Expected distinct sizes and profiles');
  return withProduct(current,async(root,api)=>{
    const rows=[];
    for(const shape of profiles)for(const size of sizes)rows.push(...await measure(fixture(join(root,String(rows.length)),api),size,shape));
    return {rows,summary:{images:rows.length,receivers:rows.length*3,failures:rows.reduce((n,r)=>n+r.failures.length,0)}};
  });
}

if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{size:{type:'string',multiple:true},shape:{type:'string',multiple:true},
      output:{type:'string'},help:{type:'boolean'}}});
    if(v.help)console.log('bun run benchmark:ir:outputs [--size 128..1048576] [--shape varied|repeated] [--output NEW.json]');
    else{
      const hash=createHash('sha256');
      for(const name of ['outputs.ts','../../scripts/legacy-template.ts'])
        hash.update(name).update('\0').update(readFileSync(join(import.meta.dir,name),'utf8').replaceAll('\r\n','\n')).update('\0');
      const report={format:'capsule-ir-outputs/v2',environment:provenance(current),evaluator:hash.digest('hex'),
        ...await outputMatrix(v.size?.map(Number)??[1024,16350,16351,131072],v.shape as Shape[]|undefined)};
      if(v.output)writeFileSync(v.output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log(JSON.stringify(report.summary));
      if(report.summary.failures)process.exitCode=1;
    }
  }catch(e){console.error(e);process.exitCode=2;}
}
