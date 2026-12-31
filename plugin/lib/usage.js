import { PROVIDER_IDS } from './constants.js'

function n(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function blankAgentUsage() {
  return {
    runs: 0, completedRuns: 0, failedRuns: 0,
    costUsd: 0, knownCostRuns: 0, unknownCostRuns: 0,
    inputTokens: 0, inputReportedRuns: 0,
    outputTokens: 0, outputReportedRuns: 0,
    cacheReadTokens: 0, cacheWriteTokens: 0,
  }
}

export function aggregateUsage(runs, agentIds = PROVIDER_IDS) {
  const total = { ...blankAgentUsage(), byAgent: {} }
  for (const id of agentIds) total.byAgent[id] = blankAgentUsage()
  for (const run of runs || []) {
    if (!run) continue
    const id = run.agentId || 'unknown'
    if (!total.byAgent[id]) total.byAgent[id] = blankAgentUsage()
    const usage = run.usage || null
    for (const target of [total, total.byAgent[id]]) {
      target.runs++
      if (run.status === 'completed') target.completedRuns++
      if (run.status === 'failed') target.failedRuns++
      const billedAttempt = run.status === 'completed' || run.status === 'failed'
      if (billedAttempt) {
        if (usage && usage.costKnown === true && n(usage.costUsd) !== null) {
          target.costUsd += usage.costUsd
          target.knownCostRuns++
        } else {
          target.unknownCostRuns++
        }
      } else if (usage && usage.costKnown === true && n(usage.costUsd) !== null) {
        // e.g. a late-arriving ledger entry for a cancelled run: include it if present.
        target.costUsd += usage.costUsd
        target.knownCostRuns++
      }
      if (usage) {
        const input = n(usage.inputTokens)
        if (input !== null) { target.inputTokens += input; target.inputReportedRuns++ }
        const output = n(usage.outputTokens)
        if (output !== null) { target.outputTokens += output; target.outputReportedRuns++ }
        const cr = n(usage.cacheReadTokens)
        if (cr !== null) target.cacheReadTokens += cr
        const cw = n(usage.cacheWriteTokens)
        if (cw !== null) target.cacheWriteTokens += cw
      }
    }
  }
  total.costUsd = Math.round(total.costUsd * 1e8) / 1e8
  return total
}

export function aggregateProject(project) {
  return aggregateUsage(project?.runs || [])
}

export function projectCost(project) {
  const total = aggregateProject(project)
  return { costUsd: total.costUsd, unknownCostRuns: total.unknownCostRuns, knownCostRuns: total.knownCostRuns, inputTokens: total.inputReportedRuns ? total.inputTokens : null, outputTokens: total.outputReportedRuns ? total.outputTokens : null }
}
