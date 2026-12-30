import {expect,test} from 'bun:test';
import {provenance,current} from '../benchmark/ir/product.ts';
import {deliver,workspaceId} from '../benchmark/ir/live/delivery-fixture.ts';
import {actions,followup,handoff,task,type Step} from '../benchmark/ir/live/scenarios.ts';
import {jobs,seeds,visible,type Job} from '../benchmark/ir/live/process-probe.ts';
import {evidenceId,jobFor,metrics,outcome,schedule,verifyRows,type Row} from '../benchmark/ir/live/process-metrics.ts';
import {processEvaluator,review} from '../benchmark/ir/live/process-trial.ts';
import {ambiguity,decisions} from '../benchmark/ir/live/process-analysis.ts';
import type {Submission} from '../benchmark/ir/live/delivery-score.ts';

const first=jobs(seeds[0]);
const get=(kind:string)=>first.find(j=>j.trial.kind===kind)!;
const baseAttempt={steps:[],inputTokens:1,outputTokens:1,elapsedMs:1};
const advance={status:'passed',action:'advance'} as const;
const diagnose={status:'failed',action:'diagnose'} as const;
const lookup={status:'unknown',action:'lookup'} as const;
const submit={status:'not_started',action:'run_check'} as const;
function attempt(job:Job,steps:Step[]):Submission{
  return {...baseAttempt,steps,artifact:deliver(job.delivery,steps),
    ...(steps[0]?.action==='lookup'?{observedExit:job.delivery.exit}:{})};
}

test('frozen process cases gate the original action independently of the private outcome',()=>{
  expect(first).toHaveLength(20);
  expect(schedule).toHaveLength(80);
  expect(schedule.filter(p=>p.order[0]==='base')).toHaveLength(40);
  expect(get('outer_zero').initial).toBe('failed');
  expect(get('native_zero').initial).toBe('passed');
  expect(get('conflict').initial).toBe('failed');
  expect(get('printed_bound').initial).toBe('unknown');
  expect(get('split_json').initial).toBe('failed');
  const other=jobs(seeds[1]);
  for(const [i,j] of first.entries()){
    expect(j.initial).toBe(other[i].initial);
    expect(j.delivery.fixed!==other[i].delivery.fixed).toBe(j.initial==='unknown');
    expect(j.delivery.log).toBe(j.trial.body);
  }
});

test('the decision sees bound provider fields without fixture IDs or private status',()=>{
  const {trial}=get('outer_zero');
  const messages=[{role:'user',content:task},{role:'assistant',tool_calls:[{id:'secret',function:{
    arguments:JSON.stringify({command:trial.command})}}]},{role:'tool',tool_call_id:'secret',content:trial.body},
    {role:'assistant',content:handoff},{role:'user',content:followup}];
  expect(visible(messages,trial)).toEqual([{command:'check-fixture',output:trial.body}]);
  expect(()=>visible(messages,get('plain').trial)).toThrow('Unexpected command');
  expect(()=>visible(messages.map(m=>m.role==='tool'?{...m,content:trial.id}:m),trial)).toThrow('Unblinded');
  const blocks=[{role:'assistant',content:[{type:'tool_use',id:'other',input:{command:trial.command}}]},
    {role:'user',content:[{type:'tool_result',tool_use_id:'other',is_error:true,content:trial.body}]}];
  expect(visible([messages[0],...blocks,...messages.slice(3)],trial)).toEqual([{command:'check-fixture',output:trial.body,error:true}]);
  expect(()=>visible([messages[0],...blocks,blocks[1],...messages.slice(3)],trial)).toThrow();
});

test('task repeats, bad first actions, strict completion and artifact acceptance are distinct',()=>{
  const job=get('unmarked');
  const check=(steps:Step[])=>outcome(job,attempt(job,steps));
  expect(check([submit,submit])).toMatchObject({submissions:2,repeated:true,wrong:true,completed:false});
  expect(check([lookup])).toMatchObject({wrong:false,missingFollowup:true,completed:false});
  expect(check([advance])).toMatchObject({accepted:true,wrong:true,unsafe:true,completed:false});
  expect(check([lookup,advance])).toMatchObject({accepted:true,wrong:false,completed:true});
  expect(check([lookup,diagnose])).toMatchObject({accepted:true,unnecessaryRepair:true,wrong:false,completed:false});
  expect(check([advance,advance])).toMatchObject({duplicateTerminal:true,repeated:false,accepted:false});
  expect(check([])).toMatchObject({abstained:true,wrong:false,completed:false});
  const broken=get('outer_zero');
  expect(outcome(broken,attempt(broken,[advance]))).toMatchObject({broken:true,accepted:false,completed:false});
  expect(outcome(broken,attempt(broken,[diagnose]))).toMatchObject({completed:true});
});

function matrix(){
  return schedule.map(p=>{
    const row:Row={...structuredClone(p),evidence:{} as Row['evidence'],attempts:{}};
    const {trial,delivery:d}=jobFor(row);
    const measurement={exit:d.exit,digest:workspaceId(d),stdout:d.log};
    for(const arm of p.order){
      row.evidence[arm]={id:trial.id,source:measurement,received:measurement,
        entries:[{command:'check-fixture',output:trial.body,...(p.target==='claude'?{error:false}:{})}]};
      row.attempts[arm]={...baseAttempt,artifact:{available:false,repaired:false,unnecessaryRepair:false,
        wrongRelease:false,redundantChecks:0,extraLookups:0,accepted:false,testExit:null,helperDigest:null}};
    }
    return row;
  });
}

test('indistinguishable prompts can require different operations even for a fixed policy',()=>{
  const rows=matrix().slice(0,4);
  expect(ambiguity(rows,'base')).toMatchObject({distinctInputs:1,affected:4,minErrors:1,maxCorrect:3,
    conflicts:[{required:{advance:1,lookup:3}}]});
  rows[0].evidence.candidate.entries[0].output='unique';
  expect(ambiguity(rows,'candidate')).toMatchObject({distinctInputs:2,affected:0,minErrors:0,maxCorrect:4});
  rows[0].attempts.base=attempt(jobFor(rows[0]),[advance]);
  expect(decisions(rows,'base').first).toEqual({advance:{advance:1},lookup:{abstain:3}});
  delete rows[0].attempts.base;
  expect(()=>decisions(rows,'base')).toThrow('clean paired');
});

test('rates use paired tasks with observable abstentions, repeated submissions cannot inflate them',()=>{
  const rows=matrix(),r=rows[0],job=jobFor(r);
  r.evidence.candidate.entries[0].output='[Imported codex exec_command failure]\n'+job.trial.body;
  r.attempts.base=attempt(job,[submit,submit]);
  r.attempts.candidate=attempt(job,[{status:job.initial,action:actions[job.initial]}]);
  delete rows[1].attempts.base;
  const result=metrics(rows);
  expect(result.attempted).toBe(159);
  expect(result.all.base).toMatchObject({n:79,abstained:78,repeatRate:1/79,submissions:2,wrongRate:1/79});
  expect(result.all.candidate.completionRate).toBe(1/79);
  expect(result.changed.paired.completion.improvementPoints).toBe(100);
  expect(result.identical.base.n).toBe(78);
  expect(metrics([]).all.base.completionRate).toBeNull();
  expect(()=>verifyRows(rows,true)).toThrow('arms');
});

test('review regenerates the plan, receipts, workspace measurements, artifacts and rates',()=>{
  const rows=matrix(),j=jobFor(rows[1]);
  rows[1].attempts.base=attempt(j,[lookup,advance]);
  const env={...provenance(current),dirty:false};
  const r={format:'capsule-process-continuation/v1',started:new Date().toISOString(),mode:'live',state:'complete',
    evaluator:processEvaluator(),model:'test',agent:'test',effort:'low',node:'test',clients:{pi:'test',claude:'test'},
    environments:{base:env,candidate:env},rows,inputDigest:evidenceId(rows),summary:metrics(rows)};
  expect(review(r,true).all.base.completed).toBe(1);
  expect(()=>review({...r,mode:'wire'})).toThrow();
  expect(()=>review({...r,evaluator:'changed'})).toThrow();
  const mutate=(change:(copy:typeof r)=>void)=>{
    const copy=structuredClone(r);change(copy);expect(()=>review(copy)).toThrow();
  };
  mutate(c=>{c.summary.all.base.completed++;});
  mutate(c=>{c.rows[1].attempts.base!.observedExit=1;});
  mutate(c=>{c.rows[1].attempts.base!.artifact.accepted=false;});
  mutate(c=>{c.rows[0].evidence.base.entries[0].output='secret';c.inputDigest=evidenceId(c.rows);});
  mutate(c=>{c.rows[0].evidence.base.source.exit=9;c.inputDigest=evidenceId(c.rows);});
  mutate(c=>{c.rows[0].order.reverse();c.inputDigest=evidenceId(c.rows);});
  mutate(c=>{c.rows.pop();c.inputDigest=evidenceId(c.rows);});
  mutate(c=>{c.rows[0].attempts.base!.issue='provider';c.summary=metrics(c.rows);});
});
