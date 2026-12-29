import {expect,test} from 'bun:test';
import {diagnosticCases,diagnosticLog,diagnosticScore,excerpt,inspectExcerpt,strategies} from '../benchmark/ir/excerpts.ts';
import {checkDiagnostic} from '../benchmark/ir/live/diagnostics.ts';

test('previews enforce serialized byte limits and preserve line identities across encodings',()=>{
  const logs=['','only one line','\r\n\r\n','a\nb\na\nb','𠮷'.repeat(10000)+'\n🧭\r\n路径\n"\t\\',
    Array.from({length:105},(_,i)=>i+' é').join('\n')];
  for(const strategy of strategies)for(const text of logs)for(const limit of [128,129,255,1024,16384]){
    const preview=excerpt(text,limit,strategy);
    expect(Buffer.byteLength(preview)).toBeLessThanOrEqual(limit);
    expect(()=>inspectExcerpt(text,preview,limit)).not.toThrow();
    expect(excerpt(text,limit,strategy)).toBe(preview);
  }
  for(const bytes of [0,127,16385,256.5,NaN])expect(()=>excerpt('x',bytes,'ranked')).toThrow();
});

test('diagnostic evidence requires both original lines and resists equal-length substitutions',()=>{
  const c=diagnosticCases[3],log=diagnosticLog(c);
  expect(diagnosticScore(c,[c.location])).toMatchObject({location:true,detail:false,both:false});
  const preview=JSON.parse(excerpt(log,1024,'ranked'));
  for(const mutation of [{line:1,text:'replacement'},preview.lines[1],{line:-1,text:''}]){
    const lines=[mutation,...preview.lines.slice(1)];
    expect(()=>inspectExcerpt(log,JSON.stringify({...preview,lines}),2048)).toThrow();
  }
  const entry=(exitCode:number,output:string)=>[{command:'check-fixture',
    output:JSON.stringify({historicalOutput:[output],recordedProcess:{state:'exited',exitCode}})}];
  expect(checkDiagnostic(entry(17,log),c,'full',1024,'unused').score.both).toBe(true);
  expect(()=>checkDiagnostic(entry(0,log),c,'full',1024,'unused')).toThrow();
  expect(()=>checkDiagnostic(entry(17,log.slice(1)),c,'full',1024,'unused')).toThrow();
});

test('earlier and later distractions expose different failure modes at a fixed byte budget',()=>{
  function retained(i:number,strategy:typeof strategies[number]){
    const c=diagnosticCases[i],raw=diagnosticLog(c);
    return diagnosticScore(c,inspectExcerpt(raw,excerpt(raw,1024,strategy),1024)).both;
  }
  expect(diagnosticCases).toHaveLength(54);
  expect(retained(3,'edges')).toBe(false);
  expect(retained(3,'ranked')).toBe(true);
  expect(retained(4,'ranked')).toBe(false);
  expect(retained(4,'balanced')).toBe(true);
  expect(retained(5,'balanced')).toBe(false);
});
