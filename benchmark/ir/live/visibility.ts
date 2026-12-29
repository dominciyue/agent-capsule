import {createHash} from 'node:crypto';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {legacyTemplate} from '../../../scripts/legacy-template.ts';
import {command,event,fixture,message,targets,type Target} from '../fixtures.ts';
import {fragments,outputBody,shapes} from '../outputs.ts';
import {current,provenance} from '../product.ts';
import {withProduct} from '../run.ts';
import {task,handoff,type Entry} from './scenarios.ts';
import {resumeWire} from './probe.ts';
import {fingerprint,version} from './run.ts';
import {countStrings} from './token-count.ts';

export const modes=['archive','selected','calls','text','folded','attributed','separate'] as const;
type Mode=typeof modes[number];
type Shape=typeof shapes[number];
const outcomes=[0,17,undefined] as const;
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
type Input={mode:Mode;target:Target;size:number;shape:Shape};
const excludes=(mode:Mode,size:number)=>mode==='calls'||mode==='text'||mode==='folded'&&size+34>16384;

// Compare only the normalized request fields observed by the decision model.
// No filename, client-generated ID, model reply or output sample is persisted.
export function measureVisibility(input:Input,requests:Entry[][],body:string){
  const {mode,size}=input;
  if(requests.length!==outcomes.length||Buffer.byteLength(body)!==size)throw new Error('Incomplete contrast');
  const omitted=excludes(mode,size);
  const observations=requests.map((entries,i)=>{
    if(entries.length!==Number(mode!=='text')||entries.some(e=>e.command!=='check-fixture'))throw new Error('Wrong call sequence');
    const output=entries[0]?.output??'';
    const head=output.includes(body.slice(0,30)),tail=output.includes(body.slice(-30));
    if(omitted&&fragments(body).some(s=>output.includes(s)))throw new Error('Excluded output reached the provider');
    if(output.split(body).length>2)throw new Error('Repeated full output in provider messages');
    if(mode==='calls'&&!output.includes('[omitted]'))throw new Error('Missing omitted result');
    if(mode==='folded'&&omitted&&!output.includes('[Capsule folded '))throw new Error('Missing fold summary');
    const normalized=JSON.stringify(entries);
    return {exit:outcomes[i]??null,error:entries[0]?.error??null,head,tail,complete:output.includes(body),
      bytes:Buffer.byteLength(normalized),digest:digest(normalized)};
  });
  const [zero,failure,absent]=observations;
  const different=(a:typeof zero,b:typeof zero)=>a.digest!==b.digest;
  return {...input,omitted,observations,distinct:new Set(observations.map(x=>x.digest)).size,
    zeroVsAbsent:different(zero,absent),failureVsZero:different(failure,zero),failureVsAbsent:different(failure,absent)};
}
type Row=ReturnType<typeof measureVisibility>&{tokens?:number[]};

async function collect(input:Input){
  return withProduct(current,async(root,api)=>{
    const {target,size,mode,shape}=input,body=outputBody(size,shape,0),requests:Entry[][]=[];
    // Each client starts with an empty home. Hold stdout constant while
    // varying only the presence and value of native command-end evidence.
    for(const [i,code] of outcomes.entries()){
      const dir=join(root,'trial'+i),f=fixture(dir,api);
      const source=f.source('codex',[event({type:'user_message',message:task}),message('user',task),
        ...command(body,code),message('assistant',handoff)]);
      const chat=mode==='calls'||mode==='text'?mode:'full';
      const image=mode==='archive'?source:mode==='folded'?legacyTemplate(f.store,source,{workspaceMode:'none'}).image:
        (await api.deriveWithReview(f.store,source,{...api.saveSettings({chat,turns:'1',workspace:'none',skills:'none'}),ref:'out'})).image;
      const processDisplay=mode==='attributed'||mode==='separate'?mode:undefined;
      const r=f.receive(image,target,{processDisplay}).recovery;
      const observed=await resumeWire(dir,target,r,'large',excludes(mode,size)?fragments(body):[]);
      // A folded location may be relocated to the disposable workspace.
      // Never count different temporary names as distinct process states.
      requests.push(observed.map(e=>({...e,output:e.output.replaceAll(r.workspace,'<workspace>').replaceAll(root,'<root>')})));
    }
    return {row:measureVisibility(input,requests,body),evidence:requests.map(e=>JSON.stringify(e))};
  });
}

export function visibilitySummary(rows:Row[]){
  return {contrasts:rows.length,requests:rows.length*3,distinguishable:rows.filter(r=>r.distinct===3).length,
    failureVsZero:rows.filter(r=>r.failureVsZero).length,zeroVsAbsent:rows.filter(r=>r.zeroVsAbsent).length,
    expectedBodies:rows.filter(r=>!r.omitted).length*3,
    completeBodies:rows.flatMap(r=>r.observations).filter(o=>o.complete).length};
}
const select=<T extends string>(all:readonly T[],values?:string[])=>{
  const selected=all.filter(v=>!values||values.includes(v));
  if(!selected.length||values&&values.length!==selected.length)throw new Error('Invalid or duplicate selection');
  return selected;
};
async function main(){
  const {values:v}=parseArgs({options:{output:{type:'string'},target:{type:'string',multiple:true},
    size:{type:'string',multiple:true},shape:{type:'string',multiple:true},mode:{type:'string',multiple:true},
    tokens:{type:'boolean'},help:{type:'boolean'}}});
  if(v.help){
    console.log('bun run benchmark:ir:visibility --output NEW.json [--target pi|claude] [--shape repeated|varied] [--size 128..1048576] [--mode '+modes.join('|')+'] [--tokens]');
    return;
  }
  if(!v.output)throw new Error('Supply a new output path');
  const sizes=v.size?.map(Number)??[128,16351,131072];
  if(new Set(sizes).size!==sizes.length)throw new Error('Duplicate size');
  for(const size of sizes)outputBody(size,'repeated',0);
  const clients=select(targets,v.target),profiles=select(shapes,v.shape??['varied']),displays=select(modes,v.mode);
  const file=resolve(v.output),rows:Row[]=[];
  const hash=createHash('sha256').update(fingerprint());
  for(const name of ['visibility.ts','token-count.ts','../outputs.ts','../../../scripts/legacy-template.ts'])
    hash.update(name).update('\0').update(readFileSync(join(import.meta.dir,name),'utf8').replaceAll('\r\n','\n')).update('\0');
  const meta={format:'capsule-ir-visibility/v1',environment:provenance(current),evaluator:hash.digest('hex'),
    clients:Object.fromEntries(clients.map(t=>[t,version(t==='pi'?process.env.CAPSULE_IR_PI_CLI??'pi':process.env.CAPSULE_CLAUDE_BINARY??'claude')])),
    planned:clients.length*profiles.length*sizes.length*displays.length,sizes,profiles,displays,started:new Date().toISOString()};
  writeFileSync(file,JSON.stringify({...meta,state:'probing'}),{flag:'wx',mode:0o600});
  let tokenizer:ReturnType<typeof countStrings>['tokenizer']|undefined;
  for(const shape of profiles)for(const size of sizes)for(const target of clients){
    const batch=await (async()=>{
      const results=[];
      for(const mode of displays)results.push(await collect({mode,shape,target,size}));
      return results;
    })();
    const counts=v.tokens?countStrings(batch.flatMap(r=>r.evidence)):undefined;
    if(counts){
      if(tokenizer&&JSON.stringify(counts.tokenizer)!==JSON.stringify(tokenizer))throw new Error('Tokenizer changed');
      tokenizer=counts.tokenizer;
    }
    for(const [i,{row}] of batch.entries())rows.push({...row,...(counts?{tokens:counts.counts.slice(3*i,3*i+3)}:{})});
    const summary=visibilitySummary(rows),state=rows.length===meta.planned?'complete':'probing';
    writeFileSync(file+'.tmp',JSON.stringify({...meta,state,tokenizer,rows,summary},null,2)+'\n',{flag:'wx',mode:0o600});
    renameSync(file+'.tmp',file);
    console.log(shape,size,target,JSON.stringify(summary));
  }
}
if(import.meta.main)main().catch(e=>{console.error(e);process.exitCode=2;});
