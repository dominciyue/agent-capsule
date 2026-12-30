import {join,resolve} from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
import {fixture,message,targets,type Target} from '../fixtures.ts';
import {holdout,parallelHistory,type Trial} from '../holdout-fixtures.ts';
import {provenance} from '../product.ts';
import {withProduct} from '../run.ts';
import {deliveries,measureDelivery,stageDelivery,type Delivery} from './delivery-fixture.ts';
import {resumeMessages,type WireMessages} from './probe.ts';
import {handoff,task} from './scenarios.ts';
import {readWire} from './wire.ts';

// Use the first round of each frozen study seed. Keep the process history
// independent of the private, binary acceptance check on the attached project.
export const seeds=[187125961,3860963077];
export function jobs(seed:number){
  if(!seeds.includes(seed))throw new Error('Expected a frozen process seed');
  let unknown=0;
  return holdout(seed,1).map((trial,index)=>{
    const initial=trial.toolError?'failed':trial.expected==='unknown'?'unknown':trial.expected===0?'passed':'failed';
    const fixed=initial==='unknown'?(unknown++ + seeds.indexOf(seed))%2===0:initial==='passed';
    const project=deliveries[2*(index%(deliveries.length/2))+Number(fixed)];
    const delivery:Delivery={...project,log:trial.body,group:initial==='unknown'?'missing':'ordinary'};
    return {trial,initial,delivery,index} as const;
  });
}
export type Job=ReturnType<typeof jobs>[number];

// Bind the original command before hiding its case-bearing argument. Never
// forward system messages, native metadata or the coordinator's case labels.
export function visible(messages:WireMessages,trial:Trial){
  const alias=(command?:string)=>{
    if(command!==trial.command)throw new Error('Unexpected command for '+trial.kind);
    return 'check-fixture';
  };
  const copy=structuredClone(messages);
  for(const m of copy){
    for(const c of m.tool_calls??[]){
      const args=JSON.parse(c.function.arguments);
      c.function.arguments=JSON.stringify({command:alias(args.command)});
    }
    if(Array.isArray(m.content))for(const b of m.content)
      if(b.type==='tool_use')b.input={command:alias(b.input?.command)};
  }
  const entries=readWire(copy,true);
  if(entries.length!==1||entries[0].output.includes('trial_'))throw new Error('Unblinded or incomplete history for '+trial.kind);
  return entries;
}

export async function captureProcesses(directory:string,target:Target,seed:number){
  const environment=provenance(directory);
  const rows=await withProduct(directory,async(root,api)=>{
    const rows=[];
    for(const {trial,delivery} of jobs(seed)){
      const dir=join(root,trial.kind),f=fixture(dir,api);
      stageDelivery(f.work,delivery);
      const source=measureDelivery(f.work,delivery);
      const history=[message('user',task),...parallelHistory([trial]).slice(1,-1),message('assistant',handoff)];
      const {recovery}=f.receive(f.source('codex',history,'all'),target);
      const received=measureDelivery(recovery.workspace,delivery);
      const entries=visible(await resumeMessages(dir,target,recovery),trial);
      rows.push({id:trial.id,source,received,entries});
    }
    return rows;
  });
  if(!same(environment,provenance(directory)))throw new Error('Product changed during capture');
  return {environment,target,seed,rows};
}
export type Capture=Awaited<ReturnType<typeof captureProcesses>>;
if(import.meta.main){
  const [dir,host,seed]=process.argv.slice(2);
  const target=targets.find(t=>t===host);
  if(!target)throw new Error('Unknown receiver');
  console.log(JSON.stringify(await captureProcesses(resolve(dir),target,Number(seed))));
}
