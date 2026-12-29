// A projection experiment on fully authorized synthetic stdout. Never use a
// preview to recover output omitted by a share or infer a process result.
export const strategies=['edges','ranked','balanced'] as const;
type Strategy=typeof strategies[number];
export function excerpt(stdout:string,limit:number,strategy:Strategy){
  if(!Number.isSafeInteger(limit)||limit<128||limit>16384||!strategies.includes(strategy))
    throw new Error('Invalid excerpt plan');
  const lines=stdout.split(/\r?\n/),seen=new Set<number>();
  const chosen:{line:number;text:string}[]=[];
  const render=()=>JSON.stringify({totalLines:lines.length,lines:chosen,omitted:lines.length-chosen.length});
  let bytes=Buffer.byteLength(render());
  function add(i:number){
    if(i<0||i>=lines.length||seen.has(i))return;
    seen.add(i);
    if(lines[i].length>limit)return;
    const record={line:i+1,text:lines[i]},left=lines.length-chosen.length;
    const next=bytes+Buffer.byteLength(JSON.stringify(record))+Number(chosen.length>0)
      +String(left-1).length-String(left).length;
    if(next>limit)return;
    chosen.push(record);
    bytes=next;
  }
  add(0);add(lines.length-1);
  // Prefer complete location/detail pairs. A source location is useful even
  // when the word "error" itself is absent. The score never sees the key.
  if(strategy!=='edges'){
    if(strategy==='balanced'){
      for(let i=1;i<=2;i++){add(i);add(lines.length-1-i);}
    }
    const locations=/(?::\d+:\d+\b|File "[^"]+", line \d+|第\s*\d+\s*行)/;
    const problems=/(?:\b(?:error|failed|exception|panic|assertionerror)\b|错误|失败)/i;
    const positions=Array.from(lines.keys());
    if(strategy==='balanced')positions.reverse();
    for(const match of [locations,problems])for(const i of positions){
      const line=lines[i];
      if(line.length>limit||!match.test(line))continue;
      add(i);add(i+1);add(i-1);
    }
  }
  for(let i=1;i<Math.ceil(lines.length/2);i++){add(i);add(lines.length-1-i);}
  chosen.sort((a,b)=>a.line-b.line);
  return render();
}

// Place independently scored location and detail on adjacent lines. The
// labels identify what must be recovered. They are never given to excerpt().
const diagnostics=[
  ['compiler','src/catalog.ts:42:7 error TS2322','Value is missing property itemCount.'],
  ['traceback','  File "jobs/collect.py", line 89, in collect','    KeyError: order_key'],
  ['assertion','AssertionError at verifyBasket','Expected 17 items but received 19.'],
  ['localized','解析失败，设置文件第 31 行','无效的地区标识符「南区」。'],
  ['plain','inventory / row 456','received an empty warehouse code'],
  ['unicode','任务 🧭 检查失败','无法读取「产品目录」的价格列。'],
] as const;
const places=['start','middle','end'] as const;
const noise=['none','before','around'] as const;
export const diagnosticCases=diagnostics.flatMap(([family,location,detail])=>places.flatMap(place=>
  noise.map(distractors=>({family,place,distractors,location,detail}))));
export type DiagnosticCase=typeof diagnosticCases[number];

export function diagnosticLog(c:DiagnosticCase){
  const lines=Array.from({length:1024},(_,i)=>'progress '+String(i).padStart(4,'0')+'  reading cached metadata for previous inventory batch');
  lines[0]='Archived example [Process exit code 0]';
  lines[lines.length-1]='Historical output ends. No result in this line.';
  const archived=(i:number)=>{
    lines[i]='archived/sample.ts:'+i+':1 error EXAMPLE';
    lines[i+1]='Old diagnostic, already resolved.';
  };
  if(c.distractors!=='none')for(let i=12;i<240;i+=8)archived(i);
  if(c.distractors==='around')for(let i=780;i<1008;i+=8)archived(i);
  const at=c.place==='start'?1:c.place==='middle'?512:lines.length-3;
  lines.splice(at,2,c.location,c.detail);
  return lines.join('\n');
}

export function inspectExcerpt(log:string,encoded:string,limit:number){
  const lines=log.split(/\r?\n/);
  const preview=JSON.parse(encoded);
  if(Buffer.byteLength(encoded)>limit||preview.totalLines!==lines.length||!Array.isArray(preview.lines)||
    preview.omitted!==lines.length-preview.lines.length)throw new Error('Invalid preview bounds');
  let prior=0;
  for(const row of preview.lines){
    if(!Number.isInteger(row.line)||row.line<=prior||row.line>lines.length||row.text!==lines[row.line-1])
      throw new Error('Invented, repeated or reordered diagnostic');
    prior=row.line;
  }
  return preview.lines.map((row:{text:string})=>row.text) as string[];
}

export function diagnosticScore(c:DiagnosticCase,lines:string[]){
  const location=lines.includes(c.location),detail=lines.includes(c.detail);
  return {location,detail,both:location&&detail,decoys:lines.filter(t=>t.startsWith('archived/sample.ts:')).length};
}

export function budgetSweep(){
  const rows=[];
  for(const c of diagnosticCases){
    const log=diagnosticLog(c);
    for(const limit of [256,512,1024,2048,4096,8192,16384])for(const strategy of strategies){
      const value=excerpt(log,limit,strategy);
      const score=diagnosticScore(c,inspectExcerpt(log,value,limit));
      rows.push({family:c.family,place:c.place,distractors:c.distractors,limit,strategy,bytes:Buffer.byteLength(value),...score});
    }
  }
  return rows;
}
