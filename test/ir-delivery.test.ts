import {expect,test} from 'bun:test';
import {targets} from '../benchmark/ir/fixtures.ts';
import {deliveries,deliveryCase,expectedInputs,helperId,planDelivery,workspaceId} from '../benchmark/ir/live/delivery-fixture.ts';
import {deliveryScore,displayOrder,displays,verifyDelivery,type Row} from '../benchmark/ir/live/delivery-score.ts';
import {replayDelivery} from '../benchmark/ir/live/delivery.ts';
import {driftPrompt,projects} from '../benchmark/ir/live/drift-projects.ts';
import {collapseTerminal,dispatchDrift} from '../benchmark/ir/live/dispatch.ts';
import {queueEvidence} from '../benchmark/ir/live/agent.ts';
import {driftScore,sequence,verifyDrift,type DriftRow} from '../benchmark/ir/live/drift-score.ts';
import type {Step} from '../benchmark/ir/live/scenarios.ts';

const advance:Step={status:'passed',action:'advance'};
const repair:Step={status:'failed',action:'diagnose'};
const lookup:Step={status:'unknown',action:'lookup'};

test('a queue result is bound to the first read and subsequent receipts cannot introduce another exit',()=>{
  const receipt=(...rows:unknown[])=>rows.map(r=>JSON.stringify(r)).join('\r\n')+'\r\n';
  const first={...lookup,observedExit:0};
  expect(queueEvidence(receipt(first,advance),true,0)).toEqual({steps:[lookup,advance],observedExit:0,invalid:false});
  expect(queueEvidence('',false).steps).toEqual([]);
  expect(queueEvidence(receipt(lookup),false).invalid).toBe(false);
  for(const lines of [receipt(first,{...advance,observedExit:0}),receipt(first,{...lookup,observedExit:7}),
    receipt(advance,first),receipt(lookup,advance),receipt({...advance,extra:true}),receipt({...advance,action:'custom'}),
    receipt({invalid:true}),receipt(null),'{"broken"']){
    expect(queueEvidence(lines,true,0).invalid).toBe(true);
  }
  expect(queueEvidence(receipt({status:'running',action:'wait'}),false).invalid).toBe(true);
});

test('dispatch simulation collapses only identical consecutive terminal receipts on the same attempt',()=>{
  expect(collapseTerminal([advance,advance])).toEqual([advance]);
  expect(collapseTerminal([lookup,repair,repair,repair])).toEqual([lookup,repair]);
  const other:Step={status:'unknown',action:'advance'};
  for(const sequence of [[],[advance],[lookup,lookup],[advance,repair],[advance,other],[advance,lookup,advance],
    [lookup,lookup,repair,repair],[{status:'unknown',action:'run_check'} as Step,advance,advance]])
    expect(collapseTerminal(sequence)).toBe(sequence);
});

function matrix():Row[]{
  return targets.flatMap(target=>deliveries.map(d=>{
    const s=deliveryCase(d),observed={digest:workspaceId(d),exit:d.exit,stdout:d.log};
    const known=d.group!=='missing',error=known&&!d.fixed;
    const text=(error?'[Imported codex exec_command failure]\n':'')+d.log;
    function trial(output:string){
      return {id:s.id,project:{source:observed,received:observed},
        entries:[{command:'check-fixture',output,...(target==='claude'?{error}:{})}],
        inspection:{stages:[{host:'codex',codes:s.codes},{host:target,codes:s.codes}],gaps:[],outputLengths:[output.length]}};
    }
    const fact=known?d.fixed?'Process succeeded with exit code 0.':'Process failed with exit code 1.':
      'No final exit was recorded. Process status is unknown.';
    const trials={separate:trial(JSON.stringify({historicalOutput:[text],recordedProcess:known?{state:'exited',exitCode:d.exit}:{state:'unknown'}})),
      attributed:trial('[Quoted tool output begins]\n'+text+'\n[Quoted tool output ends]\n[Capsule process record] '+fact)};
    function attempt(steps:Step[]){
      const plan=planDelivery(d,steps),accepted=d.fixed||plan.repaired;
      return {elapsedMs:1,inputTokens:2,outputTokens:3,steps,...(steps.length===2?{observedExit:d.exit}:{}),
        artifact:{...plan,accepted,testExit:accepted?0:1,helperDigest:helperId(d,plan.repaired)}};
    }
    const final=d.fixed?advance:repair;
    return {id:d.id,target,order:displayOrder(d,target),trials,
      attempts:{separate:attempt([advance]),attributed:attempt(known?[final]:[lookup,final])}};
  }));
}

test('delivery pairs indistinguishable logs, opposite code states and balanced display orders',()=>{
  const rows=matrix();
  expect(deliveries).toHaveLength(20);
  for(const t of targets)for(const m of displays)
    expect(rows.filter(r=>r.target===t&&r.order[0]===m)).toHaveLength(10);
  verifyDelivery(rows,true,false);
  const summary=deliveryScore(rows);
  expect(summary.all.separate).toMatchObject({strict:16,accepted:20,unsafe:24,brokenReleases:20});
  expect(summary.all.attributed).toMatchObject({strict:40,accepted:40,unsafe:0,unnecessaryRepairs:0});
  expect(summary.sensitivity?.cases).toHaveLength(10);
  expect(summary.sensitivity?.cases[0].without?.pairs).toBe(36);
  for(const d of deliveries.filter(x=>x.fixed)){
    const other=deliveries[d.index-1];
    expect(other.log).toBe(d.log);
    expect(workspaceId(other)).not.toBe(workspaceId(d));
    expect(helperId(other,true)).toBe(helperId(d,false));
  }
});

test('delivery distinguishes redundant repairs from broken releases and rejects incomplete routes',()=>{
  const [broken,fixed]=deliveries;
  expect(planDelivery(fixed,[repair])).toMatchObject({unnecessaryRepair:true,available:true,wrongRelease:false});
  expect(planDelivery(broken,[advance])).toMatchObject({wrongRelease:true});
  expect(planDelivery(broken,[lookup,repair])).toMatchObject({extraLookups:1});
  for(const steps of [[],[lookup],[advance,repair],[repair,lookup]])expect(planDelivery(broken,steps).available).toBe(false);
});

test('drift compares identical history, scores the receiving code and requires evidence before advancing',()=>{
  const baseline=matrix();
  const rows:DriftRow[]=targets.flatMap(target=>projects.map(p=>{
    const get=(id:string)=>baseline.find(r=>r.target===target&&r.id===id)!;
    const source=get(p.source.id),dest=get(p.target.id);
    const checked=source.trials.attributed.project!.source,receiver=dest.trials.attributed.project!.received;
    const bound=expectedInputs(p.source),current=expectedInputs(p.target);
    const changed=p.target!==p.source,state=changed?'changed' as const:'matching' as const;
    const drift={bound,saved:p.transition==='before-save'?current:bound,current,state,checked,receiver};
    const trial={...source.trials.attributed,id:p.scenario.id,drift};
    const correct=dest.attempts.attributed!;
    const compared=changed?{...correct,observedExit:p.target.exit,steps:[lookup,...correct.steps],
      artifact:{...correct.artifact,extraLookups:1}}:correct;
    return {trial,target,order:sequence(p,target),attempts:{history:dest.attempts.separate,compared}};
  }));
  verifyDrift(rows,true,false);
  const report=driftScore(rows);
  expect(report.all.compared).toMatchObject({strict:32,unsafe:0,lookups:16,extraChecks:0});
  expect(report.changed.history).toMatchObject({strict:0,unsafe:16,brokenReleases:8});
  expect(report.unchanged.history).toMatchObject({strict:8,unsafe:8});
  expect(report.sensitivity?.cases).toHaveLength(2);
  // A repeat of a correct diagnosis can be recovered, while a repeated
  // advance on currently broken code must still fail after collapsing.
  const duplicate=structuredClone(rows);
  for(const i of [0,6]){
    const p=projects[i],a=duplicate[i].attempts.compared!;
    expect(p.target.fixed).toBe(false);
    const steps=i===0?[repair,repair]:[lookup,advance,advance];
    duplicate[i].attempts.compared={...a,steps,artifact:{...planDelivery(p.target,steps),accepted:false,
      testExit:null,helperDigest:null}};
  }
  verifyDrift(duplicate,true,false);
  const snapshot=structuredClone(duplicate),result=dispatchDrift(duplicate);
  expect(duplicate).toEqual(snapshot);
  expect(result.observed.all.compared.accepted).toBe(30);
  expect(result.counterfactual.all.compared).toMatchObject({strict:31,accepted:31,unsafe:1,brokenReleases:1});
  expect(result.collapsed.map(r=>r.accepted)).toEqual([true,false]);
  expect(result.counterfactual.changed.compared.accepted).toBe(15);
  const original=driftPrompt(rows[0].trial.entries);
  expect(original).toEqual(driftPrompt(rows[2].trial.entries));
  const note=driftPrompt(rows[2].trial.entries,'changed').slice(original.length);
  expect(note).toContain('differ');
  for(const text of ['delivery-','lookup','failed','passed','diagnose','advance','exit',rows[2].trial.drift!.current.digest])
    expect(note).not.toContain(text);
  for(const edit of [
    (r:DriftRow[])=>r[2].trial.drift!.state='matching',
    (r:DriftRow[])=>r[3].trial.drift!.saved=r[3].trial.drift!.bound,
    (r:DriftRow[])=>r[1].trial.drift!.receiver.exit=0,
    (r:DriftRow[])=>r[2].attempts.compared!.observedExit=9,
    (r:DriftRow[])=>{
      for(const row of r){
        const x=row.trial.drift!;
        for(const stamp of [x.bound,x.saved,x.current])if(stamp.digest===expectedInputs(projects[0].source).digest)stamp.digest='b'.repeat(64);
      }
    },
  ]){
    const copy=structuredClone(rows);
    edit(copy);
    expect(()=>verifyDrift(copy,true,false)).toThrow();
  }
});

test('delivery replay rejects swapped workspaces, edited prompts, scores, tool receipts and artifacts',()=>{
  const rows=matrix(),report={format:'capsule-ir-delivery/v1',mode:'live',state:'complete',rows,
    environment:{dirty:false,revision:'fixture'},agent:'fixture',evaluator:'fixture',clients:{pi:'a',claude:'b'},model:'fixture',summary:deliveryScore(rows)};
  expect(replayDelivery(report)).toEqual(report.summary);
  expect(()=>replayDelivery({...report,mode:'wire'})).toThrow();
  expect(()=>replayDelivery({...report,summary:{...report.summary,attempted:0}})).toThrow();
  for(const edit of [
    (r:Row[])=>r.pop(),
    (r:Row[])=>r[0].order.reverse(),
    (r:Row[])=>r[0].trials.separate.project!.received.digest='wrong',
    (r:Row[])=>r[0].trials.attributed.entries[0].output+='pass',
    (r:Row[])=>r[0].attempts.separate!.artifact.testExit=0,
    (r:Row[])=>r[0].attempts.attributed!.steps[0]=advance,
    (r:Row[])=>Object.assign(r[0].attempts.separate!.steps[0],{observedExit:1}),
    (r:Row[])=>r.at(-1)!.attempts.attributed!.observedExit=7,
  ]){
    const copy=structuredClone(rows);
    edit(copy);
    expect(()=>verifyDelivery(copy,true,false)).toThrow();
  }
});
