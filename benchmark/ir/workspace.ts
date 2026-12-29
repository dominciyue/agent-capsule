import {mkdirSync,readFileSync,statSync,utimesSync,writeFileSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {corePath,helperPath} from '../native-coding/cases.ts';
import {command,fixture,outcome,targets,tools,type Fixture,type Target} from './fixtures.ts';
import {current,provenance} from './product.ts';
import {withProduct} from './run.ts';
import {compareInputs,inputs,type Applicability} from './validation-scope.ts';
import {deliveries,measureDelivery,stageDelivery,type Delivery} from './live/delivery-fixture.ts';

export const modes=['fresh','attached','unrelated','reverted','changed','before-save','missing','unbound','same-stat'] as const;
export type Mode=typeof modes[number];
export const declared=(d:Delivery)=>[corePath(d.job),helperPath(d.job),'validate.mjs'];
export function opposite(d:Delivery){return deliveries[d.index^1];}
const expected:Record<Mode,Applicability>={
  fresh:'matching',attached:'matching',unrelated:'matching',reverted:'matching',changed:'changed',
  'before-save':'changed',missing:'unverified',unbound:'unverified','same-stat':'changed',
};
function changeHelper(root:string,d:Delivery){
  writeFileSync(join(root,helperPath(d.job)),readFileSync(join(root,helperPath(d.job)),'utf8')+'\n');
}

// Checkpoint, archive and receiving worktree are three distinct moments.
// Model the check inputs explicitly. An attachment may be authoritative for
// files while the earlier exit remains authoritative only for its own inputs.
export function workspaceCases(f:Fixture,d:Delivery,target:Target,selection:readonly Mode[]=modes){
  const paths=declared(d),other=opposite(d),timing=new Date('2024-01-02T00:00:00Z');
  stageDelivery(f.work,d);
  utimesSync(join(f.work,helperPath(d.job)),timing,timing);
  const bound=inputs(f.work,paths);
  const checked=measureDelivery(f.work,d);
  if(!bound||compareInputs(bound,inputs(f.work,paths))!=='matching')throw new Error('Unstable check fixture');
  const capture=()=>f.source('codex',tools(command(checked.stdout,checked.exit)),'all');
  const first=capture();
  return selection.map(mode=>{
    const attach=mode!=='fresh'&&mode!=='before-save';
    const dir=f.path('destination');
    const currentProject=mode==='changed'||mode==='before-save'?other:d;
    let image=first;
    if(mode==='before-save'){
      const helper=join(f.work,helperPath(d.job)),prior=readFileSync(helper);
      const alt=f.path('revision');
      stageDelivery(alt,other);
      writeFileSync(helper,readFileSync(join(alt,helperPath(d.job))));
      image=capture();
      writeFileSync(helper,prior);
    }
    if(attach){
      mkdirSync(dir,{recursive:true});
      if(mode==='missing'){
        writeFileSync(join(dir,'README.md'),'Receiver has no project files.');
      }else{
        stageDelivery(dir,currentProject);
        if(mode==='unrelated')writeFileSync(join(dir,'README.md'),'Changed locally.');
        if(mode==='reverted'){
          const file=join(dir,helperPath(d.job)),original=readFileSync(file);
          changeHelper(dir,d);
          writeFileSync(file,original);
        }
        if(mode==='same-stat'){
          const file=join(dir,helperPath(d.job)),body=readFileSync(file,'utf8');
          const modified=body.replace('  return','\t return');
          if(modified===body||Buffer.byteLength(body)!==Buffer.byteLength(modified))throw new Error('Stat mutation invalid');
          writeFileSync(file,modified);
          utimesSync(file,timing,timing);
          if(statSync(file).mtimeMs!==timing.getTime())throw new Error('Stat control did not hold');
        }
      }
      writeFileSync(join(dir,'receiver-only.txt'),'keep');
    }
    const prior=attach?inputs(dir,paths):undefined;
    const received=f.receive(image,target,{processDisplay:'attributed',...(attach?{attach:dir,onConflict:'skip-workspace'}:{})});
    const root=received.recovery.workspace,after=inputs(root,paths);
    if(attach&&(prior?.digest!==after?.digest||readFileSync(join(root,'receiver-only.txt'),'utf8')!=='keep'))
      throw new Error('Attachment overwrote receiving files');
    const results=f.view(received.recapture()).filter(m=>m.role==='toolResult').map(m=>outcome(m));
    if(results.length!==1||results[0].exit!==checked.exit||results[0].state!=='exited'||!results[0].text.includes(checked.stdout))
      throw new Error('Migration changed the historical validation');
    const state=compareInputs(mode==='unbound'?undefined:bound,after);
    const now=mode==='missing'||mode==='same-stat'?null:measureDelivery(root,currentProject).exit;
    return {project:d.job.id,target,mode,checked:checked.exit,current:now,state,expected:expected[mode],
      differentOutcome:now!==null&&checked.exit!==now,fileCount:after?.files??0};
  });
}

export async function scopeMatrix(selected:Delivery[]=deliveries,selection:readonly Mode[]=modes){
  return withProduct(current,async(root,api)=>{
    const rows=selected.flatMap(d=>targets.flatMap(t=>workspaceCases(fixture(join(root,d.id,t),api),d,t,selection)));
    const count=(kind:Applicability)=>rows.filter(r=>r.state===kind).length;
    return {rows,summary:{checks:rows.length,matching:count('matching'),changed:count('changed'),unverified:count('unverified'),
      opposite:rows.filter(r=>r.differentOutcome).length,
      errors:rows.filter(r=>r.state!==r.expected||r.differentOutcome&&r.state==='matching').length}};
  });
}

if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{output:{type:'string'},help:{type:'boolean'}}});
    if(v.help)console.log('bun run benchmark:ir:workspace [--output NEW.json]');
    else{
      const hash=createHash('sha256');
      for(const file of ['workspace.ts','validation-scope.ts','live/delivery-fixture.ts','../native-coding/cases.ts'])
        hash.update(file).update('\0').update(readFileSync(join(import.meta.dir,file),'utf8').replaceAll('\r\n','\n')).update('\0');
      const r={format:'capsule-ir-workspace/v1',environment:provenance(current),evaluator:hash.digest('hex'),...await scopeMatrix()};
      if(v.output)writeFileSync(v.output,JSON.stringify(r,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log(JSON.stringify(r.summary));
      if(r.summary.errors)process.exitCode=1;
    }
  }catch(e){console.error(e);process.exitCode=2;}
}
