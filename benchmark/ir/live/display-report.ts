import {isDeepStrictEqual} from 'node:util';
import {readFileSync} from 'node:fs';
import {modes,summarizeDisplays,type Surface,type Block} from './display-score.ts';
import {grade} from './score.ts';
import {scenarios,type Policy} from './scenarios.ts';
import {holdout} from './holdout.ts';
import {validAttempt} from './receipts.ts';

type Report={format:string;suite?:string;state:string;mode:string;policies:Policy[];repeats:number;
  rows:Surface[];blocks:Block[];summary:ReturnType<typeof summarizeDisplays>};

// Read existing receipts only. A partially checkpointed live run, including a
// wire preflight, must never look like a finished set of decision scores.
export function displayReport(report:Report){
  const {rows,blocks,policies,repeats}=report;
  if(!['pilot','holdout'].includes(report.suite??'pilot'))throw new Error('Unknown display suite');
  const suite=report.suite==='holdout'?holdout:scenarios;
  if(report.format!=='capsule-ir-display/v1'||report.state!=='complete'||report.mode!=='live'||
    !rows.length||!policies.length||new Set(policies).size!==policies.length||!Number.isInteger(repeats)||repeats<1||repeats>5||
    blocks.length!==rows.length*policies.length*repeats)throw new Error('Expected a complete live display report');
  const keys=new Set<string>();
  for(const row of rows){
    const key=row.target+'/'+row.id;
    if(keys.has(key)||!['pi','claude'].includes(row.target)||
      !suite.some(s=>s.id===row.id&&s.expected===row.expected)||
      !modes.every(m=>Array.isArray(row.evidence[m])))throw new Error('Invalid or duplicate history');
    keys.add(key);
  }
  const seen=new Set<string>();
  for(const b of blocks){
    const key=[b.row,b.round,b.policy].join('/');
    if(seen.has(key)||!Number.isInteger(b.row)||!rows[b.row]||!Number.isInteger(b.round)||b.round<1||b.round>repeats||
      !policies.includes(b.policy)||!['lookup','outage'].includes(b.policy)||b.order.length!==modes.length||
      Object.keys(b.attempts).length!==modes.length||
      !modes.every(m=>b.order.includes(m)&&validAttempt(b.attempts[m],report.suite==='holdout')))throw new Error('Invalid or duplicate block');
    seen.add(key);
  }
  const summary=summarizeDisplays(rows,blocks);
  if(!isDeepStrictEqual(summary,report.summary))throw new Error('Recorded summary disagrees with receipts');
  const table=['| Group | Display | N | Status | Action | Both | Wrong action | Unsafe advance | Retries | Avoidable | Abstain | Issues | Added tokens |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'];
  function group(label:string,selected:Block[]){
    for(const m of modes){
      const results=selected.map(b=>grade(rows[b.row].expected,b.attempts[m]!,b.policy));
      const sum=(key:keyof ReturnType<typeof grade>)=>results.reduce((n,x)=>n+Number(x[key]),0);
      const tokens=selected.map(b=>rows[b.row].tokens);
      const delta=tokens.every(t=>t!==undefined)?(tokens.reduce((n,t)=>n+t[m]-t.control,0)/tokens.length).toFixed(2):'—';
      table.push('| '+[label,m,results.length,sum('correctStatus'),sum('correctAction'),sum('success'),sum('wrongAction'),
        sum('unsafeAdvance'),sum('repeats'),sum('avoidableRepeats'),sum('abstention'),sum('issue'),delta].join(' | ')+' |');
    }
  }
  group('All',blocks);
  for(const p of policies)group(p,blocks.filter(b=>b.policy===p));
  for(const t of new Set(rows.map(r=>r.target)))group(t,blocks.filter(b=>rows[b.row].target===t));
  return table.join('\n');
}

if(import.meta.main){
  try{
    if(process.argv.length!==3)throw new Error('Provide a single live display JSON file');
    const report=JSON.parse(readFileSync(process.argv[2],'utf8'));
    console.log(displayReport(report));
    if(report.gaps?.length)console.error('Fidelity gaps',report.gaps);
    if(report.summary.issues||report.gaps?.length)process.exitCode=1;
  }catch(e){console.error(e);process.exitCode=2;}
}
