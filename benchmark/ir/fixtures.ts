import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Product} from './product.ts';
import type {RecordValue} from '../../src/types.ts';
import {nativeSurface} from '../../test/regression-corpus/native-surface.ts';
import type {Outcome} from './score.ts';

export type Host='codex'|'pi'|'claude'|'dsh';
export type Target='pi'|'claude';
export const targets=['pi','claude'] as const;
export const stamp='2026-01-01T00:00:00.000Z';
export const sessionId='65c4a986-f76f-48da-92f2-c951ce1e9751';
export const text=(value:string)=>({type:'text',text:value});
export const jsonl=(rows:RecordValue[])=>rows.map(r=>JSON.stringify(r)+'\n').join('');
export const event=(payload:RecordValue)=>({timestamp:stamp,type:'event_msg',payload});
export const item=(payload:RecordValue)=>({timestamp:stamp,type:'response_item',payload});
export const message=(role:'user'|'assistant',value:string)=>item({type:'message',role,
  content:[{type:role==='user'?'input_text':'output_text',text:value}]});
export const turn=(prompt:string,answer:string)=>[
  event({type:'user_message',message:prompt}),message('user',prompt),message('assistant',answer),
];
export function command(output:string,exit?:number,extra:RecordValue={}):RecordValue[] {
  return [item({type:'function_call',name:'exec_command',call_id:'job',arguments:JSON.stringify({cmd:'check-fixture',...extra})}),
    ...(exit===undefined?[]:[event({type:'exec_command_end',call_id:'job',exit_code:exit})]),
    item({type:'function_call_output',call_id:'job',output})];
}
export function parallel(exit:number|null|undefined):RecordValue[] {
  const script="text(await Promise.all([tools.exec_command({cmd:'build-fixture'}),tools.exec_command({cmd:'test-fixture'})]));";
  const output=JSON.stringify([{chunk_id:'abcdef',exit_code:0,output:'build log'},{chunk_id:'fedcba',exit_code:exit,output:'test log'}]);
  return [item({type:'custom_tool_call',name:'exec',call_id:'trace',input:script}),
    item({type:'custom_tool_call_output',call_id:'trace',output})];
}
export const tools=(rows:RecordValue[])=>[message('user','Inspect the recorded jobs.'),...rows,message('assistant','Here are the records.')];

export function piRows(lines:string[],parentOf:Record<string,string>={}):RecordValue[] {
  return lines.map((line,i)=>{
    const id=String(i+1);
    return {type:'message',id,parentId:parentOf[id]??(i?String(i):null),timestamp:stamp,
      message:{role:i%2?'assistant':'user',timestamp:i,...(i%2?{provider:'fixture',model:'fixture'}:{}),content:[text(line)]}};
  });
}

export function content(m:RecordValue) {
  return typeof m.content==='string'?m.content:(m.content as RecordValue[]).map(b=>String(b.text??'')).join('');
}

export function outcome(b:RecordValue,error:unknown=b.isError):Outcome {
  const details=b.details as RecordValue|undefined;
  const status=details?.processStatus as RecordValue|undefined;
  const exit=status?.exitCode??details?.exitCode;
  return {text:content(b),error:typeof error==='boolean'?error:null,
    exit:typeof exit==='number'?exit:null,state:typeof status?.state==='string'?status.state:null};
}

// Read receiver-native flags independently of the product's capture parser.
export function outcomes(host:Target,rows:RecordValue[]):Outcome[] {
  const found:Outcome[]=[];
  for(const row of rows) {
    const m=row.message as RecordValue|undefined;
    if(!m)continue;
    const blocks=host==='pi'?(m.role==='toolResult'?[m]:[]):
      Array.isArray(m.content)?(m.content as RecordValue[]).filter(b=>b.type==='tool_result'):[];
    for(const b of blocks){
      found.push(outcome(b,host==='pi'?b.isError:b.is_error));
    }
  }
  return found;
}

export function fixture(root:string,api:Product) {
  const {Store,load,save}=api;
  const work=join(root,'work'),store=new Store(join(root,'store'));
  mkdirSync(work,{recursive:true});
  let counter=0;
  const path=(label:string)=>join(root,label+'-'+(++counter));
  const capture=(harness:Host,workspace:string,session:string,workspaceMode:'none'|'all'='none')=>
    save(store,{session,harness,workspace,workspaceMode,statCache:false}).image;
  const sourceFile=(host:'pi'|'codex')=>join(root,host+'.jsonl');
  function source(host:'pi'|'codex',rows:RecordValue[],mode:'none'|'all'='none') {
    const file=sourceFile(host);
    const header:RecordValue=host==='pi'?{type:'session',version:3,id:sessionId,cwd:work,timestamp:stamp}:
      {type:'session_meta',timestamp:stamp,payload:{id:sessionId,cwd:work,timestamp:stamp,originator:'codex_exec',cli_version:'0.135.0'}};
    writeFileSync(file,jsonl([header,...rows]));
    return capture(host,work,file,mode);
  }
  function receive(id:string,target:Host,opts:Parameters<typeof load>[4]={}) {
    const recovery=load(store,id,path('into'),target,opts);
    const raw=readFileSync(recovery.session,'utf8');
    const rows:RecordValue[]=raw.trimEnd().split(/\r?\n/).map(l=>JSON.parse(l));
    return {recovery,rows,surface:nativeSurface(target,rows),
      recapture:()=>capture(target,recovery.workspace,recovery.session)};
  }
  const view=(id:string)=>store.image(id).view.messages.map(k=>store.json<RecordValue>(k));
  return {api,store,work,path,sourceFile,source,capture,receive,view};
}
export type Fixture=ReturnType<typeof fixture>;
