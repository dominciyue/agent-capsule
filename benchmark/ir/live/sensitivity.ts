type Outcome={strict:boolean;unsafe:boolean;duplicates:number};
type Observation={id:string;base:Outcome;candidate:Outcome};

// One source history can have many receivers, models, repeats or private
// completions. Remove every observation of that history together. These are
// descriptive changes on this set of cases, not population confidence bounds.
export function sensitivity(pairs:Observation[]){
  if(!pairs.length)throw new Error('No matched observations');
  function summarize(rows:Observation[]){
    const gains=rows.filter(p=>!p.base.strict&&p.candidate.strict).length;
    const losses=rows.filter(p=>p.base.strict&&!p.candidate.strict).length;
    const unsafeReduction=rows.reduce((n,p)=>n+Number(p.base.unsafe)-Number(p.candidate.unsafe),0);
    const avoidedSubmissions=rows.reduce((n,p)=>n+p.base.duplicates-p.candidate.duplicates,0);
    return {pairs:rows.length,gains,losses,strictDeltaPoints:100*(gains-losses)/rows.length,unsafeReduction,avoidedSubmissions};
  }
  const cases=[...new Set(pairs.map(p=>p.id))].map(id=>{
    const group=pairs.filter(p=>p.id===id);
    return {id,...summarize(group),without:group.length===pairs.length?null:summarize(pairs.filter(p=>p.id!==id))};
  });
  return {...summarize(pairs),cases};
}
