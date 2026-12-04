const test = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { createActiveExamRun, resolveRunProfile } = require('../src/domain/exam.ts')
const { DEFAULT_EXAM_PROFILES } = require('../src/data/exam-profiles.ts')
const { ExamCatalog } = require('../src/features/exam/ExamCatalog.tsx')
const { editorLeaseKey, reconcileExamRunRecoverySnapshot, writeExamRunRecoveryCheckpointSynchronously } = require('../src/storage/exam-run-editor.ts')

const profile = DEFAULT_EXAM_PROFILES[0]
const upgraded = { ...profile, version: profile.version + 1, title: 'Upgraded profile' }
const legacyRun = () => { const { profileSnapshot, ...run } = createActiveExamRun(profile); return run }

test('new runs carry a snapshot of the profile they started with', () => {
  const run = createActiveExamRun(profile)
  assert.deepEqual(run.profileSnapshot, profile)
  assert.notEqual(run.profileSnapshot, profile)
})

test('a run resumes with its own snapshot after the installed profile is upgraded or retired', () => {
  const run = createActiveExamRun(profile)
  assert.equal(resolveRunProfile(run, [upgraded]).version, profile.version)
  assert.equal(resolveRunProfile(run, []).id, profile.id)
})

test('a run saved before snapshots resumes only while its version is still installed', () => {
  assert.equal(resolveRunProfile(legacyRun(), [profile]), profile)
  assert.equal(resolveRunProfile(legacyRun(), [upgraded]), undefined)
  assert.equal(resolveRunProfile(legacyRun(), []), undefined)
})

test('a damaged or mismatched snapshot is not trusted', () => {
  const run = createActiveExamRun(profile)
  assert.equal(resolveRunProfile({ ...run, profileSnapshot: { id: profile.id, version: profile.version } }, [upgraded]), undefined)
  assert.equal(resolveRunProfile({ ...run, profileSnapshot: { ...profile, id: 'other' } }, [profile]), profile)
})

const catalog = (activeRun, profiles) => renderToStaticMarkup(React.createElement(ExamCatalog, {
  profiles, activeRun, examEditingAvailable: true, onSelectProfile() {}, onResumeRun() {}, onDiscardRun() {},
}))
function resumeButton(html) {
  const button = /<button[^>]*>Resume Exam \(/.exec(html)?.[0]
  assert.ok(button, 'the Resume button is rendered')
  return button
}
/** A run of a profile version that is neither installed nor bundled, saved before snapshots existed. */
const retiredLegacyRun = () => { const { profileSnapshot, ...run } = createActiveExamRun({ ...profile, version: profile.version - 1 }); return run }

test('the catalog shows an unresumable attempt read-only with its answers', () => {
  const run = retiredLegacyRun()
  const sectionId = profile.sections[0].id, passageId = profile.sections[0].passages[0].id
  run.answers[sectionId][passageId] = 'My saved draft translation.'
  const html = catalog(run, [profile])
  assert.match(resumeButton(html), /disabled/)
  assert.match(html, /cannot be resumed/)
  assert.match(html, /<textarea readOnly=""[^>]*>My saved draft translation\.<\/textarea>/)
})

test('the catalog resumes a snapshotted attempt normally after an upgrade', () => {
  const html = catalog(createActiveExamRun(profile), [upgraded])
  assert.doesNotMatch(resumeButton(html), /disabled/)
  assert.doesNotMatch(html, /cannot be resumed/)
})

test('the catalog resumes a legacy attempt whose version is still bundled, as the resume handler does', () => {
  const html = catalog(legacyRun(), [upgraded])
  assert.doesNotMatch(resumeButton(html), /disabled/)
  assert.doesNotMatch(html, /cannot be resumed/)
})

test('a snapshot missing fields the runner reads falls back to the installed profile', () => {
  const run = createActiveExamRun(profile)
  const [section, ...rest] = profile.sections
  const nullPassage = { ...profile, sections: [{ ...section, passages: [null] }, ...rest] }
  const { allowedAids, ...noAids } = profile
  for (const damaged of [nullPassage, noAids]) {
    assert.equal(resolveRunProfile({ ...run, profileSnapshot: damaged }, [profile]), profile)
    assert.equal(resolveRunProfile({ ...run, profileSnapshot: damaged }, [upgraded]), undefined)
  }
})

test('the recovery journal leaves out the profile snapshot and a merge restores it', () => {
  const values = new Map()
  const storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: (k) => values.delete(k) }
  const run = { ...createActiveExamRun(profile), editorToken: 'tab-a', editorLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(), revision: 3 }
  storage.setItem(editorLeaseKey(run.id), JSON.stringify({ editorToken: 'tab-a', expiresAt: run.editorLeaseExpiresAt }))
  const key = writeExamRunRecoveryCheckpointSynchronously({ ...run, revision: 4 }, { storage, isDataEpochCurrent: () => true })
  const journaled = JSON.parse(values.get(key))
  assert.equal(journaled.profileSnapshot, undefined)
  const merged = reconcileExamRunRecoverySnapshot(run, [journaled])
  assert.equal(merged.revision, 4)
  assert.deepEqual(merged.profileSnapshot, profile)
})
