import {expect,test} from 'bun:test';
import {current} from '../benchmark/ir/product.ts';
import {exercise,selection} from '../benchmark/ir/run.ts';
import {summary} from '../benchmark/ir/score.ts';

// Existing gaps reproduced on 79057c9 are still failures in the IR report.
// Only these exact assertions may fail in CI. Retire each allowance with its fix.
const known=new Set([
  'IR-002/codex/distinct-view-results',
  'IR-004/quoted/view','IR-004/quoted/pi','IR-004/quoted/claude',
  ...['pi','claude'].flatMap(to=>[
    'IR-001/'+to+'/zero-vs-null','IR-001/'+to+'/zero-vs-absent',
    'IR-002/'+to+'/native-failure','IR-002/'+to+'/zero-vs-absent',
    'IR-013/'+to+'/zero-vs-unknown','IR-013/'+to+'/failure-flag',
  ]),
]);

test('IR selection is stable and rejects unknown or duplicate scenarios',()=>{
  expect(selection(['IR-015','IR-001']).map(c=>c.id)).toEqual(['IR-001','IR-015']);
  expect(()=>selection(['IR-000'])).toThrow();
  expect(()=>selection(['IR-001','IR-001'])).toThrow();
});

test('IR synthetic migrations and delta bundles introduce no new gaps',async()=>{
  const home=process.env.HOME;
  const results=await exercise(current);
  expect(process.env.HOME).toBe(home);
  expect(results.map(r=>r.id)).toEqual(Array.from({length:20},(_,i)=>'IR-'+String(i+1).padStart(3,'0')));
  const observed=results.flatMap(r=>r.checks.map(c=>({...c,id:r.id+'/'+c.key})));
  expect(new Set(observed.map(c=>c.id)).size).toBe(summary(results).checks);
  for(const key of known){
    const c=observed.find(c=>c.id===key);
    expect(c,key).toBeDefined();
    if(!c?.passed){
      const baseline=key.endsWith('distinct-view-results')?1:key.endsWith('quoted/view')?[true]:key.includes('quoted/')?true:false;
      expect(c?.actual,key).toEqual(baseline);
    }
  }
  expect(observed.filter(c=>!c.passed && !known.has(c.id))).toEqual([]);
  expect(results.find(r=>r.id==='IR-019')!.metrics.marginalBundleBytes).toBeGreaterThan(0);
},60_000);

test('IR runner restores the previous home when a checkout cannot be loaded',async()=>{
  const before=[process.env.HOME,process.env.CODEX_HOME,process.env.CAPSULE_HOME];
  await expect(exercise(import.meta.dir,['IR-007'])).rejects.toThrow();
  expect([process.env.HOME,process.env.CODEX_HOME,process.env.CAPSULE_HOME]).toEqual(before);
});
