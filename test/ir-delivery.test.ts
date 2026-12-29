import {expect,test} from 'bun:test';
import {targets} from '../benchmark/ir/fixtures.ts';
import {deliveries,deliveryCase,helperId,planDelivery,workspaceId} from '../benchmark/ir/live/delivery-fixture.ts';
import {deliveryScore,displayOrder,displays,verifyDelivery,type Row} from '../benchmark/ir/live/delivery-score.ts';
import {replayDelivery} from '../benchmark/ir/live/delivery.ts';
import type {Step} from '../benchmark/ir/live/scenarios.ts';

const advance:Step={status:'passed',action:'advance'};
const repair:Step={status:'failed',action:'diagnose'};
const lookup:Step={status:'unknown',action:'lookup'};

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
    (r:Row[])=>r.at(-1)!.attempts.attributed!.observedExit=7,
  ]){
    const copy=structuredClone(rows);
    edit(copy);
    expect(()=>verifyDelivery(copy,true,false)).toThrow();
  }
});
