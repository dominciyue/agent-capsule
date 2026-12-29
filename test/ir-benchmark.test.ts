import {expect,test} from 'bun:test';
import {current} from '../benchmark/ir/product.ts';
import {exercise,selection,withProduct} from '../benchmark/ir/run.ts';
import {fixture,outcome,outcomes,parallel,targets,tools} from '../benchmark/ir/fixtures.ts';
import {processDisplays} from '../src/process-status.ts';
import {holdout,inspectCheckpoint,restoreCheckpoint} from '../benchmark/ir/live/holdout.ts';
import {join} from 'node:path';
import type {RecordValue} from '../src/types.ts';
import {generate,invariants} from '../benchmark/ir/invariants.ts';
import {summary} from '../benchmark/ir/score.ts';

test('IR selection is stable and rejects unknown or duplicate scenarios',()=>{
  expect(selection(['IR-015','IR-001']).map(c=>c.id)).toEqual(['IR-001','IR-015']);
  expect(()=>selection(['IR-000'])).toThrow();
  expect(()=>selection(['IR-001','IR-001'])).toThrow();
});

test('seeded status checks are reproducible and survive shuffled event order and a return trip',async()=>{
  const samples=generate(42,24);
  expect(generate(42,24)).toEqual(samples);
  expect(generate(43,24)).not.toEqual(samples);
  expect(new Set(samples.map(s=>s.kind)).size).toBe(12);
  await expect(invariants(-1,12)).rejects.toThrow();
  await expect(invariants(12,1025)).rejects.toThrow();
  const {counts,failures}=await invariants(42,24);
  expect(failures).toEqual([]);
  expect(counts).toMatchObject({generated:24,measured:0,restores:24,resultChecks:624,failed:0});
},30_000);

test('IR synthetic migrations and delta bundles introduce no new gaps',async()=>{
  const home=process.env.HOME;
  const results=await exercise(current);
  expect(process.env.HOME).toBe(home);
  expect(results.map(r=>r.id)).toEqual(Array.from({length:21},(_,i)=>'IR-'+String(i+1).padStart(3,'0')));
  const observed=results.flatMap(r=>r.checks.map(c=>({...c,id:r.id+'/'+c.key})));
  expect(new Set(observed.map(c=>c.id)).size).toBe(summary(results).checks);
  expect(observed.length).toBe(119);
  expect(observed.filter(c=>!c.passed)).toEqual([]);
  expect(results.find(r=>r.id==='IR-019')!.metrics.marginalBundleBytes).toBeGreaterThan(0);
},60_000);

test('IR runner restores the previous home when a checkout cannot be loaded',async()=>{
  const before=[process.env.HOME,process.env.CODEX_HOME,process.env.CAPSULE_HOME];
  await expect(exercise(import.meta.dir,['IR-007'])).rejects.toThrow();
  expect([process.env.HOME,process.env.CODEX_HOME,process.env.CAPSULE_HOME]).toEqual(before);
});

test('held-out histories keep ordered outputs and exact process states on every migration',async()=>{
  await withProduct(current,async(root,api)=>{
    for(const s of holdout)for(const target of targets)for(const mode of [undefined,...processDisplays]){
      const f=fixture(join(root,s.id,target,mode??'default'),api);
      const restored=restoreCheckpoint(f,s,target,mode);
      const rows=f.view(f.capture(target,restored.recovery.workspace,restored.recovery.session));
      const commands=rows.filter(m=>m.role==='assistant').flatMap(m=>Array.isArray(m.content)?
        (m.content as RecordValue[]).filter(b=>b.type==='toolCall').map(b=>String((b.arguments as RecordValue).command)):[]);
      const entries=rows.filter(m=>m.role==='toolResult').map((m,i)=>({command:commands[i],output:outcome(m).text}));
      const inspection=inspectCheckpoint(s,restored,entries);
      expect({id:s.id,target,mode,gaps:inspection.gaps}).toEqual({id:s.id,target,mode,gaps:[]});
    }
  });
},90_000);

test('experimental displays preserve both child outcomes across save, load and another handoff',async()=>{
  await withProduct(current,async(root,api)=>{
    const f=fixture(root,api);
    const source=f.source('codex',tools(parallel(3)));
    const statuses=(id:string)=>f.view(id).filter(m=>m.role==='toolResult').map(m=>outcome(m));
    const original=statuses(source);
    for(const target of targets){
      const control=outcomes(target,f.receive(source,target).rows);
      expect(control.map(b=>b.text)).toEqual(['build log','test log']);
      for(const processDisplay of processDisplays){
        const received=f.receive(source,target,{processDisplay});
        const shown=outcomes(target,received.rows);
        expect(shown.map(b=>b.error)).toEqual([false,true]);
        const labels=shown.map(b=>b.text);
        if(processDisplay==='separate'){
          expect(labels.map(s=>JSON.parse(s))).toEqual([0,3].map((exitCode,i)=>({
            historicalOutput:[control[i].text],recordedProcess:{state:'exited',exitCode}})));
        }else{
          expect(labels[0]).toContain('[Process exit code 0]');
          if(target==='claude' && processDisplay==='adaptive')expect(labels[1]).toBe('test log');
          else expect(labels[1]).toContain('[Process exit code 3]');
        }
        const recaptured=received.recapture();
        const roundTrip=f.receive(recaptured,'codex').recapture();
        // Cross-client projection can add an imported-failure notice to
        // individual text blocks and use its own newline delimiters.
        const visible=(text:string)=>text.replace(/\[Imported (?:pi bash|claude Bash|codex exec_command) failure\]\n/g,'').replace(/\n\n/g,'\n');
        expect(statuses(recaptured).map(b=>b.text)).toEqual(labels);
        for(const id of [recaptured,roundTrip]){
          const jobs=statuses(id);
          expect(jobs.map(b=>[b.state,b.exit])).toEqual([['exited',0],['exited',3]]);
          expect(jobs.map(b=>visible(b.text))).toEqual(labels);
        }
        const again=f.receive(roundTrip,target,{processDisplay});
        expect(outcomes(target,again.rows).map(b=>visible(b.text))).toEqual(labels);
      }
    }
    expect(statuses(source)).toEqual(original);
  });
},60_000);
