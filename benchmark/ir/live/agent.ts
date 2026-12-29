import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {instruction,type Entry,type Policy,type Step} from './scenarios.ts';

export type Attempt={
  steps:Step[];elapsedMs:number;inputTokens:number;outputTokens:number;
  issue?:'timeout'|'provider'|'unexpected-tool'|'tool-error'|'invalid-receipt';
};

// An ephemeral Codex process sees one blinded synthetic request. Only the
// bounded queue tool is registered. Count operations from its own receipt file.
export async function decide(entries:Entry[],model:string,cli:string,policy:Policy,extended=false):Promise<Attempt>{
  const cwd=mkdtempSync(join(tmpdir(),'ir-decision-'));
  const file=join(cwd,'operations.jsonl'),start=Date.now();
  try{
    const node=Bun.which('node');
    if(!node)throw new Error('Node is required for the job queue');
    const args=[join(import.meta.dir,'workflow.mjs'),file,...(extended?['extended']:[])];
    const server='mcp_servers.jobs={command='+JSON.stringify(node)+',args='+JSON.stringify(args)+
      ',required=true,tools={job_step={approval_mode="approve"}}}';
    const cmd=[cli,'exec','--skip-git-repo-check','--ephemeral','--ignore-user-config','--no-read-memories','--no-subagents',
      '--disable','multi_agent_v2','--disable','apps','--disable','shell_tool','--disable','hooks','--web-search','disabled',
      '--sandbox','read-only','--effort','low','--json','--model',model,'-c',server,'-'];
    const child=Bun.spawn(cmd,{cwd,stdin:Buffer.from(instruction(entries,policy,extended)),stdout:'pipe',stderr:'ignore',timeout:90000});
    const [code,stdout]=await Promise.all([child.exited,new Response(child.stdout).text()]);
    const events=stdout.trim().split(/\r?\n/).flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
    const usage=events.find(e=>e.type==='turn.completed')?.usage;
    const items=events.filter(e=>e.type==='item.completed').map(e=>e.item);
    const calls=items.filter(i=>i?.type==='mcp_tool_call');
    const receipts=existsSync(file)?readFileSync(file,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line)):[];
    const steps:Step[]=receipts.filter(r=>!r.invalid);
    const elapsedMs=Date.now()-start;
    const issue:Attempt['issue']=code!==0||!usage?elapsedMs>=89000?'timeout':'provider':
      items.some(i=>['command_execution','file_change','web_search'].includes(i?.type)) ||
        calls.some(c=>c.server!=='jobs'||c.tool!=='job_step')?'unexpected-tool':
      calls.some(c=>c.status!=='completed')?'tool-error':
      steps.length!==receipts.length || steps.length!==calls.length?'invalid-receipt':undefined;
    return {steps,elapsedMs,inputTokens:usage?.input_tokens??0,outputTokens:usage?.output_tokens??0,...(issue?{issue}:{})};
  }finally{rmSync(cwd,{recursive:true,force:true});}
}
