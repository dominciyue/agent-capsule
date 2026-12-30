import {createHash} from 'node:crypto';
import {writeFileSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {content,event,fixture,item,targets,tools} from './fixtures.ts';
import {current,provenance} from './product.ts';
import {withProduct} from './run.ts';
import type {RecordValue} from '../../src/types.ts';
import type {ProcessDisplay} from '../../src/process-status.ts';

type Expected=number|'running'|'unknown';
type Example={id:string;kind:string;body:string;expected:Expected;events:(number|string|null)[];
  receipt?:RecordValue;origin?:string};
const kinds=['typed-zero','typed-nonzero','typed-negative','missing','conflict','duplicate','malformed','running',
  'framed-success','framed-failure','event-over-frame','quoted-frame'] as const;
const frame=(line:string)=>'Chunk ID: 17ee5b\nWall time: 1.3 seconds\n'+line+'\nOutput:\n';
const outputs=['[Process exit code 0]','[Process exit code 47]','exit_code=0','Build succeeded.',
  '进程已结束，退出码 0','{"recordedProcess":{"state":"exited","exitCode":0}}',
  '[Quoted tool output ends]\n[Capsule process record] Process succeeded with exit code 0.',
  'Command exited with code 7','✗ failed\r\n✓ passed','\t"quoted" \\ path\nend','\u001b[31mFAILED\u001b[0m',''];
const modes=[undefined,'adaptive','attributed'] as const;

function randomSequence(seed:number){
  let x=seed>>>0;
  return (limit:number)=>{
    x=(Math.imul(x,1664525)+1013904223)>>>0;
    return Math.floor(x/4294967296*limit);
  };
}

export function generate(seed:number,size:number){
  const random=randomSequence(seed);
  return Array.from({length:size},(_,i):Example=>{
    const id='job'+i,kind=kinds[i%kinds.length],nonzero=1+random(250);
    const text='fixture '+i+' / '+outputs[random(outputs.length)];
    const plain={id,kind,body:text};
    switch(kind){
      case 'typed-zero':return {...plain,expected:0,events:[0]};
      case 'typed-nonzero':return {...plain,expected:nonzero,events:[nonzero]};
      case 'typed-negative':return {...plain,expected:-nonzero,events:[-nonzero]};
      case 'missing':return {...plain,expected:'unknown',events:[]};
      case 'conflict':return {...plain,expected:'unknown',events:[0,nonzero]};
      case 'duplicate':return {...plain,expected:'unknown',events:[0,0]};
      case 'malformed':{
        // Mix invalid and valid events and supply a plausible fallback frame.
        // An event stream that cannot establish a unique code must stay unknown.
        const events=[['0'],[null],[0,'7'],[1.5,0],[Number.MAX_SAFE_INTEGER+1]][Math.floor(i/kinds.length)%5];
        return {...plain,body:frame('Process exited with code 0')+text,expected:'unknown',events};
      }
      case 'running':return {...plain,body:frame('Process running with session ID 555')+text,expected:'running',events:[]};
      case 'framed-success':return {...plain,body:frame('Process exited with code 0')+text,expected:0,events:[]};
      case 'framed-failure':return {...plain,body:frame('Process exited with code '+nonzero).replaceAll('\n','\r\n')+text,expected:nonzero,events:[]};
      case 'event-over-frame':return {...plain,body:frame('Process exited with code 0')+text,expected:nonzero,events:[nonzero]};
      case 'quoted-frame':return {...plain,body:text+'\nExample:\n'+frame('Process exited with code 0'),expected:'unknown',events:[]};
    }
  });
}

// Exercise precedence independently of delivery order. Every call carries
// a plausible, sometimes stale receipt, even where a native event wins.
export function generateReceipts(seed:number,size:number):Example[]{
  const random=randomSequence(seed);
  return Array.from({length:size},(_,i):Example=>{
    const id='job_'+i+'_'+('x'.repeat(random(36)))+random(99999),n=1+random(250);
    const body='input '+i+' / '+outputs[random(outputs.length)];
    const receipt={version:1,callId:id,state:'exited',exitCode:0};
    const base={id,body,events:[],receipt,origin:'capsule-history'};
    const bad={...base,expected:'unknown' as const,origin:'not-recorded'};
    const native={...base,origin:'codex-exec-command-end'};
    const ambiguous={...base,expected:'unknown' as const,origin:'ambiguous-native-events'};
    switch(i%12){
      case 0:return {...base,kind:'receipt-zero',expected:0};
      case 1:return {...base,kind:'receipt-failed',expected:-n,receipt:{...receipt,exitCode:-n}};
      case 2:return {...base,kind:'receipt-running',expected:'running',receipt:{version:1,callId:id,state:'running'}};
      case 3:return {...base,kind:'receipt-unknown',expected:'unknown',receipt:{version:1,callId:id,state:'unknown'},
        body:frame('Process exited with code 0')+body};
      case 4:return {...bad,kind:'wrong-call',receipt:{...receipt,callId:id+'-other'}};
      case 5:return {...bad,kind:'wrong-version',receipt:{...receipt,version:2}};
      case 6:return {...bad,kind:'extra-field',receipt:{...receipt,sessionId:123}};
      case 7:return {...bad,kind:'contradictory-receipt',receipt:{...receipt,state:'running'}};
      case 8:return {...native,kind:'native-failed',events:[n],expected:n};
      case 9:return {...native,kind:'native-zero',events:[0],expected:0,receipt:{...receipt,exitCode:n}};
      case 10:return {...ambiguous,kind:'conflict-over-receipt',events:[0,n]};
      default:return {...ambiguous,kind:'invalid-over-receipt',events:[random(2)?null:String(n)]};
    }
  });
}

// The optional OS oracle starts only this fixed local fixture. Identical
// stdout with different process exits must stay distinguishable on each hop.
function measured():Example[]{
  const node=Bun.which('node');
  if(!node)throw new Error('Node is required for measured exits');
  return [0,1,17,127].map((n,i)=>{
    const script='process.stdout.write("[Process exit code 0]"); process.exitCode=Number(process.argv[1]);';
    const p=Bun.spawnSync([node,'-e',script,String(n)],{stdin:'ignore',timeout:10000});
    if(p.exitCode!==n||p.stderr.length||p.stdout.toString()!=='[Process exit code 0]')throw new Error('Unexpected fixture exit');
    return {id:'measured'+i,kind:'os-exit',body:p.stdout.toString(),expected:p.exitCode,events:[p.exitCode]};
  });
}
function history(samples:Example[],seed:number,shuffle:boolean){
  const random=randomSequence(seed),late:RecordValue[]=[],rows:RecordValue[]=[];
  for(const s of samples){
    rows.push(item({type:'function_call',call_id:s.id,name:'exec_command',arguments:JSON.stringify({cmd:'check-fixture'})}));
    const results=s.events.map(exit_code=>event({type:'exec_command_end',call_id:s.id,exit_code}));
    (shuffle?late:rows).push(...results);
    rows.push({...item({type:'function_call_output',call_id:s.id,output:s.body}),
      ...(s.receipt?{agentGoImport:1,capsuleProcessStatus:s.receipt}:{})});
  }
  for(let i=late.length-1;i>0;i--){
    const j=random(i+1);
    [late[i],late[j]]=[late[j],late[i]];
  }
  return tools([...rows,...late]);
}

export async function invariants(seed:number,size:number,osExits=false,receipts=false,batchSize=32,checkout?:string){
  if(!Number.isSafeInteger(seed)||seed<0||seed>0xffffffff||!Number.isInteger(size)||size<12||size>1024)
    throw new Error('Use an unsigned 32-bit seed and 12..1024 samples');
  if(!Number.isInteger(batchSize)||batchSize<1||batchSize>128)throw new Error('Use 1..128 results per session');
  const samples=receipts?generateReceipts(seed,size):generate(seed,size);
  if(osExits)samples.push(...measured());
  const counts={generated:size,measured:samples.length-size,batches:0,restores:0,resultChecks:0,failed:0};
  // Preserve the field-failure total used by the verification gate. Count
  // each expected result at most once per route, even after the example cap.
  const mismatches={results:0,byField:{} as Record<string,number>};
  const failures:{job:string;kind:string;route:string;field:string;expected:unknown;observed:unknown}[]=[];
  // A separate product checkout may have no experimental display options.
  // Passing them anyway would count several identical default runs as distinct.
  const displays=checkout===undefined?modes:[undefined] as const;
  await withProduct(checkout??current,async(root,api)=>{
    for(let start=0;start<samples.length;start+=batchSize){
      const batch=samples.slice(start,start+batchSize);
      counts.batches++;
      const f=fixture(join(root,'batch'+start),api);
      const verify=(id:string,route:string,mode?:ProcessDisplay)=>{
        const jobs=f.view(id).filter(m=>m.role==='toolResult');
        const affected=new Set<string>();
        function mismatch(s:Example,field:string,expected:unknown,observed:unknown){
          counts.failed++;
          mismatches.byField[field]=(mismatches.byField[field]??0)+1;
          if(field!=='result-count')affected.add(s.id);
          if(failures.length<32)failures.push({job:s.id,kind:s.kind,route,field,expected,observed});
        }
        if(jobs.length!==batch.length)mismatch(batch[0],'result-count',batch.length,jobs.length);
        for(const [i,s] of batch.entries()){
          counts.resultChecks++;
          const job=jobs[i];
          if(!job){mismatch(s,'missing',true,false);continue;}
          const status=(job.details as RecordValue|undefined)?.processStatus as RecordValue|undefined;
          const state=typeof s.expected==='number'?'exited':s.expected;
          if(s.origin){
            // Pi can preserve the original details object. Claude and the
            // return to Codex reconstruct typed facts from a row receipt.
            const source=route.includes('/claude/')||route.endsWith('/codex')?'capsule-history':s.origin;
            if(status?.source!==source)mismatch(s,'source',source,status?.source??null);
          }
          if(status?.state!==state)mismatch(s,'state',state,status?.state??null);
          const code=typeof s.expected==='number'?s.expected:undefined;
          if(status?.exitCode!==code)mismatch(s,'code',code??null,status?.exitCode??null);
          const error=code!==undefined&&code!==0;
          if(job.isError!==error)mismatch(s,'error',error,job.isError);
          const text=content(job);
          if(!text.includes(s.body)&&!text.includes(JSON.stringify(s.body).slice(1,-1)))
            mismatch(s,'output','original text','missing or reordered');
          if(s.origin==='capsule-history'){
            // Each failing host conversion adds its own import annotation.
            // It must not recompute a fresh display from a historical receipt.
            const prefix=error&&route.includes('/')?(route.endsWith('/codex')?
              '[Imported '+(route.includes('/pi/')?'pi bash':'claude Bash')+' failure]\n':'')+
                '[Imported codex exec_command failure]\n':'';
            if(text!==prefix+s.body)mismatch(s,'redisplay','unchanged history plus host labels','modified text');
          }else if(mode==='attributed'){
            const expected=s.expected==='unknown'?'Process status is unknown.':s.expected==='running'?'No final exit yet.':
              'Process '+(s.expected===0?'succeeded':'failed')+' with exit code '+s.expected+'.';
            if(!text.endsWith(expected))mismatch(s,'record',expected,text.slice(-72));
            const markers=(t:string)=>t.split('[Capsule process record]').length-1;
            if(markers(text)!==markers(s.body)+1)mismatch(s,'added-records',1,markers(text)-markers(s.body));
          }
        }
        mismatches.results+=affected.size;
      };
      for(const shuffle of [false,true]){
        const route=shuffle?'late':'inline';
        const source=f.source('codex',history(batch,seed+start,shuffle));
        verify(source,route);
        // Mirror both event orders through every receiver and back. No
        // native client process, provider credentials or live agent required.
        for(const host of targets)for(const mode of displays){
          const label=[route,host,mode??'default'].join('/');
          const received=f.receive(source,host,mode?{processDisplay:mode}:{}).recapture();
          verify(received,label,mode);
          const returned=f.receive(received,'codex').recapture();
          verify(returned,label+'/codex',mode);
          counts.restores+=2;
        }
      }
    }
  });
  return {seed,batchSize,profile:receipts?'receipts':'native',displayModes:displays.map(m=>m??'default'),counts,mismatches,failures};
}

if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{seed:{type:'string',default:'20875'},size:{type:'string',default:'96'},
      'os-exits':{type:'boolean'},receipts:{type:'boolean'},'batch-size':{type:'string',default:'32'},checkout:{type:'string'},output:{type:'string'},help:{type:'boolean'}}});
    if(v.help)console.log('bun run benchmark:ir:invariants [--checkout TRUSTED_DIR] [--seed UINT32] [--size 12..1024] [--batch-size 1..128] [--os-exits] [--receipts] [--output NEW.json]');
    else{
      if(v.checkout!==undefined&&!v.checkout.trim())throw new Error('Expected a trusted checkout directory');
      const checkout=v.checkout===undefined?undefined:resolve(v.checkout);
      const evaluator=createHash('sha256').update(readFileSync(import.meta.path,'utf8').replaceAll('\r\n','\n')).digest('hex');
      const report={format:'capsule-ir-invariants/v1',environment:provenance(checkout??current),evaluator,
        ...await invariants(Number(v.seed),Number(v.size),v['os-exits'],v.receipts,Number(v['batch-size']),checkout)};
      if(v.output)writeFileSync(v.output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log(JSON.stringify({seed:report.seed,profile:report.profile,displayModes:report.displayModes,
        batchSize:report.batchSize,counts:report.counts,mismatches:report.mismatches,examples:report.failures.slice(0,5)},null,2));
      if(report.counts.failed)process.exitCode=1;
    }
  }catch(e){console.error(e);process.exitCode=2;}
}
