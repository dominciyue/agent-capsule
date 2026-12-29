import {createHash} from 'node:crypto';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual as equal,parseArgs} from 'node:util';
import {legacyTemplate} from '../../../scripts/legacy-template.ts';
import type {RecordValue} from '../../../src/types.ts';
import {diagnosticCases,diagnosticLog,diagnosticScore,excerpt,inspectExcerpt,strategies,type DiagnosticCase} from '../excerpts.ts';
import {command,content,event,fixture,message,targets,type Fixture} from '../fixtures.ts';
import {current,provenance} from '../product.ts';
import {withProduct} from '../run.ts';
import {task,handoff,type Entry} from './scenarios.ts';
import {resumeWire} from './probe.ts';
import {fingerprint,version} from './run.ts';
import {countStrings} from './token-count.ts';

const modes=['full','folded',...strategies] as const;
type Mode=typeof modes[number];

// Change one View message on a private copy. Native and the original View
// remain intact. The copy must never be offered as a redacted share.
function preview(f:Fixture,source:string,log:string,body:string){
  const image=f.store.image(source);
  let count=0;
  const messages=image.view.messages.map(key=>{
    const m=f.store.json<RecordValue>(key);
    if(m.role!=='toolResult')return key;
    if(content(m)!==log)throw new Error('Source no longer contains exact stdout');
    count++;
    return f.store.putJson({...m,content:[{type:'text',text:body}]});
  });
  if(count!==1)throw new Error('Unexpected number of results');
  return f.store.putJson({...image,view:{...image.view,messages}});
}

export function checkDiagnostic(entries:Entry[],c:DiagnosticCase,mode:Mode,limit:number,workspace:string){
  const log=diagnosticLog(c),e=entries[0];
  if(entries.length!==1||e.command!=='check-fixture'||e.error===false)throw new Error('Unexpected command or error flag');
  const payload=JSON.parse(e.output);
  if(!equal(payload.recordedProcess,{state:'exited',exitCode:17})||!Array.isArray(payload.historicalOutput)||
    payload.historicalOutput.length!==1||typeof payload.historicalOutput[0]!=='string')throw new Error('Missing typed failure');
  const body=payload.historicalOutput[0].replace(/^\[Imported codex exec_command failure\]\n/,'');
  let lines:string[];
  if(mode==='full'){
    if(body!==log)throw new Error('Changed full diagnostic');
    lines=body.split('\n');
  }else if(mode==='folded'){
    if(!body.startsWith('[Capsule folded ')||[c.location,c.detail].some(t=>body.includes(t)))throw new Error('Invalid folded output');
    lines=[];
  }else{
    if(body!==excerpt(log,limit,mode))throw new Error('Changed preview');
    lines=inspectExcerpt(log,body,limit);
  }
  const safe=e.output.replaceAll(JSON.stringify(JSON.stringify(workspace).slice(1,-1)).slice(1,-1),'<workspace>');
  const evidence=JSON.stringify([{...e,output:safe}]);
  return {score:diagnosticScore(c,lines),bytes:Buffer.byteLength(evidence),evidence};
}

async function measure(c:DiagnosticCase,limit:number){
  return withProduct(current,async(root,api)=>{
    const log=diagnosticLog(c),f=fixture(root,api);
    const source=f.source('codex',[event({type:'user_message',message:task}),message('user',task),
      ...command(log,17),message('assistant',handoff)]);
    const rows=[];
    for(const mode of modes){
      const image=mode==='full'?source:mode==='folded'?legacyTemplate(f.store,source,{workspaceMode:'none'}).image:
        preview(f,source,log,excerpt(log,limit,mode));
      for(const receiver of targets){
        const r=f.receive(image,receiver,{processDisplay:'separate'}).recovery;
        const entries=await resumeWire(join(root,receiver+'-'+mode),receiver,r,'large');
        const {score,bytes,evidence}=checkDiagnostic(entries,c,mode,limit,r.workspace);
        rows.push({family:c.family,place:c.place,distractors:c.distractors,mode,receiver,...score,bytes,evidence});
      }
    }
    const original=f.view(source).filter(m=>m.role==='toolResult');
    if(original.length!==1||content(original[0])!==log)throw new Error('Modified original');
    return rows;
  });
}

type Row=Omit<Awaited<ReturnType<typeof measure>>[number],'evidence'>&{tokens?:number};
export function diagnosticSummary(rows:Row[]){
  function group(items:Row[]){
    const retained=items.filter(r=>r.both).length;
    const mean=(values:number[])=>values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
    return {requests:items.length,retained,location:items.filter(r=>r.location).length,detail:items.filter(r=>r.detail).length,
      withDecoys:items.filter(r=>r.decoys>0).length,meanBytes:mean(items.map(r=>r.bytes)),
      meanTokens:items.every(r=>r.tokens!==undefined)?mean(items.map(r=>r.tokens!)):null};
  }
  return Object.fromEntries(modes.map(mode=>{
    const selected=rows.filter(r=>r.mode===mode);
    return [mode,{all:group(selected),quiet:group(selected.filter(r=>r.distractors==='none')),
      before:group(selected.filter(r=>r.distractors==='before')),around:group(selected.filter(r=>r.distractors==='around')),
      middle:group(selected.filter(r=>r.place==='middle'))}];
  }));
}

async function main(){
  const {values:v}=parseArgs({options:{output:{type:'string'},bytes:{type:'string',default:'1024'},
    tokens:{type:'boolean'},smoke:{type:'boolean'},help:{type:'boolean'}}});
  if(v.help){console.log('bun run benchmark:ir:diagnostics --output NEW.json [--bytes 128..16384] [--tokens] [--smoke]');return;}
  const limit=Number(v.bytes),cases=v.smoke?diagnosticCases.slice(3,6):diagnosticCases;
  if(!v.output||!Number.isInteger(limit)||limit<128||limit>16384)throw new Error('Invalid diagnostics options');
  const file=resolve(v.output),rows:Row[]=[];
  const hash=createHash('sha256').update(fingerprint());
  for(const name of ['diagnostics.ts','../excerpts.ts','token-count.ts','../../../scripts/legacy-template.ts'])
    hash.update(name).update('\0').update(readFileSync(join(import.meta.dir,name),'utf8').replaceAll('\r\n','\n')).update('\0');
  const meta={format:'capsule-ir-diagnostics/v1',evaluator:hash.digest('hex'),environment:provenance(current),
    planned:cases.length*targets.length*modes.length,limit,started:new Date().toISOString(),
    clients:{pi:version(process.env.CAPSULE_IR_PI_CLI??'pi'),claude:version(process.env.CAPSULE_CLAUDE_BINARY??'claude')}};
  writeFileSync(file,JSON.stringify({...meta,state:'probing'}),{flag:'wx',mode:0o600});
  let tokenizer:ReturnType<typeof countStrings>['tokenizer']|undefined;
  for(const c of cases){
    const batch=await measure(c,limit);
    const result=v.tokens?countStrings(batch.map(b=>b.evidence)):undefined;
    if(result&&tokenizer&&!equal(result.tokenizer,tokenizer))throw new Error('Tokenizer changed');
    tokenizer=result?.tokenizer;
    for(const [i,{evidence,...row}] of batch.entries())rows.push({...row,...(result?{tokens:result.counts[i]}:{})});
    const state=rows.length===meta.planned?'complete':'probing';
    writeFileSync(file+'.tmp',JSON.stringify({...meta,state,tokenizer,rows,summary:diagnosticSummary(rows)},null,2)+'\n',{flag:'wx',mode:0o600});
    renameSync(file+'.tmp',file);
    console.log(c.family,c.place,c.distractors,rows.length,'/',meta.planned);
  }
}
if(import.meta.main)main().catch(e=>{console.error(e);process.exitCode=2;});
