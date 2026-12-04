const test = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { checkTranslation, containsTerm } = require('../src/domain/offline-check.ts')
const { sessionOverallScore, validateFeedback, weightedOverallScore } = require('../src/domain/scoring.ts')
const { Dashboard } = require('../src/features/dashboard/Dashboard.tsx')

// Key terms: accepted strings are stems, so they may run into a longer word but must start a word.
test('a key term must start at a word boundary', () => {
  assert.equal(containsTerm('Cooperating regions shared costs.', 'operating'), false)
  assert.equal(containsTerm('Suburbanisation slowed.', 'urbani'), false)
  assert.equal(containsTerm('Urbanization accelerated.', 'urbani'), true)
  assert.equal(containsTerm('Lines in operation reached 45,000 km.', 'in operation'), true)
  assert.equal(containsTerm('Межсезонье было тёплым.', 'сезон'), false)
  assert.equal(containsTerm('Двадцать четыре сезона года.', 'сезон'), true)
})
test('key terms treat hyphens and spaces alike, and ё as е', () => {
  assert.equal(containsTerm('A high speed rail line.', 'high-speed rail'), true)
  assert.equal(containsTerm('The bike-sharing scheme.', 'bike sharing'), true)
  assert.equal(containsTerm('Общая протяженность сети.', 'протяжённост'), true)
})
test('the boundary check reads whole code points and combining marks', () => {
  assert.equal(containsTerm('İurbanization', 'urbani'), false)
  assert.equal(containsTerm(String.fromCodePoint(0x104A0) + 'urbanization', 'urbani'), false)
  assert.equal(containsTerm('Gross urbanization', 'urbani'), true)
})
test('Greek final sigma matches a stem that continues the word', () => {
  assert.equal(containsTerm('ΚΟΣΜΟΣ', 'ΚΟΣ'), true)
})
test('Chinese key terms still match inside running text', () => {
  assert.equal(containsTerm('博物馆采用3D扫描技术。', '3d'), true)
  assert.equal(containsTerm('城市热岛效应明显。', '热岛'), true)
})
test('the offline check uses boundary-aware key terms', () => {
  const r = checkTranslation({ sourceLanguage: 'zh', targetLanguage: 'en', paragraphs: [{ source: '营业里程', reference: 'in operation' }],
    keyTerms: [{ source: '营业里程', accepted: ['operating'] }], translation: 'Cooperating lines.' })
  assert.equal(r.keyTerms[0].found, false)
  assert.equal(r.checks.keyTerms, false)
})

// Paragraph alignment: a skipped middle paragraph must not shift later comparisons.
const paragraphs = [
  { source: '第一段。', reference: 'Water resources per person are scarce in northern China.' },
  { source: '第二段。', reference: 'Urbanisation has raised demand for household and industrial water.' },
  { source: '第三段。', reference: 'Cities now reuse reclaimed water and repair leaking pipes.' },
]
test('a missing middle paragraph is reported as missing and later rows stay aligned', () => {
  const translation = 'Water resources per person are scarce in northern China.\n\nCities now reuse reclaimed water and repair leaking pipes.'
  const r = checkTranslation({ sourceLanguage: 'zh', targetLanguage: 'en', paragraphs, keyTerms: [], translation })
  assert.deepEqual(r.paragraphAlignment.missingIndexes, [2])
  assert.equal(r.paragraphAlignment.passed, false)
  assert.equal(r.paragraphs.length, 3)
  assert.equal(r.paragraphs[1].translation, '')
  assert.equal(r.paragraphs[2].source, '第三段。')
  assert.equal(r.paragraphs[2].translation, 'Cities now reuse reclaimed water and repair leaking pipes.')
  assert.equal(r.paragraphs[2].similarity, 100)
})
test('an extra translated paragraph gets its own row without shifting the rest', () => {
  const translation = [paragraphs[0].reference, 'A note the source does not contain at all, xyz.', paragraphs[1].reference, paragraphs[2].reference].join('\n\n')
  const r = checkTranslation({ sourceLanguage: 'zh', targetLanguage: 'en', paragraphs, keyTerms: [], translation })
  assert.deepEqual(r.paragraphAlignment.missingIndexes, [])
  assert.equal(r.paragraphs.length, 4)
  assert.equal(r.paragraphs[1].source, '')
  assert.deepEqual(r.paragraphs.filter(row => row.source).map(row => row.similarity), [100, 100, 100])
})
test('with no better evidence, a short translation keeps the original order and reports the gap at the end', () => {
  const r = checkTranslation({ sourceLanguage: 'zh', targetLanguage: 'en', paragraphs, keyTerms: [], translation: 'qqq\n\nzzz' })
  assert.deepEqual(r.paragraphAlignment.missingIndexes, [3])
})
test('equal paragraph counts still reveal an omission plus an addition', () => {
  const refs = ['aaa', 'bbb', 'ccc', 'ddd'].map(reference => ({ source: reference, reference }))
  const r = checkTranslation({ sourceLanguage: 'zh', targetLanguage: 'en', paragraphs: refs, keyTerms: [], translation: ['aaa', 'ccc', 'ddd', 'xxx'].join('\n\n') })
  assert.deepEqual(r.paragraphAlignment.missingIndexes, [2])
  assert.equal(r.paragraphAlignment.passed, false)
  assert.equal(r.checks.paragraphs, false)
})
test('equally good alignments keep the original order', () => {
  const refs = ['aababb', 'baaabb', 'baaaaa'].map(reference => ({ source: reference, reference }))
  const r = checkTranslation({ sourceLanguage: 'zh', targetLanguage: 'en', paragraphs: refs, keyTerms: [], translation: ['aaabb', 'abbbb'].join('\n\n') })
  assert.deepEqual(r.paragraphAlignment.missingIndexes, [3])
})
test('rough similarity is informational: zero similarity does not fail any check', () => {
  const r = checkTranslation({ sourceLanguage: 'zh', targetLanguage: 'en', paragraphs: [{ source: '甲', reference: 'abc' }], keyTerms: [], translation: 'xyz' })
  assert.equal(r.similarity, 0)
  assert.deepEqual(r.checks, { paragraphs: true, numbers: true, keyTerms: true, length: true })
})

// Overall score: meaning transfer dominates.
const all = (score) => ({ accuracy: score, terminology: score, grammar: score, fluency: score, taskStyle: score })
test('polished wording cannot lift a translation whose meaning is wrong', () => {
  assert.equal(weightedOverallScore({ ...all(100), accuracy: 0 }), 25)
  assert.equal(weightedOverallScore({ ...all(100), accuracy: 50 }), 75)
  assert.equal(weightedOverallScore(all(80)), 80)
  assert.equal(weightedOverallScore({ ...all(60), accuracy: 90 }), 72)
})
test('each dimension carries its own weight', () => {
  // Raising one dimension by 20 points moves the total by 20 × its weight (accuracy kept high so the cap stays off).
  const base = { ...all(50), accuracy: 100 }
  assert.equal(weightedOverallScore(base), 70)
  assert.equal(weightedOverallScore({ ...base, terminology: 70 }), 74)
  assert.equal(weightedOverallScore({ ...base, grammar: 70 }), 73)
  assert.equal(weightedOverallScore({ ...base, fluency: 70 }), 73)
  assert.equal(weightedOverallScore({ ...base, taskStyle: 70 }), 72)
})
test('exact halves round up', () => {
  assert.equal(weightedOverallScore({ accuracy: 55, terminology: 55, grammar: 56, fluency: 58, taskStyle: 64 }), 57)
})
test('saved sessions are shown on the current scale, falling back to the stored total', () => {
  assert.equal(sessionOverallScore({ overallScore: 80, dimensions: { ...all(100), accuracy: 0 } }), 25)
  assert.equal(sessionOverallScore({ overallScore: 64, dimensions: { accuracy: 70 } }), 64)
})
test('validated feedback reports the weighted overall score', () => {
  const feedback = validateFeedback({ summary: 'Readable but the meaning is wrong.', overallScore: 80, dimensions: { ...all(100), accuracy: 0 },
    strengths: [], issues: [], alternatives: [], uncertainty: 'None.' }, { sourceText: '源文', learnerAnswer: 'Answer' })
  assert.equal(feedback.overallScore, 25)
})

// Home: an offline-only mock has no grade, so it must not read as 0 / N.
const props = (evaluationKind) => ({ localProgress: { status: 'idle' }, recentSessions: [], onNavigate() {},
  recentExamResults: [{ examTitle: 'CATTI 3 mock', totalScore: 73, maxScore: 100, evaluationKind }] })
test('Home labels an offline-only mock instead of showing 0 / N', () => {
  const html = renderToStaticMarkup(React.createElement(Dashboard, props('offline')))
  assert.match(html, /Offline check/)
  assert.doesNotMatch(html, /\/ 100/)
  assert.match(html, /Completed mocks: 1/)
})
test('Home still shows the total for an AI-graded mock', () => {
  const html = renderToStaticMarkup(React.createElement(Dashboard, props('ai')))
  assert.match(html, /73 \/ 100/)
})
test('Home shows saved sessions on the current scoring scale', () => {
  const session = { id: 's', createdAt: '2026-12-01T00:00:00Z', exerciseId: 'e', mode: 'written', sourceLanguage: 'zh', targetLanguage: 'en', answer: 'a',
    elapsedSeconds: 1, feedback: { overallScore: 80, dimensions: { ...all(100), accuracy: 0 } } }
  const html = renderToStaticMarkup(React.createElement(Dashboard, { ...props('ai'), recentSessions: [session] }))
  assert.match(html, /25\/100/)
  assert.doesNotMatch(html, /80\/100/)
})
