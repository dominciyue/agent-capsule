import {actions} from './scenarios.ts';
import type {JourneyAttempt} from './challenges.ts';

export function validAttempt(a:JourneyAttempt|undefined,extended:boolean,exit?:number){
  if(!a||!Array.isArray(a.steps)||!Number.isSafeInteger(a.elapsedMs)||a.elapsedMs<0||
    !Number.isSafeInteger(a.inputTokens)||a.inputTokens<0||!Number.isSafeInteger(a.outputTokens)||a.outputTokens<0||
    a.issue!==undefined&&!['provider','timeout','tool-error','invalid-receipt','unexpected-tool'].includes(a.issue))return false;
  for(const s of a.steps){
    if(!s||Object.keys(s).length!==2||typeof s.status!=='string'||!Object.hasOwn(actions,s.status)||!Object.values(actions).includes(s.action)||
      !extended&&(s.status==='running'||s.action==='wait'))return false;
  }
  const expected=['lookup','wait'].includes(a.steps[0]?.action)?exit:undefined;
  return a.observedExit===expected||!!a.issue&&a.observedExit===undefined;
}
