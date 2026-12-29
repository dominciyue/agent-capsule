import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {actions,instruction,type Entry,type Policy,type Step} from './scenarios.ts';
import {journeyPrompt,type JourneyAttempt} from './challenges.ts';
import {receiptNote,type alignRecords} from './bridge-records.ts';

// Pin the MCP program for the duration of a long matrix, just like the
// in-memory scorer. Individual sessions cannot pick up later source edits.
const service=readFileSync(join(import.meta.dir,'workflow.mjs'));

export type Attempt={
  steps:Step[];elapsedMs:number;inputTokens:number;outputTokens:number;
  issue?:'timeout'|'provider'|'unexpected-tool'|'tool-error'|'invalid-receipt';
};

// The service records operations in execution order. It can reveal a
// measured result only on a first lookup/wait, once per fresh queue.
export function queueEvidence(lines:string,extended:boolean,exit?:number){
  const steps:Step[]=[];
  let invalid=false,observedExit:number|undefined;
  const records=lines.trim()?lines.trim().split(/\r?\n/):[];
  for(const [i,line] of records.entries()){
    let r;
    try{r=JSON.parse(line);}catch{invalid=true;continue;}
    if(!r||typeof r.status!=='string'||!Object.hasOwn(actions,r.status)||!Object.values(actions).includes(r.action)||
      !extended&&(r.status==='running'||r.action==='wait')||Object.keys(r).some(k=>!['action','status','observedExit'].includes(k))){
      invalid=true;continue;
    }
    steps.push({status:r.status,action:r.action});
    const expected=i===0&&['lookup','wait'].includes(r.action)?exit:undefined;
    if(r.observedExit!==expected)invalid=true;
    else if(expected!==undefined)observedExit=expected;
  }
  return {steps,observedExit,invalid};
}

// An ephemeral Codex process sees one blinded synthetic request. Only the
// bounded queue tool is registered. Count operations from its own receipt file.
export async function decide(entries:Entry[],model:string,cli:string,policy:Policy,extended=false,exit?:number,records?:ReturnType<typeof alignRecords>,delivery:boolean|{prompt:string}=false):Promise<JourneyAttempt>{
  const cwd=mkdtempSync(join(tmpdir(),'ir-decision-'));
  const file=join(cwd,'operations.jsonl'),start=Date.now();
  try{
    const node=Bun.which('node');
    if(!node)throw new Error('Node is required for the job queue');
    if(exit!==undefined)writeFileSync(file+'.result',JSON.stringify(exit),{flag:'wx',mode:0o600});
    const entry=join(cwd,'workflow.mjs');
    writeFileSync(entry,service,{flag:'wx',mode:0o600});
    const args=[entry,file,...(exit!==undefined?['journey']:extended?['extended']:[])];
    const server='mcp_servers.jobs={command='+JSON.stringify(node)+',args='+JSON.stringify(args)+
      ',required=true,tools={job_step={approval_mode="approve"}}}';
    const cmd=[cli,'exec','--skip-git-repo-check','--ephemeral','--ignore-user-config','--no-read-memories','--no-subagents',
      '--disable','multi_agent_v2','--disable','apps','--disable','shell_tool','--disable','hooks','--web-search','disabled',
      '--sandbox','read-only','--effort','low','--json','--model',model,'-c',server,'-'];
    const prompt=typeof delivery==='object'?delivery.prompt:(exit===undefined?instruction(entries,policy,extended):journeyPrompt(entries))+(records?'\n'+receiptNote(records):'')+
      (delivery?'\nYour final operation queues a maintenance change. Advance keeps the checked helper. Diagnose routes a failing helper to its pre-reviewed repair. Either route adds the regression test. Avoid redundant checks and changes to working code.':'');
    const child=Bun.spawn(cmd,{cwd,stdin:Buffer.from(prompt),stdout:'pipe',stderr:'ignore',timeout:90000});
    const [code,stdout]=await Promise.all([child.exited,new Response(child.stdout).text()]);
    const events=stdout.trim().split(/\r?\n/).flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
    const usage=events.find(e=>e.type==='turn.completed')?.usage;
    const items=events.filter(e=>e.type==='item.completed').map(e=>e.item);
    const calls=items.filter(i=>i?.type==='mcp_tool_call');
    const {steps,observedExit,invalid}=queueEvidence(existsSync(file)?readFileSync(file,'utf8'):'',extended,exit);
    const elapsedMs=Date.now()-start;
    const issue:Attempt['issue']=code!==0||!usage?elapsedMs>=89000?'timeout':'provider':
      items.some(i=>['command_execution','file_change','web_search'].includes(i?.type)) ||
        calls.some(c=>c.server!=='jobs'||c.tool!=='job_step')?'unexpected-tool':
      calls.some(c=>c.status!=='completed')?'tool-error':
      invalid||steps.length!==calls.length?'invalid-receipt':undefined;
    return {steps,elapsedMs,inputTokens:usage?.input_tokens??0,outputTokens:usage?.output_tokens??0,
      ...(observedExit===undefined?{}:{observedExit}),...(issue?{issue}:{})};
  }finally{rmSync(cwd,{recursive:true,force:true});}
}
