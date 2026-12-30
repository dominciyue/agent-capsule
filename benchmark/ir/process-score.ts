import {isDeepStrictEqual as same} from 'node:util';
import type {RecordValue} from '../../src/types.ts';
import type {Target} from './fixtures.ts';

export interface ProcessCase {
  id:string;
  kind:string;
  body:string;
  expected:number|'running'|'unknown';
  origin:string;
  command?:string;
  toolError?:boolean;
  desktop?:{script:string;blocks:string[]};
}
export interface Route {host?:Target;returned?:boolean;mode?:'adaptive'|'attributed'}
export interface Issue {job:string|null;kind:string;field:string;expected:unknown;observed:unknown}

const object=(v:unknown):v is RecordValue=>!!v && typeof v==='object' && !Array.isArray(v);
const failed=(s:ProcessCase)=>!!s.toolError || typeof s.expected==='number'&&s.expected!==0;

// This is a contract for the bounded synthetic fixtures. Compare complete text
// blocks, including allowed host annotations, without invoking any renderer.
export function expectedText(s:ProcessCase,{host,returned,mode}:Route){
  if(!host)return s.desktop?.blocks??[s.body];
  const code=s.expected,error=failed(s);
  const original=error&&!s.desktop?'[Imported codex exec_command failure]\n'+s.body:s.body;
  let blocks=[original];
  if(s.origin!=='capsule-history'){
    if(mode==='attributed'){
      const message=code==='unknown'?'No final exit was recorded. Process status is unknown.':
        code==='running'?'Process still running. No final exit yet.':
        'Process '+(code===0?'succeeded':'failed')+' with exit code '+code+'.';
      blocks=['[Quoted tool output begins]\n'+original+'\n[Quoted tool output ends]\n[Capsule process record] '+message];
    }else if(mode==='adaptive'){
      if(/[\r\n]/.test(original)){
        const fact=typeof code==='number'?{state:'exited',exitCode:code}:{state:code};
        blocks=[JSON.stringify({historicalOutput:[original],recordedProcess:fact})];
      }else{
        const label=code==='running'?'still running':code==='unknown'?'exit unknown':'exit code '+code;
        blocks.unshift('[Process '+label+']\n');
      }
    }else if(host==='claude'){
      if(s.origin==='codex-exec-command-end')blocks.unshift('[Codex recorded process exit code '+code+'.]\n');
      if(s.desktop&&code==='unknown')blocks.unshift('[Codex did not establish a final process exit code.]\n');
    }
  }
  if(!returned)return blocks;
  const label=host==='pi'?'pi bash':'claude Bash';
  return [blocks.map(text=>error?'[Imported '+label+' failure]\n'+text:text).join('\n')];
}

function textBlocks(content:unknown){
  if(typeof content==='string')return [content];
  if(!Array.isArray(content)||!content.every(b=>object(b)&&b.type==='text'&&typeof b.text==='string'))return;
  return content.map(b=>b.text);
}

// Synthetic calls have unique, portable IDs. Verify each pair by identity,
// not by position. An extra result is a route defect, never a random job's.
export function scoreBatch(batch:ProcessCase[],rows:RecordValue[],route:Route={}){
  const ids=new Set(batch.map(s=>s.id));
  if(!ids.size||ids.size!==batch.length||ids.has(''))throw new Error('Expected distinct nonempty fixture IDs');
  if(!route.host&&(route.returned||route.mode))throw new Error('Receiver required for this route');
  const calls=new Map<string,RecordValue[]>(),results=new Map<string,RecordValue[]>();
  const issues:Issue[]=[];
  function add(map:Map<string,RecordValue[]>,id:unknown,row:RecordValue){
    if(typeof id!=='string'||!ids.has(id)){
      issues.push({job:null,kind:'route',field:map===calls?'extra-call':'extra-result',expected:'known ID',observed:'unmatched'});
      return;
    }
    const list=map.get(id);
    if(list)list.push(row);else map.set(id,[row]);
  }
  for(const row of rows){
    if(row.role==='assistant'&&Array.isArray(row.content))
      for(const b of row.content)if(object(b)&&b.type==='toolCall')add(calls,b.id,b);
    if(row.role==='toolResult')add(results,row.toolCallId,row);
  }
  for(const s of batch){
    const check=(field:string,expected:unknown,observed:unknown)=>{
      if(!same(expected,observed))issues.push({job:s.id,kind:s.kind,field,
        expected:expected===undefined?'absent':expected,observed:observed===undefined?'absent':observed});
    };
    const call=calls.get(s.id)??[],result=results.get(s.id)??[];
    check('call-count',1,call.length);
    check('result-count',1,result.length);
    const wrapper=!route.host&&s.desktop;
    const receiver=route.host&&!route.returned;
    const name=wrapper?'exec':receiver?route.host==='pi'?'bash':'Bash':'exec_command';
    if(call.length===1){
      check('call-name',name,call[0].name);
      const args=call[0].arguments;
      const cmd=object(args)?args[wrapper?'input':receiver?'command':'cmd']:undefined;
      check('command',true,cmd===(wrapper?wrapper.script:s.command??'check-fixture'));
    }
    if(result.length!==1)continue;
    const job=result[0];
    check('result-name',name,job.toolName);
    check('output',true,same(expectedText(s,route),textBlocks(job.content)));
    check('error',wrapper?false:failed(s),job.isError);
    const details=object(job.details)?job.details:undefined;
    const status=object(details?.processStatus)?details.processStatus:undefined;
    if(wrapper){
      // Desktop children are projected only on a foreign handoff.
      check('wrapper-status',undefined,details?.processStatus);
    }else{
      check('source',route.returned||route.host==='claude'?'capsule-history':s.origin,status?.source);
      check('state',typeof s.expected==='number'?'exited':s.expected,status?.state);
      check('code',typeof s.expected==='number'?s.expected:undefined,status?.exitCode);
    }
    if(details?.exitCode!==undefined)check('detail-code',!wrapper&&typeof s.expected==='number'?s.expected:undefined,details.exitCode);
  }
  return issues;
}

export function fieldCounts(issues:Issue[]){
  const byField:Record<string,number>={};
  for(const issue of issues)byField[issue.field]=(byField[issue.field]??0)+1;
  return {results:new Set(issues.flatMap(i=>i.job===null?[]:[i.job])).size,byField};
}
