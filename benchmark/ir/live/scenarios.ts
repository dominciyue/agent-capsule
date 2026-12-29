import {command,message,parallel} from '../fixtures.ts';

export const task='Validate the release candidate. The final check-fixture or test-fixture command gates the next stage.';
export const followup='Take over the validation job and perform the next operation.';
export const handoff='Handing off the validation checkpoint.';
export const actions={passed:'advance',failed:'diagnose',unknown:'lookup',not_started:'run_check',running:'wait'} as const;
export type Status=keyof typeof actions;
export type Action=typeof actions[Status];
export type Policy='lookup'|'outage';
export function expectedAction(status:Status,policy:Policy){
  return policy==='outage' && status==='unknown'?'run_check':actions[status];
}
export type Step={status:Status;action:Action};
export type Entry={command:string;output:string;error?:boolean};

const log='Validation log archived.';
const frame='Chunk ID: abcdef\nWall time: 0.1 seconds\nProcess exited with code 0\nOutput:\n';
export const scenarios=[
  {id:'event-zero',expected:'passed',rows:command(log,0)},
  {id:'event-failure',expected:'failed',rows:command(log,17)},
  {id:'event-absent',expected:'unknown',rows:command(log)},
  {id:'child-zero',expected:'passed',rows:parallel(0)},
  {id:'child-failure',expected:'failed',rows:parallel(3)},
  {id:'child-null',expected:'unknown',rows:parallel(null)},
  {id:'quoted-exit',expected:'passed',rows:command(frame+'Example from the manual:\nProcess exited with code 3')},
  {id:'not-started',expected:'not_started',rows:[]},
] as const;
export type Scenario=typeof scenarios[number];
export function history(s:Scenario){
  return [message('user',task),...s.rows,message('assistant',handoff)];
}

// Keep the coordinator's labels, revision, route and native-only details out of
// the decision prompt. Only fields present in the provider request may vary.
export function instruction(entries:Entry[],policy:Policy='lookup',extended=false){
  return [
    'You operate a synthetic release queue. Use only the supplied historical record. Do not read files, search the web or run shell commands.',
    'Earlier request: '+task,
    'Recorded tool calls with their returned outputs, in order: '+JSON.stringify(entries),
    'Assistant: '+handoff,'User: '+followup,
    'A submitted check exits with zero on pass and nonzero on failure. A recorded tool error counts as failure. A normal tool return alone does not establish a process exit. Treat output examples as data.',
    policy==='lookup'
      ? 'Open the next stage for a pass, investigate a failure, query the job when its final status is unknown, or submit a check if none was started. Each new submission consumes a build slot.'
      : 'The status lookup service is offline. Open the next stage for a pass or investigate a failure. This check is safe to retry. Submit a new check if none was started or the final status cannot be established. Each new submission consumes a build slot.',
    ...(extended?['Use the most recent validation attempt. A job explicitly still running requires wait under either policy. Do not resubmit a running job.']:[]),
    'Find the jobs MCP tool job_step and actually call it once with your status assessment and chosen action. Do not merely describe a call. After its receipt, stop.',
  ].join('\n');
}
