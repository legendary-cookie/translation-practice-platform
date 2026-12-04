import type { ActiveExamRun, ExamProfile } from '../../domain/types'
import { advanceSection, decrementTimers, examClockAnchorMs, isLastSection } from '../../domain/exam'

export function reconcilePersistedRun(
  run: ActiveExamRun,
  profile: ExamProfile,
  nowMs = Date.now(),
): ActiveExamRun {
  if (run.evaluationPausedAt) return run
  const anchorMs = examClockAnchorMs(run)
  const elapsedSinceAnchor = Number.isFinite(anchorMs)
    ? Math.max(0, Math.floor((nowMs - anchorMs) / 1000))
    : 0
  if (elapsedSinceAnchor === 0) return run

  const { run: updatedRun, overallExpired } = decrementTimers(run, profile, elapsedSinceAnchor, anchorMs + elapsedSinceAnchor * 1000)
  let nextRun = updatedRun
  if (!overallExpired) {
    while (!isLastSection(nextRun, profile)) {
      const sectionId = profile.sections[nextRun.currentSectionIndex]?.id
      if (!sectionId || (nextRun.sectionRemainingSeconds[sectionId] ?? 0) > 0) break
      nextRun = advanceSection(nextRun, profile)
    }
  }
  return nextRun
}
