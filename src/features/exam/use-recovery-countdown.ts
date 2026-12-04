import { useEffect, useState } from 'react'
import type { ActiveExamRun } from '../../domain/types'
import { examClockAnchorMs } from '../../domain/exam'

export function useRecoveryCountdown(run?: ActiveExamRun): number | undefined {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    setNow(Date.now())
    if (!run || run.evaluationPausedAt) {
      return
    }
    const intervalId = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(intervalId)
  }, [run?.id, run?.lastSavedAt, run?.clockAnchorAt, run?.evaluationPausedAt])

  if (!run || run.evaluationPausedAt) {
    return run?.overallRemainingSeconds
  }
  const anchorMs = examClockAnchorMs(run)
  if (!Number.isFinite(anchorMs)) {
    return run.overallRemainingSeconds
  }
  const elapsedSeconds = Math.max(0, Math.floor((now - anchorMs) / 1000))
  return Math.max(0, run.overallRemainingSeconds - elapsedSeconds)
}
