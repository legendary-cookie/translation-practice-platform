const test = require('node:test')
const assert = require('node:assert/strict')
const { checkTranslation } = require('../src/domain/offline-check.ts')

const run = (source, translation, { sourceLanguage = 'zh', targetLanguage = 'en' } = {}) => checkTranslation({
  sourceLanguage, targetLanguage, keyTerms: [], translation, paragraphs: [{ source, reference: translation }],
}).numbers.map((number) => [number.source, number.found])

test('one translated figure cannot satisfy two different source figures', () => {
  assert.deepEqual(run('共有15个城市，平均增长15%。', 'Cities grew by 15% on average.'), [['15', false], ['15%', true]])
  assert.deepEqual(run('共有15个城市，平均增长15%。', '15 cities grew by 15% on average.'), [['15', true], ['15%', true]])
})

test('a figure the source repeats may be translated once', () => {
  assert.deepEqual(run('出口增长15%，进口增长15%。', 'Exports and imports both grew by 15%.'), [['15%', true], ['15%', true]])
})

test('a repeated source figure cannot take the match a different figure needs', () => {
  assert.deepEqual(run('甲1000000000元，乙1000000000元，丙1000000001元。', 'A and B each earned 1,000,000,000 yuan; C earned 1,000,000,001 yuan.').map(([, found]) => found), [true, true, true])
})

test('numeric dates carry their month', () => {
  assert.deepEqual(run('2024年3月1日', '2024-03-01').map(([, found]) => found), [true, true, true])
  assert.deepEqual(run('2024年3月1日', '1.03.2024', { targetLanguage: 'ru' }).map(([, found]) => found), [true, true, true])
  assert.deepEqual(run('2024年3月1日', '03/01/2024').map(([, found]) => found), [true, true, true])
  assert.deepEqual(run('On 2024-03-01 the plan began.', '计划于2024年3月1日启动。', { sourceLanguage: 'en', targetLanguage: 'zh' }).map(([, found]) => found), [true, true, true])
  // A dotted date is not misread as the decimal 1.03.
  assert.deepEqual(run('Рост 1,03 процента.', '1.03.2024', { sourceLanguage: 'ru', targetLanguage: 'zh' }), [['1,03 процента', false]])
})

test('exact matches are reserved across all figures before near values', () => {
  assert.deepEqual(run('1000000000元、1000000001元', '1,000,000,001 yuan and 999,999,999 yuan').map(([, found]) => found), [false, true])
})

test('English month names need calendar context', () => {
  assert.deepEqual(run('The Long March began in 1934.', '长征于1934年开始。', { sourceLanguage: 'en', targetLanguage: 'zh' }), [['1934', true]])
  assert.deepEqual(run('Theresa May visited Beijing in 2018.', '特雷莎·梅于2018年访问北京。', { sourceLanguage: 'en', targetLanguage: 'zh' }), [['2018', true]])
  assert.deepEqual(run('Exports rose in March.', '出口在3月增长。', { sourceLanguage: 'en', targetLanguage: 'zh' }), [['March', true]])
  assert.deepEqual(run('Sales peaked in mid-March and from June to August.', '销售在3月中旬及6月至8月达到高峰。', { sourceLanguage: 'en', targetLanguage: 'zh' }).map(([, found]) => found), [true, true, true])
  assert.deepEqual(run('On 5 March, prices fell.', '3月5日，价格下跌。', { sourceLanguage: 'en', targetLanguage: 'zh' }).map(([, found]) => found), [true, true])
})

test('exact values are matched before near values', () => {
  assert.deepEqual(run('1000000000 1000000001 1000000002', '1000000001 1000000002 1000000000').map(([, found]) => found), [true, true, true])
})

test('Chinese calendar months agree with English and Russian month names', () => {
  assert.deepEqual(run('2024年3月', 'in March 2024'), [['2024', true], ['3', true]])
  assert.deepEqual(run('2024年5月', 'in May 2024'), [['2024', true], ['5', true]])
  assert.deepEqual(run('2024年5月至6月', 'May–June 2024'), [['2024', true], ['5', true], ['6', true]])
  assert.deepEqual(run('2024年3月', 'в марте 2024 года', { targetLanguage: 'ru' }), [['2024', true], ['3', true]])
  assert.deepEqual(run('2023年5月', 'в мае 2023 года', { targetLanguage: 'ru' }), [['2023', true], ['5', true]])
  assert.deepEqual(run('2024年6月至8月', 'между июнем и августом 2024 года', { targetLanguage: 'ru' }), [['2024', true], ['6', true], ['8', true]])
  assert.deepEqual(run('In March 2024, exports rose.', '2024年3月，出口增长。', { sourceLanguage: 'en', targetLanguage: 'zh' }), [['March', true], ['2024', true]])
})

test('a month does not satisfy a quantity, and a duration is not a month', () => {
  assert.deepEqual(run('有3个项目。', 'There were projects in March.'), [['3', false]])
  assert.deepEqual(run('用了3个月。', 'It took 3 months.'), [['3', true]])
})

test('the verb "may" and the name "Марта" are not months', () => {
  assert.deepEqual(run('Prices may rise.', '价格可能上涨。', { sourceLanguage: 'en', targetLanguage: 'zh' }), [])
  assert.deepEqual(run('May I ask a question?', '我可以问个问题吗？', { sourceLanguage: 'en', targetLanguage: 'zh' }), [])
  assert.deepEqual(run('Марта приехала.', '玛尔塔到了。', { sourceLanguage: 'ru', targetLanguage: 'zh' }), [])
})

test('a Russian decimal comma is a decimal, not a thousands separator', () => {
  assert.deepEqual(run('Рост составил 1,234 процента.', '增长1.234%。', { sourceLanguage: 'ru', targetLanguage: 'zh' }), [['1,234 процента', true]])
  assert.deepEqual(run('Рост составил 1,234 процента.', '增长1234%。', { sourceLanguage: 'ru', targetLanguage: 'zh' }), [['1,234 процента', false]])
  assert.deepEqual(run('Население — 1 234 человека.', '人口1234人。', { sourceLanguage: 'ru', targetLanguage: 'zh' }), [['1 234', true]])
})
