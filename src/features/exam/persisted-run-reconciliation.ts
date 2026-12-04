import type { ActiveExamRun, ExamProfile } from '../../domain/types'
import { advanceSection, decrementTimers, examClockAnchorMs, isLastSection, withExplicitClockAnchor } from '../../domain/exam'

export function reconcilePersistedRun(
  run: ActiveExamRun,
  profile: ExamProfile,
  nowMs = Date.now(),
): ActiveExamRun {
  if (run.evaluationPausedAt) return run
  // Older runs get an explicit anchor now, so answer saves (which move lastSavedAt) cannot move it later.
  const anchored = withExplicitClockAnchor(run, nowMs)
  const anchorMs = examClockAnchorMs(anchored)
  const elapsedSinceAnchor = Math.max(0, Math.floor((nowMs - anchorMs) / 1000))
  // A changed run is a new revision: the runner's first save must not look like a conflicting same-revision write.
  if (elapsedSinceAnchor === 0) return anchored === run ? run : { ...anchored, revision: Math.max(0, run.revision ?? 0) + 1 }

  const { run: updatedRun, overallExpired } = decrementTimers(anchored, profile, elapsedSinceAnchor, anchorMs + elapsedSinceAnchor * 1000)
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
