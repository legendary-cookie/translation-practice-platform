import { AccessibleModal } from '../../components/AccessibleModal'
import { t } from '../../i18n'
import { useNativeBack } from '../../native/lifecycle'
import { useEffect, useRef, useState } from 'react'
import type { ActiveExamRun, ExamProfile } from '../../domain/types'
import {
  advanceSection,
  createActiveExamRun,
  decrementTimers,
  advanceSectionAndForfeitTime,
  getElapsedTimerTick,
  isLastSection,
  examClockAnchorMs,
  resumeClockAfterPause,
} from '../../domain/exam'
import { database } from '../../storage/database'
import { reconcilePersistedRun } from './persisted-run-reconciliation'
import { requestExamSectionTransition } from './section-transition'
import { ExamHeader } from './ExamHeader'
import { ExamSectionWorkspace } from './ExamSectionWorkspace'
import './exam.css'

export type ExamRunnerProps = {
  profile: ExamProfile
  initialRun?: ActiveExamRun
  onSubmitRun: (run: ActiveExamRun, withAI?: boolean) => void | Promise<void>
  onCancel: (savedRun: ActiveExamRun) => void
  onPersistenceError?: (message: string) => void
  isEvaluationPaused?: boolean
  isEditorLeaseLost?: boolean
}

async function saveAndSubmitRun(
  run: ActiveExamRun,
  onSubmitRun: ExamRunnerProps['onSubmitRun'],
  onPersistenceError?: ExamRunnerProps['onPersistenceError'],
): Promise<void> {
  let persistenceError: unknown
  try {
    await database.saveExamRun(run)
  } catch (error) {
    persistenceError = error
  }

  try {
    await onSubmitRun(run)
  } finally {
    if (persistenceError) {
      const reason = persistenceError instanceof Error && persistenceError.message
        ? ` (${persistenceError.message})`
        : ''
      const message = `The final exam state could not be saved locally${reason} The in-memory attempt was submitted, but it may not be recoverable if this page closes.`
      console.error('Final exam run persistence failed before submission.', persistenceError)
      onPersistenceError?.(message)
    }
  }
}

export function ExamRunner({
  profile,
  initialRun,
  onSubmitRun,
  onCancel,
  onPersistenceError,
  isEvaluationPaused = false,
  isEditorLeaseLost = false,
}: ExamRunnerProps) {
  const [withAI, setWithAI] = useState(false)
  const [run, setRun] = useState<ActiveExamRun>(() => initialRun ? reconcilePersistedRun(initialRun, profile) : createActiveExamRun(profile))
  const [showAidsModal, setShowAidsModal] = useState(false)
  const [showSubmitModal, setShowSubmitModal] = useState(false)
  const [sectionExpiredAlert, setSectionExpiredAlert] = useState<string | undefined>()
  const [hasLostEditorLease, setHasLostEditorLease] = useState(false)

  const runRef = useRef<ActiveExamRun>(run)
  runRef.current = run

  const isDirtyRef = useRef(false)
  const lastTickTime = useRef(Date.now())
  const timerIntervalRef = useRef<number | undefined>(undefined)
  const startTimerRef = useRef<(() => void) | undefined>(undefined)
  const submissionStartedRef = useRef(false)
  const exitInProgressRef = useRef(false)
  const reportedPersistenceFailuresRef = useRef(new Set<string>())
  const onSubmitRunRef = useRef(onSubmitRun)
  const onPersistenceErrorRef = useRef(onPersistenceError)
  const isEvaluationPausedRef = useRef(isEvaluationPaused)
  onSubmitRunRef.current = run => onSubmitRun(run, withAI)
  onPersistenceErrorRef.current = onPersistenceError
  isEvaluationPausedRef.current = isEvaluationPaused

  const reportPersistenceError = (operation: string, error: unknown) => {
    const reason = error instanceof Error && error.message ? ` (${error.message})` : ''
    const message = `${operation} could not be saved locally${reason} Your current in-memory exam remains open, but it may not be recoverable if this page closes.`
    console.error(`${operation} persistence failed.`, error)
    if (error instanceof Error && /ExamRunEditorLeaseLostError|ExamRunEditorRevisionError|ExamRunDiscardedError|ExamRunCompletedError/.test(error.name)) {
      setHasLostEditorLease(true)
    }
    if (!reportedPersistenceFailuresRef.current.has(operation)) {
      reportedPersistenceFailuresRef.current.add(operation)
      onPersistenceErrorRef.current?.(message)
    }
  }

  const stopTimer = () => {
    if (timerIntervalRef.current !== undefined) {
      window.clearInterval(timerIntervalRef.current)
      timerIntervalRef.current = undefined
    }
  }

  // Initial persist if brand new run
  useEffect(() => {
    void database.saveExamRun(runRef.current).catch((error) => {
      reportPersistenceError('The initial exam state', error)
    })
  }, [])

  // Window beforeunload warning
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue =
        'You have an active exam in progress. Changes that were not successfully saved locally may not be recoverable. Leaving may interrupt your timing.'
      return event.returnValue
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [])

  useEffect(() => {
    const persistLatestRun = (operation: string) => {
      const runToSave = runRef.current
      try {
        database.stageExamRunRecoverySync(runToSave)
      } catch (error) {
        reportPersistenceError('The synchronous exam recovery checkpoint', error)
      }
      void database.saveExamRun(runToSave).then(() => {
        if (runRef.current === runToSave) {
          isDirtyRef.current = false
        }
      }).catch((error) => reportPersistenceError(operation, error))
    }
    const handlePageHide = () => persistLatestRun('The page-exit exam save')
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        persistLatestRun('The background exam save')
      }
    }
    window.addEventListener('pagehide', handlePageHide)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.removeEventListener('pagehide', handlePageHide)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [])

  // Timer loop with wall-clock diffing
  useEffect(() => {
    const tick = () => {
      if (isEvaluationPausedRef.current || runRef.current.evaluationPausedAt) {
        lastTickTime.current = Date.now()
        return
      }
      if (runRef.current.overallRemainingSeconds <= 0 && runRef.current.submissionAttemptedAt) {
        stopTimer()
        return
      }

      const now = Date.now()
      const { elapsedSeconds, nextAnchorMs } = getElapsedTimerTick(lastTickTime.current, now)

      if (elapsedSeconds >= 1) {
        lastTickTime.current = nextAnchorMs

        const { run: updatedRun, sectionExpired, overallExpired } = decrementTimers(
          runRef.current,
          profile,
          elapsedSeconds,
          nextAnchorMs,
        )
        let nextRun = updatedRun
        let advancedSection = false

        if (sectionExpired && !overallExpired) {
          while (!isLastSection(nextRun, profile)) {
            const sectionId = profile.sections[nextRun.currentSectionIndex]?.id
            if (!sectionId || (nextRun.sectionRemainingSeconds[sectionId] ?? 0) > 0) {
              break
            }
            nextRun = advanceSection(nextRun, profile)
            advancedSection = true
          }
        }

        const shouldAutoSubmit = overallExpired && !submissionStartedRef.current && !nextRun.submissionAttemptedAt
        const submissionRun = shouldAutoSubmit
          ? { ...nextRun, revision: Math.max(0, nextRun.revision ?? 0) + 1, submissionAttemptedAt: new Date().toISOString() }
          : nextRun

        runRef.current = submissionRun
        setRun(submissionRun)
        isDirtyRef.current = !shouldAutoSubmit

        if (advancedSection) {
          setSectionExpiredAlert(
            `Time for Section ${updatedRun.currentSectionIndex + 1} has expired. The exam advanced to the next section.`,
          )
        }

        if (shouldAutoSubmit) {
          submissionStartedRef.current = true
          isDirtyRef.current = false
          stopTimer()
          try {
            database.stageExamRunRecoverySync(submissionRun)
          } catch (error) {
            reportPersistenceError('The synchronous final exam recovery checkpoint', error)
          }
          void saveAndSubmitRun(submissionRun, onSubmitRunRef.current, onPersistenceErrorRef.current)
        }
      }
    }

    const startTimer = () => {
      if (timerIntervalRef.current !== undefined) return
      lastTickTime.current = clockStartMs(runRef.current)
      timerIntervalRef.current = window.setInterval(tick, 1000)
    }
    startTimerRef.current = startTimer
    startTimer()

    return () => {
      if (timerIntervalRef.current !== undefined) {
        window.clearInterval(timerIntervalRef.current)
        timerIntervalRef.current = undefined
      }
      if (startTimerRef.current === startTimer) startTimerRef.current = undefined
    }
  }, [profile])

  // Periodic auto-save every 3 seconds if dirty
  useEffect(() => {
    const autoSaveInterval = setInterval(() => {
      if (isDirtyRef.current) {
        isDirtyRef.current = false
        const runToSave = runRef.current
        void database.saveExamRun(runToSave).catch((error) => {
          isDirtyRef.current = true
          reportPersistenceError('The periodic exam autosave', error)
        })
      }
    }, 3000)

    return () => {
      clearInterval(autoSaveInterval)
    }
  }, [])

  const currentSection = profile.sections[run.currentSectionIndex] ?? profile.sections[0]
  const currentSectionAnswers = run.answers[currentSection.id] ?? {}
  const currentSectionSeconds = run.sectionRemainingSeconds[currentSection.id] ?? 0
  const isEditorReadOnly = hasLostEditorLease || isEditorLeaseLost
  const isCurrentSectionLocked = submissionStartedRef.current || isEditorReadOnly || Boolean(run.evaluationPausedAt) || currentSectionSeconds <= 0 || run.overallRemainingSeconds <= 0

  const handleAnswerChange = (passageId: string, text: string) => {
    if (submissionStartedRef.current) {
      return
    }
    const currentRun = runRef.current
    const section = profile.sections[currentRun.currentSectionIndex] ?? currentSection
    const updatedRun: ActiveExamRun = {
      ...currentRun,
      revision: Math.max(0, currentRun.revision ?? 0) + 1,
      answers: {
        ...currentRun.answers,
        [section.id]: {
          ...(currentRun.answers[section.id] ?? {}),
          [passageId]: text,
        },
      },
      lastSavedAt: new Date().toISOString(),
    }
    runRef.current = updatedRun
    isDirtyRef.current = true
    try {
      database.stageExamRunRecoverySync(updatedRun)
    } catch (error) {
      reportPersistenceError('The synchronous exam recovery checkpoint', error)
    }
    setRun(updatedRun)
  }

  const handleAnswerBlur = () => {
    if (submissionStartedRef.current) {
      return
    }
    const runToSave = runRef.current
    isDirtyRef.current = true
    try {
      database.stageExamRunRecoverySync(runToSave)
    } catch (error) {
      reportPersistenceError('The synchronous exam recovery checkpoint', error)
    }
    void database.saveExamRun(runToSave).then(() => {
      if (runRef.current === runToSave) {
        isDirtyRef.current = false
      }
    }).catch((error) => {
      isDirtyRef.current = true
      reportPersistenceError('The answer-blur exam save', error)
    })
  }

  const handleNextSection = () => {
    const currentRun = runRef.current
    requestExamSectionTransition({
      isEditorReadOnly: hasLostEditorLease || isEditorLeaseLost,
      submissionStarted: submissionStartedRef.current,
      isLastSection: isLastSection(currentRun, profile),
      requestSubmitConfirmation: () => setShowSubmitModal(true),
      advance: () => {
        const nextRun = advanceSectionAndForfeitTime(currentRun, profile)
        runRef.current = nextRun
        isDirtyRef.current = true
        try {
          database.stageExamRunRecoverySync(nextRun)
        } catch (error) {
          reportPersistenceError('The synchronous section-change recovery checkpoint', error)
        }
        setRun(nextRun)
        void database.saveExamRun(nextRun).catch((error) => {
          reportPersistenceError('The section-change exam save', error)
        })
      },
    })
  }

  const handleRequestSubmitConfirmation = () => {
    requestExamSectionTransition({
      isEditorReadOnly: hasLostEditorLease || isEditorLeaseLost,
      submissionStarted: submissionStartedRef.current,
      isLastSection: true,
      advance: () => undefined,
      requestSubmitConfirmation: () => setShowSubmitModal(true),
    })
  }

  const handleConfirmSubmit = () => {
    if (submissionStartedRef.current || exitInProgressRef.current || hasLostEditorLease || isEditorLeaseLost) {
      return
    }
    submissionStartedRef.current = true
    setShowSubmitModal(false)
    const currentRun = runRef.current
    const now = new Date().toISOString()
    const submissionRun = {
      ...currentRun,
      revision: Math.max(0, currentRun.revision ?? 0) + 1,
      lastSavedAt: now,
      evaluationPausedAt: now,
      ...(currentRun.overallRemainingSeconds <= 0 && !currentRun.submissionAttemptedAt
        ? { submissionAttemptedAt: now }
        : {}),
    }
    runRef.current = submissionRun
    setRun(submissionRun)
    isDirtyRef.current = false
    stopTimer()
    try {
      database.stageExamRunRecoverySync(submissionRun)
    } catch (error) {
      reportPersistenceError('The synchronous final exam recovery checkpoint', error)
    }
    void saveAndSubmitRun(submissionRun, onSubmitRunRef.current, onPersistenceErrorRef.current)
  }

  const handleSaveAndExit = async () => {
    if (submissionStartedRef.current || exitInProgressRef.current || hasLostEditorLease || isEditorLeaseLost) return
    exitInProgressRef.current = true
    submissionStartedRef.current = true
    stopTimer()
    const previousRun = runRef.current
    isDirtyRef.current = false
    // Leaving a paused submission must not charge the pause; an ordinary exit keeps the clock anchor as it is.
    const exitingRun = {
      ...(previousRun.evaluationPausedAt ? resumeClockAfterPause(previousRun) : { ...previousRun, lastSavedAt: new Date().toISOString() }),
      revision: Math.max(0, previousRun.revision ?? 0) + 1,
    }
    runRef.current = exitingRun
    setRun(exitingRun)
    try {
      database.stageExamRunRecoverySync(exitingRun)
      const releasedRun = await database.releaseExamRunEditor(exitingRun)
      onCancel(releasedRun)
    } catch (error) {
      const resumedRun = {
        ...previousRun,
        revision: Math.max(previousRun.revision ?? 0, exitingRun.revision ?? 0) + 1,
        lastSavedAt: new Date().toISOString(),
      }
      runRef.current = resumedRun
      setRun(resumedRun)
      submissionStartedRef.current = false
      exitInProgressRef.current = false
      lastTickTime.current = clockStartMs(resumedRun)
      isDirtyRef.current = true
      startTimerRef.current?.()
      reportPersistenceError('The save-and-exit exam state', error)
    }
  }

  useNativeBack(() => {
    if (showAidsModal) setShowAidsModal(false)
    else if (showSubmitModal) setShowSubmitModal(false)
    else if (sectionExpiredAlert) setSectionExpiredAlert(undefined)
    else void handleSaveAndExit()
  })

  // Count answered passages
  let totalPassages = 0
  let answeredPassages = 0
  for (const section of profile.sections) {
    for (const passage of section.passages) {
      totalPassages += 1
      if ((run.answers[section.id]?.[passage.id] ?? '').trim().length > 0) {
        answeredPassages += 1
      }
    }
  }

  return (
    <div className="exam-runner">
      <ExamHeader
        title={profile.title}
        sectionTitle={currentSection.title}
        sectionIndex={run.currentSectionIndex}
        totalSections={profile.sections.length}
        overallSeconds={run.overallRemainingSeconds}
        sectionSeconds={currentSectionSeconds}
        aidPolicy={profile.allowedAids}
        isProvisional={profile.status === 'provisional_draft'}
        onOpenAidsModal={() => setShowAidsModal(true)}
        onSubmitEarly={handleRequestSubmitConfirmation}
        onExit={() => void handleSaveAndExit()}
      />

      <ExamSectionWorkspace
        section={currentSection}
        answers={currentSectionAnswers}
        onAnswerChange={handleAnswerChange}
        onAnswerBlur={handleAnswerBlur}
        onNextSection={handleNextSection}
        isLastSection={isLastSection(run, profile)}
        isLocked={isCurrentSectionLocked}
        isEditorReadOnly={isEditorReadOnly}
        unusedSectionSeconds={currentSectionSeconds}
      />

      {/* Allowed Aids Policy Modal */}
      {showAidsModal && (
        <AccessibleModal open labelledBy="aids-heading" onCancel={() => setShowAidsModal(false)}>
          <div>
            <h3 id="aids-heading" className="exam-modal__title">{t("Permitted Aids & Policy")}</h3>
            <div className="exam-modal__body">
              <p>
                <strong>{t("Paper Dictionaries: ")}</strong>
                {profile.allowedAids.paperDictionaryAllowed
                  ? t("Permitted (up to 2 printed bilingual general dictionaries in real CATTI exam).")
                  : t("Strictly Prohibited (Closed-book exam).")}
              </p>
              <p>
                <strong>{t("Online & Electronic Aids: ")}</strong>{t("Strictly prohibited. All machine translation, browser lookups, electronic dictionaries, and mobile phones are banned.")}</p>
              <p>{profile.allowedAids.notes}</p>
            </div>
            <div className="exam-modal__actions">
              <button
                className="button button--primary"
                type="button"
                onClick={() => setShowAidsModal(false)}
              >{t("Close")}</button>
            </div>
          </div>
        </AccessibleModal>
      )}

      {/* Early / Final Submit Confirmation Modal */}
      {showSubmitModal && (
        <AccessibleModal open labelledBy="submit-heading" onCancel={() => setShowSubmitModal(false)}>
          <div>
            <h3 id="submit-heading" className="exam-modal__title">{t("Submit Examination?")}</h3>
            <div className="exam-modal__body">
              <p>{t("You have completed ")}<strong>{answeredPassages}</strong>{t(" of ")}<strong>{totalPassages}</strong>{t(" passages across all sections.")}</p>
              <p>{t('Submit to see offline checks and paragraph references. AI feedback is optional.')}</p>
              {answeredPassages < totalPassages && (
                <p style={{ color: 'var(--warning-ink)', fontWeight: 600 }}>{t('Unanswered passages will appear as missing translations.')}</p>
              )}
            </div>
            <label><input type="checkbox" checked={withAI} onChange={event => setWithAI(event.target.checked)} />{t('Add optional AI feedback')}</label>
            <div className="exam-modal__actions">
              <button
                className="button button--quiet"
                type="button"
                onClick={() => setShowSubmitModal(false)}
              >{t("Return to Exam")}</button>
              <button
                className="button button--primary"
                type="button"
                onClick={handleConfirmSubmit}
              >{t("Yes, Submit Now →")}</button>
            </div>
          </div>
        </AccessibleModal>
      )}

      {/* Section Expired Alert Modal */}
      {sectionExpiredAlert && (
        <AccessibleModal open labelledBy="expired-heading" onCancel={() => setSectionExpiredAlert(undefined)}>
          <div>
            <h3 id="expired-heading" className="exam-modal__title">{t("Section Time Expired")}</h3>
            <div className="exam-modal__body">
              <p>{sectionExpiredAlert}</p>
            </div>
            <div className="exam-modal__actions">
              <button
                className="button button--primary"
                type="button"
                onClick={() => setSectionExpiredAlert(undefined)}
              >{t("Continue →")}</button>
            </div>
          </div>
        </AccessibleModal>
      )}
    </div>
  )
}

/** Where the live timer starts counting: the run's clock anchor, so a resume or restart neither drops nor repeats seconds. */
function clockStartMs(run: ActiveExamRun, nowMs = Date.now()): number {
  const anchorMs = examClockAnchorMs(run)
  return Number.isFinite(anchorMs) && anchorMs <= nowMs ? anchorMs : nowMs
}
