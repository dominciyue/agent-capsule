import {expect,test} from 'bun:test';
import {current} from '../benchmark/ir/product.ts';
import {exercise,selection} from '../benchmark/ir/run.ts';
import {summary} from '../benchmark/ir/score.ts';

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
  expect(observed.length).toBe(110);
  expect(observed.filter(c=>!c.passed)).toEqual([]);
  expect(results.find(r=>r.id==='IR-019')!.metrics.marginalBundleBytes).toBeGreaterThan(0);
},60_000);

test('IR runner restores the previous home when a checkout cannot be loaded',async()=>{
  const before=[process.env.HOME,process.env.CODEX_HOME,process.env.CAPSULE_HOME];
  await expect(exercise(import.meta.dir,['IR-007'])).rejects.toThrow();
  expect([process.env.HOME,process.env.CODEX_HOME,process.env.CAPSULE_HOME]).toEqual(before);
});
