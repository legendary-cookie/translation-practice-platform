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

/**
 * A learning-card store modelled on IndexedDB readwrite transactions: they run one at a time, commit when `done` is
 * reached, and roll back on abort or on a failed request (which also rejects `done`).
 */
function fixture(t, options = {}) {
  setGlobal(t, 'localStorage', memoryStorage())
  const cards = new Map()
  let queue = Promise.resolve()
  const db = {
    put: async (_name, value) => { cards.set(value.id, structuredClone(value)) },
    get: async (_name, id) => cards.get(id),
    getAll: async () => [...cards.values()],
    transaction() {
      const turn = queue
      let release
      queue = new Promise((resolve) => { release = resolve })
      let staged, state = 'open', settle
      const done = new Promise((resolve, reject) => { settle = { resolve, reject } })
      const begin = async () => { await turn; staged ??= new Map(cards) }
      const fail = (error) => { if (state === 'open') { state = 'aborted'; settle.reject(error); release() } }
      return {
        store: {
          get: async (id) => { await begin(); return staged.get(id) },
          put: async (value) => {
            await begin()
            if (options.failPut) { fail(new Error('AbortError')); throw new Error('QuotaExceededError') }
            staged.set(value.id, structuredClone(value))
          },
          delete: async (id) => { await begin(); staged.delete(id) },
        },
        abort() { if (state !== 'open') throw new Error('InvalidStateError'); fail(new Error('AbortError')) },
        get done() {
          if (state === 'open') {
            state = 'committed'
            void begin().then(() => { cards.clear(); for (const [k, v] of staged) cards.set(k, v); settle.resolve(); release() })
          }
          return done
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
  await f.database.deleteLearningCard({ id: 'c1', revision: 0 })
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

test('two tabs saving from the same revision at once: exactly one save commits', async (t) => {
  const f = fixture(t)
  await f.database.saveLearningCard(card())
  const results = await Promise.allSettled([
    f.database.updateLearningCard(card({ revision: 0, notes: 'Tab A' })),
    f.database.updateLearningCard(card({ revision: 0, notes: 'Tab B' })),
  ])
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected'])
  assert.ok(results.find((r) => r.status === 'rejected').reason instanceof f.LearningCardConflictError)
  assert.equal(f.cards.get('c1').revision, 1)
  assert.equal(f.cards.get('c1').notes, results[0].status === 'fulfilled' ? 'Tab A' : 'Tab B')
})

test('a stale delete does not remove a card edited in another tab', async (t) => {
  const f = fixture(t)
  await f.database.saveLearningCard(card())
  await f.database.updateLearningCard(card({ revision: 0, notes: 'Edited in tab B' }))
  await assert.rejects(f.database.deleteLearningCard({ id: 'c1', revision: 0 }), f.LearningCardConflictError)
  assert.equal(f.cards.get('c1').notes, 'Edited in tab B')
  await f.database.deleteLearningCard({ id: 'c1', revision: 1 })
  assert.equal(f.cards.has('c1'), false)
})

test('a failed write reports its error and leaves no unhandled rejection', async (t) => {
  const f = fixture(t, { failPut: true })
  f.cards.set('c1', card({ revision: 0 }))
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  t.after(() => process.off('unhandledRejection', onUnhandled))
  await assert.rejects(f.database.updateLearningCard(card({ revision: 0, mastered: true })), /QuotaExceededError/)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(unhandled, [])
  assert.equal(f.cards.get('c1').mastered, undefined)
})
