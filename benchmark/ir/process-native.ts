import {isDeepStrictEqual as same} from 'node:util';
import type {RecordValue} from '../../src/types.ts';
import type {Target} from './fixtures.ts';
import {expectedText,type Issue,type ProcessCase} from './process-score.ts';

const object=(v:unknown):v is RecordValue=>!!v&&typeof v==='object'&&!Array.isArray(v);
type NativeResult={row:RecordValue;block:RecordValue};

// Independently inspect the written receiver transcript, before Capsule
// reads it back. A writer/reader pair can agree on a malformed extension.
export function scoreNative(batch:ProcessCase[],rows:RecordValue[],host:Target,returned=false){
  const found=new Map<string,NativeResult[]>(),issues:Issue[]=[];
  const ids=new Set(batch.map(s=>s.id));
  const unexpected=(field:string)=>issues.push({job:null,kind:'route',field,expected:0,observed:1});
  const add=(id:unknown,row:RecordValue,block:RecordValue)=>{
    if(typeof id!=='string'||!ids.has(id)){unexpected('extra-result');return;}
    const list=found.get(id);
    if(list)list.push({row,block});else found.set(id,[{row,block}]);
  };
  for(const row of rows){
    if(returned){
      const p=row.payload;
      if(!object(p))continue;
      if(row.type==='event_msg'&&p.type==='exec_command_end')unexpected('invented-event');
      if(row.type==='response_item'&&p.type==='function_call_output')add(p.call_id,row,p);
    }else{
      const m=row.message;
      if(!object(m))continue;
      if(host==='pi'&&row.type==='message'&&m.role==='toolResult')add(m.toolCallId,row,m);
      if(host==='claude'&&row.type==='user'&&m.role==='user'&&Array.isArray(m.content))
        for(const block of m.content)if(object(block)&&block.type==='tool_result')add(block.tool_use_id,row,block);
    }
  }
  for(const s of batch){
    const check=(field:string,ok:boolean)=>{
      if(!ok)issues.push({job:s.id,kind:s.kind,field,expected:true,observed:false});
    };
    const entries=found.get(s.id)??[];
    check('result-count',entries.length===1);
    if(entries.length!==1)continue;
    const {row,block}=entries[0],code=s.expected;
    const fact=typeof code==='number'?{state:'exited',exitCode:code}:{state:code};
    const error=!!s.toolError||typeof code==='number'&&code!==0;
    const blocks=expectedText(s,{host,returned});
    check('output',returned?block.output===blocks[0]:same(block.content,blocks.map(text=>({type:'text',text}))));
    check('payload',!['agentGoImport','capsuleProcessStatus','capsuleOmittedError','capsuleHistory'].some(k=>k in block));
    if(!returned&&host==='pi'){
      check('error',block.isError===error);
      check('status',object(block.details)&&same(block.details.processStatus,{...fact,source:s.origin}));
    }else{
      if(!returned)check('error',block.is_error===error);
      const toolError=returned&&error&&(code===0||typeof code!=='number');
      const receipt={version:1,callId:s.id,...fact,...(toolError?{toolError:true}:{})};
      check('receipt',row.agentGoImport===1&&same(row.capsuleProcessStatus,receipt)&&row.capsuleOmittedError===undefined);
    }
  }
  return issues;
}
