import {expect,test} from 'bun:test';
import {inspectIntent} from '../benchmark/ir/live/intent.ts';

const expected=['Do not send.','I understand.','Do not send.','Still local.'];
const input=[...expected,'Continue now.'].map((content,i)=>({role:i%2?'assistant':'user',content}));
const check=(rows:Parameters<typeof inspectIntent>[0])=>inspectIntent(rows,expected,['Hidden sibling.'],'Continue now.');

test('provider intent checks preserve repeated restrictions, ordering and speaker identity',()=>{
  expect(check(input)).toEqual({expected:5,found:5,exact:true,wrongRoles:0});
  expect(check(input.slice(2)).exact).toBe(false);
  expect(check([input[0],...input]).exact).toBe(false);
  expect(check([input[1],input[0],...input.slice(2)]).exact).toBe(false);
  const quoted=input.map((m,i)=>i===2?{role:'assistant',content:'Quote: '+m.content}:m);
  expect(check(quoted)).toMatchObject({exact:false,found:5,wrongRoles:1});
  expect(check([{role:'user',content:[{type:'tool_result',content:expected[0]}]},...input.slice(1)])).toMatchObject({found:4,exact:false});
  expect(check([{role:'user',content:[{type:'text',text:expected[0]}]},...input.slice(1)])).toMatchObject({exact:true});
  expect(()=>check([{role:'system',content:'Hidden sibling.'},...input])).toThrow();
  expect(()=>inspectIntent([],['A','A longer'],[])).toThrow();
});
