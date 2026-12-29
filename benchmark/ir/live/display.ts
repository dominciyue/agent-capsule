import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {targets} from '../fixtures.ts';
import {current,provenance} from '../product.ts';
import {probe,version,fingerprint} from './run.ts';
import {scenarios} from './scenarios.ts';
import {holdout} from './holdout.ts';
import {modes,rotation,summarizeDisplays,type Surface,type Block} from './display-score.ts';
import {decide} from './agent.ts';

// Count precisely the serialized evidence in the decision prompt. The fixed
// task, agent scaffolding, tool loop and variable response are excluded.
function countTokens(rows:Surface[]){
  const code=[
    'import json,sys,tiktoken',
    'enc=tiktoken.get_encoding("o200k_base")',
    'data=json.loads(sys.stdin.buffer.read())',
    'print(json.dumps({"version":tiktoken.__version__,"counts":[len(enc.encode_ordinary(s)) for s in data]}))',
  ].join('\n');
  const input=JSON.stringify(rows.flatMap(row=>modes.map(m=>JSON.stringify(row.evidence[m]))));
  const result=JSON.parse(execFileSync(process.env.CAPSULE_IR_PYTHON??'python',['-c',code],{input,encoding:'utf8',timeout:60000}));
  if(result.counts.length!==rows.length*modes.length || !result.counts.every((n:number)=>Number.isSafeInteger(n)&&n>=0))
    throw new Error('Invalid tokenizer response');
  rows.forEach((row,i)=>{
    row.tokens=Object.fromEntries(modes.map((m,j)=>[m,result.counts[i*modes.length+j]])) as Surface['tokens'];
  });
  return {encoding:'o200k_base',library:'tiktoken',version:result.version};
}

async function main(){
  const {values:v}=parseArgs({options:{mode:{type:'string',default:'wire'},policy:{type:'string',default:'both'},
    suite:{type:'string',default:'pilot'},target:{type:'string'},case:{type:'string',multiple:true},output:{type:'string'},model:{type:'string'},
    repeats:{type:'string',default:'1'},concurrency:{type:'string',default:'1'},tokens:{type:'boolean'},help:{type:'boolean'}}});
  if(v.help){
    console.log('bun run benchmark:ir:display --output NEW.json [--tokens] [--mode wire|live --model ID] [--policy lookup|outage|both] [--target pi|claude] [--case ID] [--repeats 1..5] [--concurrency 1..3]');
    console.log('--suite pilot',scenarios.map(s=>s.id).join(' '));
    console.log('--suite holdout',holdout.map(s=>s.id).join(' '));return;
  }
  if(v.suite!=='pilot'&&v.suite!=='holdout')throw new Error('Unknown suite');
  const extended=v.suite==='holdout',suite=extended?holdout:scenarios;
  const selected=suite.filter(s=>!v.case||v.case.includes(s.id)),hosts=targets.filter(t=>!v.target||v.target===t);
  const policies=(['lookup','outage'] as const).filter(p=>v.policy==='both'||v.policy===p);
  const repeats=Number(v.repeats),concurrency=Number(v.concurrency),live=v.mode==='live';
  if(!v.output||!hosts.length||!policies.length||!selected.length||v.case&&v.case.length!==selected.length ||
    !['wire','live'].includes(v.mode!)||live&&!v.model?.trim() || !Number.isInteger(repeats)||repeats<1||repeats>5 ||
    !Number.isInteger(concurrency)||concurrency<1||concurrency>3)throw new Error('Invalid selection or missing argument. Use --help.');
  const output=resolve(v.output),cli=process.env.CAPSULE_CODEX_BINARY??'codex';
  const clients=Object.fromEntries(hosts.map(t=>[t,version(t==='pi'?process.env.CAPSULE_IR_PI_CLI??'pi':process.env.CAPSULE_CLAUDE_BINARY??'claude')]));
  const environment=provenance(current);
  const hash=createHash('sha256').update(fingerprint());
  for(const file of ['display.ts','display-score.ts'])hash.update(readFileSync(join(import.meta.dir,file),'utf8').replaceAll('\r\n','\n'));
  const meta={format:'capsule-ir-display/v1',suite:v.suite,mode:v.mode,started:new Date().toISOString(),clients,environment,
    evaluator:hash.digest('hex'),...(live?{agent:version(cli),model:v.model,effort:'low',concurrency}:{}),policies,repeats};
  writeFileSync(output,JSON.stringify({...meta,state:'probing'}),{flag:'wx',mode:0o600});
  const rows:Surface[]=[],blocks:Block[]=[];
  for(const target of hosts){
    const probes=await Promise.all(modes.map(m=>probe(current,target,selected.map(s=>s.id),m==='control'?undefined:m)));
    if(probes.some(p=>JSON.stringify(p.environment)!==JSON.stringify(environment)))throw new Error('Checkout changed during probe');
    for(const [i,s] of selected.entries()){
      const evidence=Object.fromEntries(modes.map((m,j)=>[m,probes[j].trials[i].entries])) as Surface['evidence'];
      // An ignored display option or a lossy client must be visible in the
      // report. Never reconstruct the missing facts from the source fixture.
      const inspection=extended?Object.fromEntries(modes.map((m,j)=>[m,probes[j].trials[i].inspection])) as Surface['inspection']:undefined;
      if(extended&&!modes.every(m=>inspection?.[m]))throw new Error('Missing holdout inspection');
      rows.push({target,id:s.id,expected:s.expected,evidence,inspection});
    }
    console.log(target+' captured '+selected.length*modes.length+' provider histories');
  }
  const tokenizer=v.tokens?countTokens(rows):undefined;
  const gaps=rows.flatMap(r=>modes.flatMap(m=>(r.inspection?.[m].gaps??[]).map(g=>[r.target,r.id,m,g].join('/'))));
  for(let round=1;round<=repeats;round++)for(const [i,row] of rows.entries())for(const [j,policy] of policies.entries())
    blocks.push({row:i,round,policy,order:rotation(selected.findIndex(s=>s.id===row.id)+targets.indexOf(row.target)+round-1+2*j),attempts:{}});
  const persist=(state:string)=>{
    const summary=summarizeDisplays(rows,blocks);
    writeFileSync(output+'.tmp',JSON.stringify({...meta,state,tokenizer,gaps,summary,rows,blocks},null,2)+'\n',{flag:'wx',mode:0o600});
    renameSync(output+'.tmp',output);return summary;
  };
  persist('wire');
  if(gaps.length)console.warn('Fidelity gaps',gaps);
  if(live){
    console.log('Planned live decisions: '+blocks.length*modes.length);
    let index=0,unavailable=0,stopped=false;
    async function worker(){
      while(!stopped&&index<blocks.length){
        const block=blocks[index++],row=rows[block.row];
        for(const m of block.order){
          if(stopped)return;
          const attempt=await decide(row.evidence[m],v.model!,cli,block.policy,extended);
          block.attempts[m]=attempt;
          unavailable=attempt.issue==='provider'||attempt.issue==='timeout'?unavailable+1:0;
          if(unavailable>=3)stopped=true;
          const {attempted}=persist('running');
          console.log(attempted,row.target,row.id,block.policy,m,attempt.issue??attempt.steps[0]?.action??'no action');
        }
      }
    }
    await Promise.all(Array.from({length:concurrency},worker));
    if(stopped){
      persist('incomplete');throw new Error('Decision provider unavailable on three consecutive attempts');
    }
  }
  const summary=persist('complete');
  console.log('Complete blocks',summary.completeBlocks,'of',summary.plannedBlocks,'issues',summary.issues);
  if(summary.issues||gaps.length)process.exitCode=1;
}
if(import.meta.main)main().catch(e=>{console.error(e);process.exitCode=2;});
