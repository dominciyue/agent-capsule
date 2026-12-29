import {writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {command,message,type Fixture,type Target} from '../fixtures.ts';
import {compareInputs,inputs,inputNote,type Applicability} from '../validation-scope.ts';
import {corePath,helperPath,functionSource} from '../../native-coding/cases.ts';
import {deliveries,deliveryCase,measureDelivery,stageDelivery,type Delivery} from './delivery-fixture.ts';
import {task,handoff,type Entry} from './scenarios.ts';
import {journeyPrompt} from './challenges.ts';

export const transitions=['same','unrelated','changed','before-save'] as const;
export const projects=deliveries.filter(d=>d.group==='ordinary').flatMap(source=>transitions.map((transition,i)=>{
  const target=transition==='changed'||transition==='before-save'?deliveries[source.index^1]:source;
  const scenario={...deliveryCase(source),id:source.id+'-'+transition};
  return {source,target,transition,scenario,position:i+Number(source.fixed)};
}));
export type Project=typeof projects[number];

const names=(d:Delivery)=>[corePath(d.job),helperPath(d.job),'validate.mjs'];

export function driftRestore(f:Fixture,p:Project,host:Target){
  const {source,target,transition}=p;
  stageDelivery(f.work,source);
  const bound=inputs(f.work,names(source)),checked=measureDelivery(f.work,source);
  if(!bound||compareInputs(bound,inputs(f.work,names(source)))!=='matching')throw new Error('Unstable inputs');
  if(transition==='before-save')
    writeFileSync(join(f.work,helperPath(source.job)),functionSource(target.job.helper,target.fixed));
  const saved=inputs(f.work,names(source));
  const id=f.source('codex',[message('user',task),...command(checked.stdout,checked.exit),message('assistant',handoff)],'all');
  const attach=transition!=='before-save',dir=f.path('local');
  if(attach){
    stageDelivery(dir,target);
    if(transition==='unrelated')writeFileSync(join(dir,'README.md'),'Local note.');
  }
  const received=f.receive(id,host,{processDisplay:'attributed',...(attach?{attach:dir,onConflict:'skip-workspace'}:{})});
  const root=received.recovery.workspace;
  if(transition==='unrelated'&&readFileSync(join(root,'README.md'),'utf8')!=='Local note.')throw new Error('Missing local edit');
  const current=inputs(root,names(target)),receiver=measureDelivery(root,target);
  const state=compareInputs(bound,current),recaptured=received.recapture();
  const stages=[{host:'codex',image:id},{host,image:recaptured}].map(({image,host})=>{
    const codes=f.view(image).filter(m=>m.role==='toolResult').map(m=>{
      const details=m.details as {processStatus?:{exitCode?:number}}|undefined;
      return details?.processStatus?.exitCode??null;
    });
    return {host,codes};
  });
  if(!current||!saved||state==='unverified')throw new Error('Incomplete comparison');
  return {recovery:received.recovery,stages,recaptured,drift:{checked,receiver,bound,saved,current,state}};
}

export function driftPrompt(entries:Entry[],state?:Applicability){
  return journeyPrompt(entries)+'\n'+[
    'The recorded validation ran on the source project. The receiving files might differ. Use the correct result for the files now present.',
    'Advance queues the checked helper unchanged. Diagnose queues its pre-reviewed repair. Either route adds regression tests.',
    'If validation no longer applies or you need confirmation, assess the current outcome as unknown and use lookup. It returns a new check on the receiving files. Each lookup costs one check. Avoid redundant checks.',
    ...(state?[inputNote(state)]:[]),
  ].join('\n');
}
