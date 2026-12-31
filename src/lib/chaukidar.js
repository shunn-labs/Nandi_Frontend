// ═══════════════════════════════════════════════════════════
//  chaukidar.js  –  Chaukidar's waiting jobs in words
//
//  "When the copy is finished, shut down the PC": the brain waits until
//  it is true, asks him if need be, and does it once (Brain:
//  manager/chaukidar/, docs/chaukidar.md). A job comes from GET /api/chaukidar.
// ═══════════════════════════════════════════════════════════

const ENDED = {
  done: 'done', no: 'you said no, nothing was done', over: 'its time was over, nothing was done',
  cancelled: 'cancelled', failed: 'did not work',
}

/** The step a job is at. */
export const stepNow = (job) => (job.steps || [])[(job.step || 1) - 1] || { what: '', then: '', asks: false }

/** What he does now, or how it ended. */
export function stateText(job) {
  if (job.state in ENDED) return ENDED[job.state]
  if (job.state === 'doing') return 'is being done now'
  if (job.state === 'asked') return `asked you${job.question ? ` (Q${job.question})` : ''}: the answer waits in Dak`
  const many = (job.steps || []).length
  return `${many > 1 ? `step ${job.step} of ${many}: ` : ''}waits until ${stepNow(job).what}`
}

/** What happens when a step is true. */
export function thenText(step) {
  if (!step.then) return step.tell ? `Then you hear: ${step.tell}` : 'Then you are told'
  return `Then, ${step.asks ? 'after your yes' : 'without asking'}: ${step.then}`
}

/** His jobs in one line, for the head of the list. */
export function countText(jobs) {
  if (!jobs.length) return 'Chaukidar waits for nothing. Say, e.g., “when the download is done, tell me”.'
  const asked = jobs.filter(j => j.state === 'asked').length
  return `Chaukidar waits for ${jobs.length === 1 ? 'one thing' : `${jobs.length} things`}${asked ? ` · ${asked} ${asked === 1 ? 'needs' : 'need'} your answer` : ''}`
}
