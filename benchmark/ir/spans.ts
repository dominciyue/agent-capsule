import {assertHash} from '../../src/object-format.ts';

// Benchmark-only monotone subsequence codec for the two manifest vectors.
// A source position may be consumed once. Moved or repeated items that
// cannot be represented by an ordered copy become literal object IDs.
export type Span={copy:number;count:number}|{insert:string[]};
export type Runs={length:number;spans:Span[]};
export function encodeRuns(before:string[],after:string[]):Runs{
  const offsets=new Map<string,{positions:number[];next:number}>();
  for(const [i,id] of before.entries()){
    assertHash(id);
    let bucket=offsets.get(id);
    if(!bucket){bucket={positions:[],next:0};offsets.set(id,bucket);}
    bucket.positions.push(i);
  }
  let cursor=0;
  const spans:Span[]=[];
  for(const id of after){
    assertHash(id);
    const bucket=offsets.get(id);
    // Across the whole encoding each position is skipped at most once.
    if(bucket)while(bucket.next<bucket.positions.length&&bucket.positions[bucket.next]<cursor)bucket.next++;
    const position=bucket?.positions[bucket.next],last=spans.at(-1);
    if(position===undefined){
      if(last&&'insert' in last)last.insert.push(id);
      else spans.push({insert:[id]});
    }else{
      if(last&&'copy' in last&&last.copy+last.count===position)last.count++;
      else spans.push({copy:position,count:1});
      cursor=position+1;
    }
  }
  return {length:after.length,spans};
}

export function decodeRuns(before:string[],runs:Runs){
  if(!runs||Object.keys(runs).length!==2||!Number.isSafeInteger(runs.length)||runs.length<0||
    !Array.isArray(runs.spans)||runs.spans.length>runs.length)throw new Error('Invalid manifest vector');
  let cursor=0;
  const out:string[]=[];
  // Grow only for actual literals or bounded, disjoint source slices.
  // A claimed output length can never cause an allocation by itself.
  for(const span of runs.spans){
    if(!span||typeof span!=='object'||Array.isArray(span))throw new Error('Invalid run');
    if('copy' in span){
      if(Object.keys(span).length!==2||!Number.isSafeInteger(span.copy)||span.copy<cursor||
        !Number.isSafeInteger(span.count)||span.count<1||span.count>before.length-span.copy||
        span.count>runs.length-out.length)throw new Error('Invalid copy interval');
      cursor=span.copy+span.count;
      for(let i=span.copy;i<cursor;i++){assertHash(before[i]);out.push(before[i]);}
    }else{
      if(Object.keys(span).length!==1||!Array.isArray(span.insert)||!span.insert.length||
        span.insert.length>runs.length-out.length)throw new Error('Invalid literal interval');
      for(const id of span.insert){assertHash(id);out.push(id);}
    }
  }
  if(out.length!==runs.length)throw new Error('Incomplete manifest vector');
  return out;
}
