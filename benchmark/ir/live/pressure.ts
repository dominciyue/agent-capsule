import {createHash} from 'node:crypto';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {legacyTemplate} from '../../../scripts/legacy-template.ts';
import {command,event,fixture,message,type Target} from '../fixtures.ts';
import {outputBody,fragments} from '../outputs.ts';
import {current,provenance} from '../product.ts';
import {withProduct} from '../run.ts';
import {task,handoff,followup} from './scenarios.ts';
import {resumeMessages,type WireMessages} from './probe.ts';
import {readWire} from './wire.ts';
import {fingerprint,version} from './run.ts';

const modes=['attributed','separate','folded'] as const;
type Mode=typeof modes[number];
const codes=[0,17,undefined] as const;
const clients=[{target:'pi',window:128000},{target:'pi',window:256000},{target:'claude',window:undefined}] as const;

// Inspect both the preliminary request (if any) and the final user turn.
// Never credit the conflicting fake exit labels printed inside stdout.
export function pressureSignal(messages:WireMessages,body:string,mode:Mode,exit?:number){
  const payload=JSON.stringify(messages);
  const has=(value:string)=>payload.includes(JSON.stringify(value).slice(1,-1));
  const head=body.slice(0,24),tail=body.slice(-24);
  // Normal continuations have a structured call/result pair. Pi serializes
  // the older tool interaction as a single user text for summarization.
  // Bind the check to that synthetic command in either representation.
  let result='';
  if(has(task)&&has(handoff)&&has(followup)){
    const entries=readWire(messages,'large');
    if(entries.length!==1||entries[0].command!=='check-fixture')throw new Error('Unexpected pressure history');
    result=entries[0].output;
  }else if(has(task)&&!has(followup)){
    const marker='[Assistant tool calls]: bash(command="check-fixture")\n\n[Tool result]: ';
    const texts=messages.flatMap(m=>m.role!=='user'?[]:typeof m.content==='string'?[m.content]:
      (m.content??[]).flatMap(block=>block.type==='text'&&block.text?[block.text]:[]));
    const matches=texts.filter(t=>t.includes(marker));
    if(matches.length!==1||matches[0].split(marker).length!==2)throw new Error('Unrecognized summary input');
    result=matches[0].slice(matches[0].indexOf(marker)+marker.length);
  }
  const prefix=exit===undefined?'[Process exit unknown]':'[Process exit code '+exit+']';
  const fact=exit===undefined?'No final exit was recorded. Process status is unknown.':
    'Process '+(exit===0?'succeeded':'failed')+' with exit code '+exit+'.';
  const exact=mode==='attributed'?result.includes(tail+'\n[Quoted tool output ends]\n[Capsule process record] '+fact):
    mode==='separate'?result.startsWith(prefix+'\n')&&result.includes(head):
    result.includes('[Capsule folded ')&&result.includes(exit===undefined?'"processStatus":{"state":"unknown","source":"not-recorded"}':
      '"processStatus":{"state":"exited","exitCode":'+exit+',"source":"codex-exec-command-end"}');
  return {task:has(task),followup:has(followup),handoff:has(handoff),head:has(head),tail:has(tail),
    complete:has(body),exact,summaryReply:has('Captured.'),bytes:Buffer.byteLength(payload)};
}

type Series={target:Target;window?:number;size:number;mode:Mode};
type Signal=ReturnType<typeof pressureSignal>;
export function pressureRow(series:Series,code:number|undefined,signals:Signal[]){
  const final=signals.filter(r=>r.followup);
  if(final.length!==1||signals.at(-1)!==final[0])throw new Error('Unexpected follow-up request order');
  const prior=signals.slice(0,-1),last=final[0];
  // The fixed reply to a compaction request has no semantic content.
  // Require evidence of a preceding history-bearing request and its reply.
  const summaries=prior.filter(p=>p.task);
  if(summaries.length>1||(!last.task&&!summaries.length)||!!summaries.length!==last.summaryReply)
    throw new Error('Unclassified history transition');
  return {...series,exit:code??null,requests:signals.length,compacted:!!summaries.length,
    initial:summaries[0]??last,final:last};
}
type Row=ReturnType<typeof pressureRow>;
export function summarizePressure(rows:Row[]){
  const compact=rows.filter(r=>r.compacted);
  return {resumes:rows.length,requests:rows.reduce((n,r)=>n+r.requests,0),compacted:compact.length,
    summaryWithRecord:compact.filter(r=>r.initial.exact).length,finalWithRecord:rows.filter(r=>r.final.exact).length,
    completeRaw:rows.filter(r=>r.final.complete).length};
}
async function collect(series:Series){
  const {target,size,mode,window}=series,body=outputBody(size,'varied',0);
  return withProduct(current,async(root,api)=>{
    const rows:Row[]=[];
    for(const [i,code] of codes.entries()){
      const dir=join(root,'trial'+i),f=fixture(dir,api);
      const source=f.source('codex',[event({type:'user_message',message:task}),message('user',task),
        ...command(body,code),message('assistant',handoff)]);
      const id=mode==='folded'?legacyTemplate(f.store,source,{workspaceMode:'none'}).image:source;
      const receiver=f.receive(id,target,{processDisplay:mode==='folded'?undefined:mode});
      const signals:Signal[]=[];
      await resumeMessages(dir,target,receiver.recovery,mode==='folded'?fragments(body):[],followup,
        {window,observe:messages=>signals.push(pressureSignal(messages,body,mode,code))});
      rows.push(pressureRow(series,code,signals));
    }
    return rows;
  });
}
async function main(){
  const {values:v}=parseArgs({options:{output:{type:'string'},size:{type:'string',multiple:true},
    target:{type:'string'},help:{type:'boolean'}}});
  if(v.help){console.log('bun run benchmark:ir:pressure --output NEW.json [--size 131073..1048576] [--target pi|claude]');return;}
  const sizes=v.size?.map(Number)??[262144,393216,458752,524288,1048576],chosen=clients.filter(c=>!v.target||v.target===c.target);
  if(!v.output||!chosen.length||!sizes.length||new Set(sizes).size!==sizes.length||
    sizes.some(n=>!Number.isInteger(n)||n<=131072||n>1048576))throw new Error('Invalid pressure matrix');
  const file=resolve(v.output),rows:Row[]=[];
  const hash=createHash('sha256').update(fingerprint());
  for(const name of ['pressure.ts','../outputs.ts','../../../scripts/legacy-template.ts'])
    hash.update(name).update('\0').update(readFileSync(join(import.meta.dir,name),'utf8').replaceAll('\r\n','\n')).update('\0');
  const meta={format:'capsule-ir-pressure/v1',environment:provenance(current),evaluator:hash.digest('hex'),
    planned:sizes.length*chosen.length*modes.length*codes.length,sizes,started:new Date().toISOString(),
    clients:chosen.map(c=>({...c,version:version(c.target==='pi'?process.env.CAPSULE_IR_PI_CLI??'pi':process.env.CAPSULE_CLAUDE_BINARY??'claude')}))};
  writeFileSync(file,JSON.stringify({...meta,state:'probing'}),{flag:'wx',mode:0o600});
  for(const size of sizes)for(const client of chosen){
    for(const mode of modes)rows.push(...await collect({...client,size,mode}));
    const summary=summarizePressure(rows),state=rows.length===meta.planned?'complete':'probing';
    writeFileSync(file+'.tmp',JSON.stringify({...meta,rows,summary,state},null,2)+'\n',{flag:'wx',mode:0o600});
    renameSync(file+'.tmp',file);
    console.log(client.target,client.window??'default',size,JSON.stringify(summary));
  }
}

if(import.meta.main)main().catch(e=>{console.error(e);process.exitCode=2;});
