const test = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { checkTranslation } = require('../src/domain/offline-check.ts')
const { OfflineCheckPanel } = require('../src/components/OfflineCheckPanel.tsx')

const input = (source, translation, sourceLanguage = 'zh', targetLanguage = 'en') => ({
  sourceLanguage, targetLanguage, keyTerms: [], translation, paragraphs: [{ source, reference: translation }],
})
const statuses = (...args) => checkTranslation(input(...args)).numbers.map((number) => number.status)

test('a negative figure needs a negative translation', () => {
  assert.deepEqual(statuses('利润同比-5%', 'Profit changed by -5% year on year'), ['found'])
  assert.deepEqual(statuses('利润同比-5%', 'Profit changed by +5% year on year'), ['missing'])
  assert.deepEqual(statuses('气温为零下5度', 'The temperature was minus 5 degrees'), ['found'])
  assert.deepEqual(statuses('Температура минус 5 градусов', '气温为−5度', 'ru', 'zh'), ['found'])
  assert.deepEqual(statuses('增长率为负3.2%', 'The growth rate was −3.2%'), ['found'])
})

test('a sign written in words on one side is left for the learner to check', () => {
  const [figure] = checkTranslation(input('利润同比-5%', 'Profit fell by 5% year on year')).numbers
  assert.equal(figure.status, 'unchecked')
  assert.equal(figure.reason, 'sign')
  assert.equal(figure.found, false)
})

test('hyphens, range dashes and list bullets are not minus signs', () => {
  assert.deepEqual(statuses('新冠肺炎（COVID-19）', 'COVID-19'), ['found'])
  assert.deepEqual(statuses('25-30万人', '250,000-300,000 people'), ['found', 'found'])
  assert.deepEqual(statuses('1990 - 1996年', 'from 1990 - 1996'), ['found', 'found'])
  assert.deepEqual(statuses('完成5个项目', '- 5 projects completed'), ['found'])
})

test('a figure written in parts is read as one number', () => {
  assert.deepEqual(statuses('参观人数达1万5000人', 'Visitors reached 15,000'), ['found'])
  assert.deepEqual(statuses('投资3亿2000万元', 'an investment of 320 million yuan'), ['found'])
  assert.deepEqual(statuses('Население 1 млн 200 тыс. человек', '人口120万', 'ru', 'zh'), ['found'])
  assert.deepEqual(statuses('a budget of 2 million 300 thousand euros', '预算230万欧元', 'en', 'zh'), ['found'])
  assert.deepEqual(checkTranslation(input('参观人数达1万5000人', 'Visitors reached 15,000')).numbers.map((n) => n.source), ['1万5000'])
})

test('parts that are not one figure stay apart', () => {
  // A single trailing digit is colloquial and ambiguous; a year after 万 is a separate figure.
  assert.equal(checkTranslation(input('约2万3人', 'about 20,000 and 3')).numbers.length, 2)
  assert.equal(checkTranslation(input('共1万2024年', '10,000 in 2024')).numbers.length, 2)
})

test('a figure the translation writes in words is left for the learner to check', () => {
  const [figure] = checkTranslation(input('完成3个项目', 'three projects were completed')).numbers
  assert.equal(figure.status, 'unchecked')
  assert.equal(figure.reason, 'words')
  assert.deepEqual(statuses('15个国家', 'fifteen countries'), ['unchecked'])
  assert.deepEqual(statuses('25个国家', 'twenty-five countries'), ['unchecked'])
  assert.deepEqual(statuses('3 projects', '三个项目', 'en', 'zh'), ['unchecked'])
  assert.deepEqual(statuses('3 projects', 'три проекта', 'en', 'ru'), ['unchecked'])
  // No number at all is still missing, and words never count as a match.
  assert.deepEqual(statuses('完成3个项目', 'the projects were completed'), ['missing'])
  assert.deepEqual(statuses('完成3个项目', 'four projects were completed'), ['missing'])
  assert.equal(checkTranslation(input('完成3个项目', 'three projects were completed')).checks.numbers, false)
})

test('the panel shows unchecked figures apart from missing and matched ones', () => {
  const html = renderToStaticMarkup(React.createElement(OfflineCheckPanel, { input: input('利润同比-5%，完成3个项目', 'Profit fell by 5%; three projects were completed') }))
  assert.match(html, /offline-check__chip--check/)
  assert.match(html, /Check by hand/)
  assert.match(html, /Sign not written as a symbol/)
  assert.match(html, /Possibly written in words/)
  assert.doesNotMatch(html, /offline-check__list--missing/)
})

test('review follow-up: signs', () => {
  // An explicit plus written on one side only is a sign the learner must check.
  assert.deepEqual(statuses('温差为+5度。', 'The difference was 5 degrees.'), ['unchecked'])
  // A minus right after a comma is still a sign.
  assert.deepEqual(statuses('温度读数：-3度，-5度。', 'Readings: −3 and +5 degrees.'), ['found', 'missing'])
  // A model number after a Chinese character agrees with the hyphenated form.
  assert.deepEqual(statuses('歼-20战斗机', 'J-20 fighter jet'), ['found'])
  assert.deepEqual(statuses('J-20 fighter jet', '歼-20战斗机', 'en', 'zh'), ['found'])
})

test('review follow-up: compound figures', () => {
  // Figures in separate paragraphs are not one figure.
  const result = checkTranslation({ sourceLanguage: 'zh', targetLanguage: 'en', keyTerms: [],
    paragraphs: [{ source: '总收入100万元，利润20万元。', reference: '' }], translation: 'Revenue: 1 million\n\n200 thousand in profit.' })
  assert.deepEqual(result.numbers.map((n) => n.status), ['found', 'found'])
  // 日元 is a currency, not a date suffix.
  assert.deepEqual(statuses('价格为1万5000日元。', 'The price was 15,000 yen.'), ['found'])
})

test('review follow-up: numbers written in words', () => {
  assert.deepEqual(statuses('增长5%。', 'Growth was five percent.'), ['unchecked'])
  assert.deepEqual(statuses('Growth was 5%.', '增长了百分之五。', 'en', 'zh'), ['unchecked'])
  assert.deepEqual(statuses('完成105个项目，新增5个岗位。', 'One hundred and five projects were completed.'), ['unchecked', 'missing'])
  assert.deepEqual(statuses('23 projects were completed and 3 jobs were added.', 'Завершены двадцать три проекта.', 'en', 'ru'), ['unchecked', 'missing'])
  assert.deepEqual(statuses('2000 jobs', 'две тысячи рабочих мест', 'en', 'ru'), ['unchecked'])
  // "a" alone is an article.
  assert.deepEqual(statuses('完成1个项目', 'a project was completed'), ['missing'])
})

test('review follow-up 2', () => {
  // Look-alike letters accepted by case-insensitive matching do not crash the reader.
  assert.deepEqual(statuses('There were 100 votes.', 'Было ᲃто голосов.', 'en', 'ru'), ['missing'])
  // A math minus is never a hyphen, and exact signs are matched before a hyphen pairing.
  assert.deepEqual(statuses('温度为−20度，型号J-20。', 'Model J-20, temperature −20 degrees.'), ['found', 'found'])
  assert.deepEqual(statuses('温度为-20度，型号J-20。', 'Model J-20, temperature -20 degrees.'), ['found', 'found'])
  // "+5" and "5" are different figures.
  assert.deepEqual(statuses('温差为+5度，温度读数为5度。', 'The reading was 5 degrees.'), ['missing', 'found'])
  // Number words join only where they form one number.
  assert.deepEqual(statuses('订购了12件，另购了13件。', 'We ordered a dozen.'), ['unchecked', 'missing'])
  assert.deepEqual(statuses('2号、3号、5号座位已被占用。', 'Seats two and three were occupied.'), ['unchecked', 'unchecked', 'missing'])
  assert.deepEqual(statuses('24 eggs', 'two dozen eggs', 'en', 'en'), ['unchecked'])
  // A Chinese spelled percentage keeps its decimals.
  assert.deepEqual(statuses('Growth was 5%.', '增长为百分之五点五。', 'en', 'zh'), ['missing'])
  assert.deepEqual(statuses('Growth was 5.5%.', '增长为百分之五点五。', 'en', 'zh'), ['unchecked'])
  // Table cells separated by tabs are separate figures.
  assert.deepEqual(statuses('总收入100万元，利润20万元。', 'Revenue\tProfit\n1 million\t200 thousand'), ['found', 'found'])
})
