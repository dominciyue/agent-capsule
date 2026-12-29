import {createHash} from 'node:crypto';
import {lstatSync,readFileSync} from 'node:fs';
import {join} from 'node:path';

export type InputSet={version:1;files:number;digest:string};
export type Applicability='matching'|'changed'|'unverified';

// A controlled benchmark declares the exact inputs before running a check.
// Bind paths and contents with unambiguous boundaries. A stat-only match is
// insufficient. Never export paths or file contents as part of the note.
export function inputs(root:string,names:readonly string[]):InputSet|undefined{
  if(!names.length||new Set(names).size!==names.length)return;
  const hash=createHash('sha256');
  try{
    if(!lstatSync(root).isDirectory())return;
    for(const name of [...names].sort()){
      const parts=name.split('/');
      if(parts.some(p=>!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(p)))return;
      let current=root;
      for(const [i,p] of parts.entries()){
        current=join(current,p);
        const stat=lstatSync(current);
        if(stat.isSymbolicLink()||!(i===parts.length-1?stat.isFile():stat.isDirectory()))return;
      }
      const data=readFileSync(current);
      hash.update(name).update('\0').update(String(data.length)).update('\0').update(data);
    }
  }catch{return;}
  return {version:1,files:names.length,digest:hash.digest('hex')};
}
export function compareInputs(before?:InputSet,after?:InputSet):Applicability{
  const valid=(s?:InputSet)=>s?.version===1&&Number.isSafeInteger(s.files)&&s.files>0&&/^[0-9a-f]{64}$/.test(s.digest);
  if(!valid(before)||!valid(after))return 'unverified';
  return before!.files===after!.files&&before!.digest===after!.digest?'matching':'changed';
}
export function inputNote(state:Applicability){
  return 'Validation inputs compared with the checked revision: '+({
    matching:'all declared input files match byte for byte.',
    changed:'one or more declared input files differ.',
    unverified:'no reliable comparison is available.',
  })[state];
}
