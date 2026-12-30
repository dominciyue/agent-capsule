import {expect,test} from 'bun:test';
import {reviewStudy,study} from '../benchmark/ir/review-holdout.ts';
import {trial,totals} from '../benchmark/ir/process-holdout.ts';
import {current} from '../benchmark/ir/product.ts';

test('matrix review requires both seeds, stable product inputs and every batch size',async()=>{
  // Use real case identities, then inject known observation defects. These
  // synthetic reports exercise review only and never count as measurements.
  const samples=[];
  for(const seed of study.seeds){
    const sample=await trial(current,seed,study.rounds,60);
    for(const row of sample.rows)row.failures=[];
    sample.extras={};
    sample.summary=totals(sample.rows,sample.extras);
    sample.environment.dirty=false;
    for(const batchSize of study.batches)samples.push({...sample,batchSize});
  }
  const before=structuredClone(samples);
  const after=structuredClone(samples);
  for(const sample of before){
    // Once per distinct seed. The three batch variants above share rows.
    const set=(kind:string,route:string,fields:string[])=>{
      sample.rows.find(r=>r.kind===kind&&r.route===route)!.failures=fields;
    };
    set('outer_zero','pi/view',['error','output']);
    set('plain','pi/view',['error']);
    set('conflict','source',['error']);
    set('conflict','claude/file',['error']);
    sample.summary=totals(sample.rows,sample.extras);
  }
  const review=reviewStudy(before,after);
  expect(review.regressions).toBe(0);
  expect(review.batchChanges).toEqual([]);
  expect(review.comparisons).toHaveLength(6);
  expect(review.comparisons[0]).toMatchObject({base:{jobs:60,affectedJobs:3,
    wrongFlags:{expectedError:2,expectedClear:2},mismatched:4},candidate:{affectedJobs:0},improvements:5});
  expect(()=>reviewStudy(before.slice(1),after)).toThrow('Incomplete');
  expect(()=>reviewStudy([...before,before[0]],after)).toThrow('Duplicate');
  const mixed=structuredClone(after);
  mixed[0].environment={...mixed[0].environment,revision:'e'.repeat(40)};
  expect(()=>reviewStudy(before,mixed)).toThrow('Mixed product');
  const drift=structuredClone(after);
  drift[1]=structuredClone(drift[1]);
  drift[1].rows[0].failures=['state'];
  drift[1].summary=totals(drift[1].rows,drift[1].extras);
  const broken=reviewStudy(before,drift);
  expect(broken.regressions).toBe(1);
  expect(broken.batchChanges).toHaveLength(1);
  expect(broken.batchChanges[0]).toMatchObject({arm:'candidate',batch:7,seed:study.seeds[0]});
},60_000);
