const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const publicDirectory = path.join(__dirname, '..', 'public')

test('every static file the service worker precaches exists in public/', () => {
  // cache.addAll() rejects on a single 404, which stops the worker from installing at all.
  const source = fs.readFileSync(path.join(publicDirectory, 'sw.js'), 'utf8')
  const listed = (name) => {
    const block = new RegExp(`const ${name} = \\[([\\s\\S]*?)\\]`, 'u').exec(source)
    assert.ok(block, `${name} list not found in sw.js`)
    return [...block[1].matchAll(/'([^']+)'/gu)].map((match) => match[1])
  }
  const staticFiles = [...listed('APP_SHELL'), ...listed('AUDIO_ASSETS')]
    .filter((assetPath) => assetPath !== '/' && assetPath !== '/index.html')
  assert.ok(staticFiles.length > 0)
  const missing = staticFiles.filter((assetPath) => !fs.existsSync(path.join(publicDirectory, ...assetPath.slice(1).split('/'))))
  assert.deepEqual(missing, [])
})

test('every packaged interpreting recording in rights.json is precached for offline use', () => {
  const source = fs.readFileSync(path.join(publicDirectory, 'sw.js'), 'utf8')
  const rights = JSON.parse(fs.readFileSync(path.join(publicDirectory, 'audio', 'interpreting', 'rights.json'), 'utf8'))
  for (const record of Object.values(rights)) assert.ok(source.includes(`'${record.assetPath}'`), `${record.assetPath} is not precached`)
})
