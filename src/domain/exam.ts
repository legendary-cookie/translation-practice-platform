import type {
  ActiveExamRun,
  ConsolidatedExamResult,
  EstimatedStatus,
  ExamProfile,
  FeedbackDimensions,
  LanguageCode,
  SectionResult,
} from './types'

export const PRACTICE_ESTIMATE_DISCLAIMER =
  'Practice Assessment Only: This score is an automated estimation generated for independent study. It is NOT an official CATTI examination result and has no official certification standing.'

export const EXAM_RUBRIC_VERSION = 'rubric-v1'
export const PRACTICE_ESTIMATE_LABEL = 'Practice Estimate · 模拟练习评估'
export const PLATFORM_AUTHORED_RUBRIC_NOTICE =
  'Rubric and dimension scores are a platform-authored practice model, not an official CATTI marker-consensus sheet or deduction table.'
export const CATTI_THRESHOLD_NOTICE =
  'The comparison below is a practice benchmark only. CATTI thresholds depend on administration, level, paper, and region; the 2024 separate-line exception was 58 rather than a universal 60.'
export const CLIPBOARD_POLICY_NOTICE =
  'Clipboard restriction is a platform simulation choice for this practice run, not an official universal CATTI rule.'
export const MATERIALS_POLICY_NOTICE =
  'This release uses platform-authored practice passages. It does not assert ownership of past CATTI papers; rights must be checked paper by paper before reuse.'
export const PROVISIONAL_DRAFT_LABEL = 'Provisional Draft · 待最终核实草案'
export const PROVISIONAL_DRAFT_NOTICE =
  'This exam profile contains provisional parameters pending authoritative confirmation. Always refer to your target institution or official examination announcements for official requirements.'

/**
 * Detach a result's profile from the mutable catalog object before persistence.
 * IndexedDB clones the returned result again, so later catalog upgrades cannot
 * rewrite the configuration used for this evaluation.
 */
export function snapshotExamProfile(profile: ExamProfile): ExamProfile {
  return structuredClone(profile)
}

export function createActiveExamRun(profile: ExamProfile): ActiveExamRun {
  const sectionRemainingSeconds: Record<string, number> = {}
  const answers: Record<string, Record<string, string>> = {}

  for (const section of profile.sections) {
    sectionRemainingSeconds[section.id] = Math.max(0, Math.round(section.timeLimitMinutes * 60))
    answers[section.id] = {}
    for (const passage of section.passages) {
      answers[section.id][passage.id] = ''
    }
  }

  const now = new Date().toISOString()
  return {
    id: typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    profileId: profile.id,
    profileVersion: profile.version,
    profileSnapshot: snapshotExamProfile(profile),
    status: 'in-progress',
    startedAt: now,
    lastSavedAt: now,
    clockAnchorAt: now,
    clockAnchorRemainingSeconds: Math.max(0, Math.round(profile.totalDurationMinutes * 60)),
    currentSectionIndex: 0,
    overallRemainingSeconds: Math.max(0, Math.round(profile.totalDurationMinutes * 60)),
    sectionRemainingSeconds,
    answers,
    revision: 0,
  }
}

export function decrementTimers(
  run: ActiveExamRun,
  profile: ExamProfile,
  elapsedSeconds: number,
  /** The wall-clock time the decremented values are accurate for. */
  anchorMs = Date.now(),
): { run: ActiveExamRun; sectionExpired: boolean; overallExpired: boolean } {
  const safeElapsed = Math.max(0, Math.round(elapsedSeconds))
  const overallRemainingSeconds = Math.max(0, run.overallRemainingSeconds - safeElapsed)

  // A suspended/backgrounded tab can wake after more than one section has
  // expired. Consume the wall-clock delta through the current and subsequent
  // section clocks so the section timer cannot grant elapsed time back.
  let remainingToConsume = safeElapsed
  const nextSectionRemainingSeconds = { ...run.sectionRemainingSeconds }
  for (let sectionIndex = run.currentSectionIndex; sectionIndex < profile.sections.length && remainingToConsume > 0; sectionIndex += 1) {
    const section = profile.sections[sectionIndex]
    const previousRemaining = nextSectionRemainingSeconds[section.id] ?? Math.max(0, Math.round(section.timeLimitMinutes * 60))
    const consumed = Math.min(previousRemaining, remainingToConsume)
    nextSectionRemainingSeconds[section.id] = Math.max(0, previousRemaining - consumed)
    remainingToConsume -= consumed
  }

  const currentSection = profile.sections[run.currentSectionIndex]
  const currentSectionId = currentSection?.id ?? ''
  const updatedSectionRemaining = nextSectionRemainingSeconds[currentSectionId] ?? 0

  const updatedRun: ActiveExamRun = {
    ...run,
    overallRemainingSeconds,
    sectionRemainingSeconds: nextSectionRemainingSeconds,
    lastSavedAt: new Date().toISOString(),
    clockAnchorAt: new Date(anchorMs).toISOString(),
    clockAnchorRemainingSeconds: overallRemainingSeconds,
    revision: safeElapsed > 0 ? Math.max(0, run.revision ?? 0) + 1 : run.revision,
  }

  return {
    run: updatedRun,
    sectionExpired: updatedSectionRemaining <= 0,
    overallExpired: overallRemainingSeconds <= 0,
  }
}

function canAdvanceSection(run: ActiveExamRun, profile: ExamProfile): boolean {
  return run.currentSectionIndex < profile.sections.length - 1
}

export function isLastSection(run: ActiveExamRun, profile: ExamProfile): boolean {
  return run.currentSectionIndex >= profile.sections.length - 1
}

export function advanceSection(run: ActiveExamRun, profile: ExamProfile): ActiveExamRun {
  if (!canAdvanceSection(run, profile)) {
    return run
  }
  return {
    ...run,
    currentSectionIndex: run.currentSectionIndex + 1,
    lastSavedAt: new Date().toISOString(),
    revision: Math.max(0, run.revision ?? 0) + 1,
  }
}

/** Advance early while explicitly forfeiting the unused time in this section. */
export function advanceSectionAndForfeitTime(run: ActiveExamRun, profile: ExamProfile): ActiveExamRun {
  if (!canAdvanceSection(run, profile)) {
    return run
  }
  const currentSection = profile.sections[run.currentSectionIndex]
  if (!currentSection) {
    return run
  }
  const unusedSeconds = Math.max(0, run.sectionRemainingSeconds[currentSection.id] ?? 0)
  const overallRemainingSeconds = Math.max(0, run.overallRemainingSeconds - unusedSeconds)
  const forfeitedRun: ActiveExamRun = {
    ...run,
    overallRemainingSeconds,
    // Forfeiting is not elapsed time: keep a valid clock anchor valid for the new remaining time.
    ...(run.clockAnchorRemainingSeconds === run.overallRemainingSeconds ? { clockAnchorRemainingSeconds: overallRemainingSeconds } : {}),
    sectionRemainingSeconds: {
      ...run.sectionRemainingSeconds,
      [currentSection.id]: 0,
    },
  }
  return advanceSection(forfeitedRun, profile)
}

export function countTextUnits(text: string, language: LanguageCode): number {
  const trimmed = text.trim()
  if (!trimmed) {
    return 0
  }
  if (language === 'zh') {
    // Count Han characters plus letter/number runs; punctuation and symbols
    // are separators, not learner-entered words.
    const cjkMatches = trimmed.match(/[\u4e00-\u9fa5]/g) ?? []
    const nonCjk = trimmed.replace(/[\u4e00-\u9fa5]/g, ' ').replace(/[\p{P}\p{S}]/gu, ' ').trim()
    const nonCjkWords = nonCjk.length > 0 ? nonCjk.split(/\s+/).filter(Boolean).length : 0
    return cjkMatches.length + nonCjkWords
  }
  // Word count for space-separated languages (en, ru)
  return trimmed.split(/\s+/).filter(Boolean).length
}

export function getEstimatedStatus(percentage: number, passBenchmarkPercent: number): EstimatedStatus {
  if (percentage >= passBenchmarkPercent + 5) {
    return 'above-benchmark'
  }
  if (percentage >= passBenchmarkPercent - 5) {
    return 'near-benchmark'
  }
  return 'below-benchmark'
}

export function formatSeconds(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(safeSeconds / 3600)
  const minutes = Math.floor((safeSeconds % 3600) / 60)
  const seconds = safeSeconds % 60

  const pad = (n: number) => n.toString().padStart(2, '0')

  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
  }
  return `${pad(minutes)}:${pad(seconds)}`
}

export function isValidActiveRun(value: unknown): value is ActiveExamRun {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.profileId === 'string' &&
    typeof candidate.profileVersion === 'number' &&
    (candidate.status === 'in-progress' || candidate.status === 'completed' || candidate.status === 'abandoned') &&
    typeof candidate.startedAt === 'string' &&
    typeof candidate.lastSavedAt === 'string' &&
    typeof candidate.currentSectionIndex === 'number' &&
    typeof candidate.overallRemainingSeconds === 'number' &&
    typeof candidate.sectionRemainingSeconds === 'object' &&
    candidate.sectionRemainingSeconds !== null &&
    typeof candidate.answers === 'object' &&
    candidate.answers !== null
  )
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/** Checks the fields the exam runner, catalog and evaluator read, so a damaged snapshot falls back instead of crashing. */
function isUsableProfileSnapshot(run: ActiveExamRun, snapshot: unknown): snapshot is ExamProfile {
  if (!isObject(snapshot)) return false
  const aids = snapshot.allowedAids
  const sections = snapshot.sections
  return snapshot.id === run.profileId && snapshot.version === run.profileVersion
    && isText(snapshot.title) && isText(snapshot.rubricVersion) && isText(snapshot.sourceLanguage) && isText(snapshot.targetLanguage)
    && isCount(snapshot.totalDurationMinutes) && isCount(snapshot.maxTotalPoints) && isCount(snapshot.passBenchmarkPoints)
    && isObject(aids) && typeof aids.paperDictionaryAllowed === 'boolean' && isText(aids.notes)
    && Array.isArray(sections) && sections.length > 0 && sections.every(section => isObject(section)
      && isText(section.id) && isText(section.title) && isText(section.direction) && isCount(section.timeLimitMinutes) && isCount(section.maxPoints)
      && Array.isArray(section.passages) && section.passages.length > 0 && section.passages.every(passage => isObject(passage)
        && isText(passage.id) && isText(passage.title) && isText(passage.sourceText) && isText(passage.targetLanguage)))
}

/**
 * The profile a saved run can be resumed with: the snapshot it was started with, or for runs saved before snapshots
 * existed, the installed profile if its version still matches. Undefined means the run cannot be resumed safely.
 */
export function resolveRunProfile(run: ActiveExamRun, installed: readonly ExamProfile[]): ExamProfile | undefined {
  if (isUsableProfileSnapshot(run, run.profileSnapshot)) return run.profileSnapshot
  return installed.find(profile => profile.id === run.profileId && profile.version === run.profileVersion)
}

/**
 * When a run's remaining-time fields were last accurate. Runs saved before clockAnchorAt existed, and runs whose
 * counters an older app version changed without moving the anchor, use lastSavedAt as before.
 */
export function examClockAnchorMs(run: ActiveExamRun): number {
  const anchor = Date.parse(run.clockAnchorAt ?? '')
  return Number.isFinite(anchor) && run.clockAnchorRemainingSeconds === run.overallRemainingSeconds ? anchor : Date.parse(run.lastSavedAt)
}

/** Records the run's current clock anchor explicitly, so later saves that move lastSavedAt cannot move it. */
export function withExplicitClockAnchor(run: ActiveExamRun, fallbackMs = Date.now()): ActiveExamRun {
  const anchorMs = examClockAnchorMs(run)
  const at = Number.isFinite(anchorMs) ? anchorMs : fallbackMs
  if (run.clockAnchorAt === new Date(at).toISOString() && run.clockAnchorRemainingSeconds === run.overallRemainingSeconds) return run
  return { ...run, clockAnchorAt: new Date(at).toISOString(), clockAnchorRemainingSeconds: run.overallRemainingSeconds }
}

/** Ends a paused submission. The clock was stopped while paused, so it restarts from now; no paused time is charged. */
export function resumeClockAfterPause(run: ActiveExamRun, nowMs = Date.now()): ActiveExamRun {
  const now = new Date(nowMs).toISOString()
  return { ...run, evaluationPausedAt: undefined, lastSavedAt: now, clockAnchorAt: now, clockAnchorRemainingSeconds: run.overallRemainingSeconds }
}

export function getElapsedTimerTick(anchorMs: number, nowMs: number): { elapsedSeconds: number; nextAnchorMs: number } {
  const elapsedSeconds = Math.floor(Math.max(0, nowMs - anchorMs) / 1000)
  return {
    elapsedSeconds,
    nextAnchorMs: anchorMs + elapsedSeconds * 1000,
  }
}
