const test = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { createActiveExamRun, resolveRunProfile } = require('../src/domain/exam.ts')
const { DEFAULT_EXAM_PROFILES } = require('../src/data/exam-profiles.ts')
const { ExamCatalog } = require('../src/features/exam/ExamCatalog.tsx')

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
const resumeButton = (html) => /<button[^>]*>Resume Exam \(/.exec(html)?.[0] ?? ''

test('the catalog shows an unresumable attempt read-only with its answers', () => {
  const run = legacyRun()
  const sectionId = profile.sections[0].id, passageId = profile.sections[0].passages[0].id
  run.answers[sectionId][passageId] = 'My saved draft translation.'
  const html = catalog(run, [upgraded])
  assert.match(resumeButton(html), /disabled/)
  assert.match(html, /cannot be resumed/)
  assert.match(html, /<textarea readOnly=""[^>]*>My saved draft translation\.<\/textarea>/)
})

test('the catalog resumes a snapshotted attempt normally after an upgrade', () => {
  const html = catalog(createActiveExamRun(profile), [upgraded])
  assert.doesNotMatch(resumeButton(html), /disabled/)
  assert.doesNotMatch(html, /cannot be resumed/)
})
