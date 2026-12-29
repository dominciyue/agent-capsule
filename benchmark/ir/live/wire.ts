import {task,followup,handoff,type Entry} from './scenarios.ts';

type Block={type:string;text?:string;id?:string;tool_use_id?:string;input?:{command?:string};content?:string|Block[];is_error?:boolean};
type Message={role:string;content?:string|Block[];tool_call_id?:string;tool_calls?:{id:string;function:{arguments:string}}[];isError?:boolean};
const body=(content:Message['content'])=>typeof content==='string'?content:
  (content??[]).filter(b=>b.type==='text').map(b=>b.text).join('');

// Drop dynamic host prompts, paths, tool IDs and timestamps. Match the result
// by its ID first. Only synthetic commands and their visible results leave here.
export function readWire(messages:Message[],extended:boolean|'large'=false):Entry[]{
  const dialogue=messages.map(m=>body(m.content)).join('\n');
  if(![task,handoff,followup].every(t=>dialogue.includes(t)))throw new Error('Missing synthetic conversation on provider request');
  const calls=new Map<string,string>(),results=new Map<string,Entry>();
  function call(id?:string,command?:string){
    if(!id || !command || !['check-fixture','build-fixture','test-fixture'].includes(command) || calls.has(id))
      throw new Error('Unexpected history on provider request');
    calls.set(id,command);
  }
  function result(id:string|undefined,content:Message['content'],error?:boolean){
    const command=id&&calls.get(id);
    const output=body(content);
    const limit=extended==='large'?2*1024*1024:extended?32768:1024;
    if(!id || !command || results.has(id) || !output || output.length>limit)throw new Error('Missing or unexpected result');
    results.set(id,{command,output,...(typeof error==='boolean'?{error}:{})});
  }
  for(const m of messages){
    for(const t of m.tool_calls??[])call(t.id,JSON.parse(t.function.arguments).command);
    if(m.role==='tool')result(m.tool_call_id,m.content,m.isError);
    if(Array.isArray(m.content))for(const b of m.content){
      if(b.type==='tool_use')call(b.id,b.input?.command);
      if(b.type==='tool_result')result(b.tool_use_id,b.content,b.is_error);
    }
  }
  if(results.size!==calls.size)throw new Error('Incomplete provider history');
  return [...calls.keys()].map(id=>results.get(id)!);
}
