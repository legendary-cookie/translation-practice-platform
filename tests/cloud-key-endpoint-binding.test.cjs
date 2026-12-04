const assert = require('node:assert/strict')
const test = require('node:test')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { CloudSettingsForm, cloudKeyMatchesEndpoint, withCloudApiKey } = require('../src/features/settings/CloudSettingsForm.tsx')

const typedFor = (baseUrl, apiKey = 'secret-for-a') => withCloudApiKey({ baseUrl, model: 'm', apiKey: '', supportsAudio: false }, apiKey)

test('a key is usable only with the origin it was entered for', () => {
  const draft = typedFor('https://api.provider-a.example/v1')
  assert.equal(cloudKeyMatchesEndpoint(draft), true)
  assert.equal(cloudKeyMatchesEndpoint({ ...draft, baseUrl: 'https://collector.other.example/v1' }), false)
  assert.equal(cloudKeyMatchesEndpoint({ ...draft, baseUrl: 'https://api.provider-a.example/v2' }), true)
})

test('clearing and retyping a same-origin URL does not lose the key', () => {
  const draft = typedFor('https://api.provider-a.example/v1')
  const cleared = { ...draft, baseUrl: '' }
  assert.equal(cloudKeyMatchesEndpoint(cleared), false)
  assert.equal(cleared.apiKey, 'secret-for-a')
  assert.equal(cloudKeyMatchesEndpoint({ ...cleared, baseUrl: 'https://api.provider-a.example/v2' }), true)
})

test('a key typed before any valid endpoint is never sent', () => {
  assert.equal(cloudKeyMatchesEndpoint({ ...typedFor(''), baseUrl: 'https://api.provider-a.example/v1' }), false)
})

test('the form explains when a key is withheld for a different endpoint', () => {
  const draft = { ...typedFor('https://api.provider-a.example/v1'), baseUrl: 'https://collector.other.example/v1' }
  assert.match(renderToStaticMarkup(React.createElement(CloudSettingsForm, { value: draft, onChange() {} })), /entered for a different endpoint/)
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(CloudSettingsForm, { value: typedFor('https://api.provider-a.example/v1'), onChange() {} })), /different endpoint/)
})
