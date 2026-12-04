const test = require('node:test')
const assert = require('node:assert/strict')
const { createActiveExamRun, decrementTimers, examClockAnchorMs } = require('../src/domain/exam.ts')
const { DEFAULT_EXAM_PROFILES } = require('../src/data/exam-profiles.ts')
const { reconcilePersistedRun } = require('../src/features/exam/persisted-run-reconciliation.ts')

const profile = DEFAULT_EXAM_PROFILES[0]
const T0 = Date.parse('2026-12-04T10:00:00.000Z')
const iso = (ms) => new Date(ms).toISOString()

function runAt(anchorMs, lastSavedMs, remaining = 3000) {
  const run = createActiveExamRun(profile)
  const sectionId = profile.sections[0].id
  return { ...run, overallRemainingSeconds: remaining, sectionRemainingSeconds: { ...run.sectionRemainingSeconds, [sectionId]: remaining },
    clockAnchorAt: iso(anchorMs), lastSavedAt: iso(lastSavedMs) }
}

test('saving answers after the last tick does not give back time on reload', () => {
  // The clock last ticked at T0; answers were then saved for 50 s without a tick (e.g. the tab was frozen mid-typing).
  const reloaded = reconcilePersistedRun(runAt(T0, T0 + 50_000), profile, T0 + 60_000)
  assert.equal(reloaded.overallRemainingSeconds, 3000 - 60)
  assert.equal(reloaded.sectionRemainingSeconds[profile.sections[0].id], 3000 - 60)
  assert.equal(reloaded.clockAnchorAt, iso(T0 + 60_000))
})

test('runs saved before the clock anchor existed fall back to lastSavedAt', () => {
  const { clockAnchorAt, ...legacy } = runAt(T0, T0 + 50_000)
  assert.equal(examClockAnchorMs(legacy), T0 + 50_000)
  assert.equal(reconcilePersistedRun(legacy, profile, T0 + 60_000).overallRemainingSeconds, 3000 - 10)
})

test('reconciling twice does not count the same seconds twice', () => {
  const once = reconcilePersistedRun(runAt(T0, T0), profile, T0 + 10_500)
  const twice = reconcilePersistedRun(once, profile, T0 + 10_900)
  assert.equal(twice.overallRemainingSeconds, 3000 - 10)
})

test('the clock tick records the instant its values are accurate for', () => {
  const { run } = decrementTimers(runAt(T0, T0), profile, 3, T0 + 3000)
  assert.equal(run.clockAnchorAt, iso(T0 + 3000))
  assert.equal(run.overallRemainingSeconds, 2997)
})

test('a paused run is not charged on reload', () => {
  const paused = { ...runAt(T0, T0), evaluationPausedAt: iso(T0) }
  assert.equal(reconcilePersistedRun(paused, profile, T0 + 600_000).overallRemainingSeconds, 3000)
})

test('new runs start with a clock anchor', () => {
  const run = createActiveExamRun(profile)
  assert.equal(run.clockAnchorAt, run.startedAt)
})
