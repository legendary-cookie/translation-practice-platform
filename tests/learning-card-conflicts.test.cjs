const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

function load(relative, stubs = {}) {
  const filename = path.resolve(__dirname, relative)
  const source = fs.readFileSync(filename, 'utf8').replaceAll('import.meta.env.DEV', 'false')
  const mod = new Module(filename, module)
  mod.filename = filename
  mod.paths = Module._nodeModulePaths(path.dirname(filename))
  const original = mod.require.bind(mod)
  mod.require = (id) => Object.hasOwn(stubs, id) ? stubs[id] : original(id)
  mod._compile(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename)
  return mod.exports
}
function memoryStorage() {
  const values = new Map()
  return { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: (k) => values.delete(k),
    key: (i) => [...values.keys()][i] ?? null, get length() { return values.size } }
}
function setGlobal(t, key, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { configurable: true, value })
  t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key])
}

/** A learning-card store whose transactions commit only on `done` and roll back on abort. */
function fixture(t) {
  setGlobal(t, 'localStorage', memoryStorage())
  const cards = new Map()
  const db = {
    put: async (_name, value) => { cards.set(value.id, structuredClone(value)) },
    get: async (_name, id) => cards.get(id),
    getAll: async () => [...cards.values()],
    delete: async (_name, id) => { cards.delete(id) },
    transaction() {
      const staged = new Map(cards)
      let aborted = false
      return {
        store: { get: async (id) => staged.get(id), put: async (value) => { staged.set(value.id, structuredClone(value)) } },
        abort() { aborted = true },
        get done() {
          return (async () => {
            if (aborted) throw new Error('aborted')
            cards.clear()
            for (const [k, v] of staged) cards.set(k, v)
          })()
        },
      }
    },
  }
  const module = load('../src/storage/database.ts', { idb: { openDB: async () => db } })
  return { database: module.database, LearningCardConflictError: module.LearningCardConflictError, cards }
}
const card = (extra = {}) => ({ id: 'c1', kind: 'glossary', source: '热岛', target: 'heat island', sourceLanguage: 'zh', targetLanguage: 'en', notes: '',
  createdAt: '2026-12-01T00:00:00Z', review: { repetitions: 0, intervalDays: 0, ease: 2.5, dueAt: '2026-12-01T00:00:00Z' }, ...extra })

test('an update saves a new revision', async (t) => {
  const f = fixture(t)
  await f.database.saveLearningCard(card())
  const saved = await f.database.updateLearningCard({ ...card({ revision: 0 }), target: 'urban heat island' })
  assert.equal(saved.revision, 1)
  assert.equal(f.cards.get('c1').target, 'urban heat island')
})

test('a stale tab cannot overwrite a newer edit from another tab', async (t) => {
  const f = fixture(t)
  await f.database.saveLearningCard(card())
  const loadedInTabA = card({ revision: 0 })
  const loadedInTabB = card({ revision: 0 })
  await f.database.updateLearningCard({ ...loadedInTabB, target: 'urban heat island', notes: 'Edited in tab B' })
  await assert.rejects(f.database.updateLearningCard({ ...loadedInTabA, review: { ...loadedInTabA.review, repetitions: 1 } }), f.LearningCardConflictError)
  assert.equal(f.cards.get('c1').notes, 'Edited in tab B')
  assert.equal(f.cards.get('c1').review.repetitions, 0)
  assert.equal(f.cards.get('c1').revision, 1)
})

test('a card deleted in another tab is not recreated by a stale edit', async (t) => {
  const f = fixture(t)
  await f.database.saveLearningCard(card())
  await f.database.deleteLearningCard('c1')
  await assert.rejects(f.database.updateLearningCard(card({ revision: 0, mastered: true })), f.LearningCardConflictError)
  assert.equal(f.cards.has('c1'), false)
})

test('cards saved before revisions existed can still be updated once', async (t) => {
  const f = fixture(t)
  f.cards.set('c1', card())
  const saved = await f.database.updateLearningCard(card({ mastered: true }))
  assert.equal(saved.revision, 1)
  await assert.rejects(f.database.updateLearningCard(card({ mastered: false })), f.LearningCardConflictError)
})
