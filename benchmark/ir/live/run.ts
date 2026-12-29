import {parseArgs} from 'node:util';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {current,provenance} from '../product.ts';
import {targets,type Target} from '../fixtures.ts';
import {scenarios,type Entry} from './scenarios.ts';
import {decide} from './agent.ts';
import {arms,summarize,type Pair} from './score.ts';

type Probe={environment:ReturnType<typeof provenance>;target:Target;trials:{id:string;entries:Entry[];
  project?:Record<'source'|'received',ReturnType<typeof import('./delivery-fixture.ts').measureDelivery>>;
  drift?:ReturnType<typeof import('./drift-projects.ts').driftRestore>['drift'];
  records?:ReturnType<typeof import('./bridge-records.ts').alignRecords>;inspection?:ReturnType<typeof import('./holdout.ts').inspectCheckpoint>}[]};
export async function probe(checkout:string,target:Target,ids:string[],display?:string,bridge=false):Promise<Probe>{
  const child=Bun.spawn([process.execPath,'--no-env-file',join(import.meta.dir,'probe.ts'),checkout,target,...(display?['--display='+display]:[]),...(bridge?['--bridge']:[]),...ids],
    {stdin:'ignore',stdout:'pipe',stderr:'inherit',timeout:450000});
  const [code,text]=await Promise.all([child.exited,new Response(child.stdout).text()]);
  if(code!==0)throw new Error('Could not collect '+target+' requests');
  const result:Probe=JSON.parse(text);
  if(result.target!==target || result.trials.map(t=>t.id).join()!==ids.join())throw new Error('Incomplete probe');
  return result;
}

export function fingerprint(){
  const hash=createHash('sha256');
  for(const name of ['scenarios.ts','holdout.ts','challenges.ts','bridge-records.ts','delivery-fixture.ts','probe.ts','wire.ts','agent.ts','workflow.mjs','run.ts','score.ts','../fixtures.ts','../product.ts','../../native-coding/messages-provider.ts','../../native-coding/cases.ts'])
    hash.update(name).update('\0').update(readFileSync(join(import.meta.dir,name),'utf8').replaceAll('\r\n','\n')).update('\0');
  return hash.digest('hex');
}
export const version=(file:string)=>execFileSync(/\.m?js$/.test(file)?'node':file,/\.m?js$/.test(file)?[file,'--version']:['--version'],
  {encoding:'utf8',timeout:15000}).trim().slice(0,100);

async function main(){
  const {values:v}=parseArgs({options:{mode:{type:'string',default:'wire'},base:{type:'string'},candidate:{type:'string'},
    target:{type:'string'},case:{type:'string',multiple:true},output:{type:'string'},model:{type:'string'},
    policy:{type:'string',default:'lookup'},repeats:{type:'string',default:'1'},concurrency:{type:'string',default:'1'},help:{type:'boolean'}}});
  if(v.help){
    console.log('bun run benchmark:ir:live --base DIR --output NEW.json [--mode wire|live --model ID] [--policy lookup|outage] [--target pi|claude] [--case ID] [--repeats 1..5] [--concurrency 1..3]');
    console.log(scenarios.map(s=>s.id).join(' '));return;
  }
  const selected=scenarios.filter(s=>!v.case || v.case.includes(s.id)),hosts=targets.filter(t=>!v.target||v.target===t);
  const repeats=Number(v.repeats),concurrency=Number(v.concurrency),live=v.mode==='live';
  if(!v.output||!v.base||!hosts.length||!selected.length||v.case&&v.case.length!==selected.length ||
    !['wire','live'].includes(v.mode!)||live&&!v.model || !Number.isInteger(repeats)||repeats<1||repeats>5 ||
    !Number.isInteger(concurrency)||concurrency<1||concurrency>3)throw new Error('Invalid selection or missing argument. Use --help.');
  if(v.policy!=='lookup' && v.policy!=='outage')throw new Error('Unknown job policy');
  const policy=v.policy;
  const output=resolve(v.output),base=resolve(v.base),candidate=resolve(v.candidate??current);
  const cli=process.env.CAPSULE_CODEX_BINARY??'codex';
  const clients=Object.fromEntries(hosts.map(t=>[t,version(t==='pi'?process.env.CAPSULE_IR_PI_CLI??'pi':process.env.CAPSULE_CLAUDE_BINARY??'claude')]));
  const environments={base:provenance(base),candidate:provenance(candidate)};
  if(environments.base.pins!==environments.candidate.pins)throw new Error('Runtime pins differ');
  const pairs:Pair[]=[];
  const meta={format:'capsule-ir-continuation/v1',mode:v.mode,policy,started:new Date().toISOString(),clients,environments,
    evaluator:fingerprint(),...(live?{agent:version(cli),model:v.model,effort:'low',concurrency}:{}),repeats};
  writeFileSync(output,JSON.stringify({...meta,state:'probing'}),{flag:'wx',mode:0o600});
  const persist=(state:string)=>{
    const summary={all:summarize(pairs,policy),changed:summarize(pairs.filter(p=>!p.identical),policy),identical:summarize(pairs.filter(p=>p.identical),policy),
      ...Object.fromEntries(hosts.map(t=>[t,summarize(pairs.filter(p=>p.target===t),policy)]))};
    writeFileSync(output+'.tmp',JSON.stringify({...meta,state,summary,pairs},null,2)+'\n',{flag:'wx',mode:0o600});
    renameSync(output+'.tmp',output);
    return summary;
  };
  const ids=selected.map(s=>s.id);
  for(const target of hosts){
    const [a,b]=await Promise.all([probe(base,target,ids),probe(candidate,target,ids)]);
    for(const [arm,r] of [['base',a],['candidate',b]] as const)
      if(JSON.stringify(r.environment)!==JSON.stringify(environments[arm]))throw new Error('Product changed during probe');
    for(let round=1;round<=repeats;round++)for(const [i,s] of selected.entries()){
      const evidence={base:a.trials[i].entries,candidate:b.trials[i].entries};
      pairs.push({target,id:s.id,round,expected:s.expected,evidence,identical:JSON.stringify(evidence.base)===JSON.stringify(evidence.candidate),
        order:(i+round+targets.indexOf(target))%2?[...arms]:['candidate','base'],attempts:{}});
    }
    console.log(target+' captured '+a.trials.length+' matched request pairs');
  }
  persist('wire');
  if(live){
    console.log('Planned live decisions: '+pairs.length*2);
    let index=0;
    async function worker(){
      while(index<pairs.length){
        const p=pairs[index++];
        for(const arm of p.order){
          const result=await decide(p.evidence[arm],v.model!,cli,policy);
          p.attempts[arm]=result;
          persist('running');
          console.log([p.target,p.id,p.round,arm,result.issue??result.steps[0]?.action??'no action'].join(' '));
        }
      }
    }
    await Promise.all(Array.from({length:concurrency},worker));
  }
  const summary=persist('complete');
  console.log(JSON.stringify(summary));
  if(live && arms.some(arm=>summary.all[arm].issues))process.exitCode=1;
}
if(import.meta.main)main().catch(e=>{console.error(e);process.exitCode=2;});
