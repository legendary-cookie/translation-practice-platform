import type { LanguageCode } from './languages'

export type OfflineCheckInput = {
  sourceLanguage: LanguageCode
  targetLanguage: LanguageCode
  paragraphs: { source: string; reference: string }[]
  keyTerms: { source: string; accepted: string[] }[]
  translation: string
}
export type FigureStatus = 'found' | 'missing' | 'unchecked'
export type OfflineCheckResult = {
  empty: boolean
  paragraphAlignment: { expected: number; actual: number; passed: boolean; missingIndexes: number[] }
  paragraphs: { index: number; source: string; translation: string; reference: string; similarity: number }[]
  /**
   * `found` is `status === 'found'`. `unchecked` means the figure may be there in a form this check cannot confirm:
   * its sign only in words ("fell 5%" for "-5%"), or the number itself written out ("three projects").
   */
  numbers: { source: string; value: number; percent: boolean; found: boolean; status: FigureStatus; reason?: 'sign' | 'words' }[]
  keyTerms: { source: string; accepted: string[]; found: boolean }[]
  length: { actual: number; reference: number; ratio: number; status: 'possible omission' | 'possible padding' | 'within range' }
  similarity: number
  checks: { paragraphs: boolean; numbers: boolean; keyTerms: boolean; length: boolean }
}

/** Digits and explicit units only: this deliberately does not infer written-out numbers. */
const FRACTION = String.raw`(?:[.,]\d+)?`
const UNIT = String.raw`万亿|万|亿|trillion\b|billion\b|million\b|thousand\b|триллион[а-яё]*|миллиард[а-яё]*|миллион[а-яё]*|тысяч[а-яё]*|трлн\.?|млрд\.?|млн\.?|тыс\.?|%|％|per\s*cent\b|percent\b|процент[а-яё]*`
/** Space, no-break space, thin space and narrow no-break space all group thousands. */
const SPACE_SEPARATORS = ' \u00a0\u2009\u202f'
function numberPattern(thousandsSeparators: string) {
  const integer = String.raw`\d+(?:[${thousandsSeparators}]\d{3}(?!\d))*`
  return new RegExp(`(${integer})(${FRACTION})(?:\\s*(?:多|余)?\\s*(${UNIT}))?`, 'giu')
}
/** Russian writes 1,5 for one and a half and groups thousands with spaces, so a comma never separates thousands there. */
const NUMBER_PATTERNS: Record<LanguageCode, RegExp> = {
  zh: numberPattern(`${SPACE_SEPARATORS},`),
  en: numberPattern(`${SPACE_SEPARATORS},`),
  ru: numberPattern(SPACE_SEPARATORS),
}
const SEPARATOR_PATTERN = new RegExp(`[${SPACE_SEPARATORS},]`, 'gu')
/** Text allowed between the two ends of a range such as "25–30 млн" or "70 to 80 percent". */
const RANGE_JOINER = /^\s*(?:–|—|-|~|～|to|до|至|到)\s*$/iu
/**
 * Calendar months are figures of their own kind, so "2024年3月" agrees with "March 2024" and
 * "в марте 2024 года", but "3个项目" is not satisfied by "March". English month names are capitalised words
 * that also appear as names ("Theresa May", "the Long March"), so they count only in calendar context: a digit
 * next to them ("March 2024", "5 March"), a calendar word right before them ("in", "since", "from … to",
 * "mid-", "early"), or a month range ("May–June 2024").
 * Russian month names are lowercase in running text, which keeps the name "Марта" out.
 */
const ENGLISH_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const ENGLISH_MONTH_NAMES = ENGLISH_MONTHS.join('|')
const ENGLISH_MONTH_PATTERN = new RegExp(`\\b(?:${ENGLISH_MONTH_NAMES})\\b`, 'gu')
const ENGLISH_CALENDAR_AFTER = new RegExp(`^(?:\\s*,?\\s*\\d|\\s*[–—-]\\s*(?:${ENGLISH_MONTH_NAMES})\\b)`, 'u')
const ENGLISH_CALENDAR_BEFORE = new RegExp(`(?:\\d[\\s,]*|\\b(?:in|on|since|by|until|till|from|through|throughout|during|before|after|early|late|last|next|this|of|to|and|or|between|end|beginning|start|mid)\\s+|mid-|(?:${ENGLISH_MONTH_NAMES})\\s*[–—-]\\s*)$`, 'u')

function isEnglishCalendarMonth(text: string, start: number, end: number): boolean {
  return ENGLISH_CALENDAR_AFTER.test(text.slice(end, end + 24)) || ENGLISH_CALENDAR_BEFORE.test(text.slice(Math.max(0, start - 24), start))
}
const RUSSIAN_MONTH_STEMS = ['январ', 'феврал', 'март', 'апрел', 'ма', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр']
const RUSSIAN_MONTH_PATTERN = /(?<![а-яёА-ЯЁ])(?:(?:январ|феврал|апрел|июн|июл|сентябр|октябр|ноябр|декабр)(?:ь|я|е|ю|ём|ем)|(?:март|август)(?:а|е|у|ом)?|ма(?:й|я|е|ю|ем))(?![а-яё])/gu

function unitScale(unit: string): number {
  if (/万亿|trillion|трлн|триллион/u.test(unit)) return 1e12
  if (/亿/u.test(unit)) return 1e8
  if (/billion|млрд|миллиард/u.test(unit)) return 1e9
  if (/万/u.test(unit)) return 1e4
  if (/million|млн|миллион/u.test(unit)) return 1e6
  if (/thousand|тыс/u.test(unit)) return 1e3
  return 1
}

type FigureKind = 'quantity' | 'percent' | 'month'
type Polarity = 'negative' | 'positive'
/**
 * `inDate` marks a component of a numeric date such as 2024-03-01, 1.03.2024 or 03/01/2024, whose month position is ambiguous.
 * `polarity` is set only for an explicit sign; `value` is negative for a negative figure.
 * `softMinus` marks a minus written right after a Chinese character: a sign in "同比-5%", but a hyphen in a model
 * name such as "歼-20". `hyphen` marks digits after a hyphen that follows a Latin or Cyrillic letter ("J-20", "COVID-19").
 * `spelled` marks a number written in words, which can only make a missing figure "unchecked".
 */
type NumberToken = {
  source: string; value: number; kind: FigureKind; start: number; inDate?: boolean
  polarity?: Polarity; softMinus?: boolean; hyphen?: boolean; spelled?: boolean
}

const isPercentUnit = (unit: string) => /%|％|cent|процент/u.test(unit)
/** Text before a minus that makes it a range dash ("25 -30", "1万 -2万"), not a sign. */
const RANGE_LEAD = new RegExp(`(?:\\p{N}|${UNIT})\\s*$`, 'iu')
type SignReading = Pick<NumberToken, 'polarity' | 'softMinus' | 'hyphen'>
/**
 * An explicit sign written right before the digits: "-5%", "−3.2", "+12%", "，-5度", or in words: "负5%", "零下5度",
 * "minus 5", "минус 5". A minus after a Latin or Cyrillic letter or a digit is a hyphen ("COVID-19", "25-30"), and a
 * minus followed by a space is a list bullet.
 */
function readSign(text: string, start: number): SignReading {
  const before = text.slice(Math.max(0, start - 40), start)
  if (/(?:负|零下)\s*$/u.test(before) || /(?<!\p{L})(?:minus|минус)\s+$/iu.test(before)) return { polarity: 'negative' }
  if (/[\p{Script=Latin}\p{Script=Cyrillic}][-\u2010\u2011]$/u.test(before)) return { hyphen: true }
  const sign = /(?<![\p{Script=Latin}\p{Script=Cyrillic}\p{N}_])([-\u2212+])$/u.exec(before)
  if (!sign || RANGE_LEAD.test(before.slice(0, sign.index))) return {}
  if (sign[1] === '+') return { polarity: 'positive' }
  // Only an ASCII hyphen-minus can be a hyphen; U+2212 is always a minus sign.
  return { polarity: 'negative', ...(sign[1] === '-' && /\p{Script=Han}$/u.test(before.slice(0, sign.index)) ? { softMinus: true } : {}) }
}

/**
 * Number words, by language. `add` words add their value ("twenty", "five", "двести"); `times` words multiply what
 * came before ("hundred", "thousand", "тысяч"). Adjacent words form one number: "one hundred and five" = 105,
 * "twenty-three" = 23, "двадцать три" = 23, "две тысячи" = 2000.
 */
type NumberWord = { value: number; times?: boolean }
const ENGLISH_NUMBER_WORDS = new Map<string, NumberWord>([
  ...['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
    'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'].map((word, value): [string, NumberWord] => [word, { value }]),
  ...['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'].map((word, i): [string, NumberWord] => [word, { value: (i + 2) * 10 }]),
  ['dozen', { value: 12, times: true }], ['a', { value: 1 }], ['hundred', { value: 100, times: true }], ['thousand', { value: 1000, times: true }],
])
const RUSSIAN_NUMBER_WORDS = new Map<string, NumberWord>(([
  [1, 'один|одна|одно|одного|одной|одному|одним|одном'], [2, 'два|две|двух|двум|двумя'], [3, 'три|трёх|трех|трём|трем|тремя'],
  [4, 'четыре|четырёх|четырех|четырём|четырем|четырьмя'], [5, 'пять|пяти|пятью'], [6, 'шесть|шести|шестью'], [7, 'семь|семи|семью'],
  [8, 'восемь|восьми|восемью'], [9, 'девять|девяти|девятью'], [10, 'десять|десяти|десятью'], [11, 'одиннадцать|одиннадцати'],
  [12, 'двенадцать|двенадцати'], [13, 'тринадцать|тринадцати'], [14, 'четырнадцать|четырнадцати'], [15, 'пятнадцать|пятнадцати'],
  [16, 'шестнадцать|шестнадцати'], [17, 'семнадцать|семнадцати'], [18, 'восемнадцать|восемнадцати'], [19, 'девятнадцать|девятнадцати'],
  [20, 'двадцать|двадцати'], [30, 'тридцать|тридцати'], [40, 'сорок|сорока'], [50, 'пятьдесят|пятидесяти'], [60, 'шестьдесят|шестидесяти'],
  [70, 'семьдесят|семидесяти'], [80, 'восемьдесят|восьмидесяти'], [90, 'девяносто|девяноста'], [100, 'сто|ста'], [200, 'двести|двухсот'],
  [300, 'триста|трёхсот|трехсот'], [400, 'четыреста|четырёхсот|четырехсот'], [500, 'пятьсот|пятисот'], [600, 'шестьсот|шестисот'],
  [700, 'семьсот|семисот'], [800, 'восемьсот|восьмисот'], [900, 'девятьсот|девятисот'],
] as [number, string][]).flatMap(([value, forms]) => forms.split('|').map((form): [string, NumberWord] => [form, { value }])))
for (const form of ['тысяча', 'тысячи', 'тысячу', 'тысяч']) RUSSIAN_NUMBER_WORDS.set(form, { value: 1000, times: true })
const wordAlternation = (words: Map<string, NumberWord>) => [...words.keys()].sort((a, b) => b.length - a.length).join('|')
const ENGLISH_WORD_PATTERN = new RegExp(`\\b(?:${wordAlternation(ENGLISH_NUMBER_WORDS)})\\b`, 'giu')
const RUSSIAN_WORD_PATTERN = new RegExp(`(?<![а-яё])(?:${wordAlternation(RUSSIAN_NUMBER_WORDS)})(?![а-яё])`, 'giu')
const ENGLISH_WORD_GAP = /^(?:\s+|\s*-\s*)$/u
/** "and" joins number words only after hundred or thousand: "one hundred and five", not "two and three". */
const ENGLISH_AND_GAP = /^\s+and\s+$/iu
const RUSSIAN_WORD_GAP = /^\s+$/u
const SPELLED_PERCENT_AFTER = /^\s*(?:%|per\s*cent\b|percent\b|процент)/iu
const CHINESE_NUMERAL = '[零一二两三四五六七八九十百千]+(?:点[零一二三四五六七八九]+)?'
/** Chinese numerals count only before a measure word, or after 百分之, so "一些" (some) or "三角洲" (delta) are not numbers. */
const CHINESE_SPELLED_PATTERN = new RegExp(`(百分之)?(${CHINESE_NUMERAL})(?=[个项年倍次名家种位天条座所人岁届期批台辆架艘]|(?<=百分之${CHINESE_NUMERAL}))`, 'gu')
const CHINESE_DIGITS: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
const CHINESE_MULTIPLIERS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }

/** Reads 十五, 二十, 一百零五, 三千二百 and 五点五; returns undefined for anything else. */
function parseChineseNumeral(text: string): number | undefined {
  const [integer, fraction = ''] = text.split('点')
  let total = 0, current = 0
  for (const char of integer) {
    if (char in CHINESE_DIGITS) current = CHINESE_DIGITS[char]
    else if (char in CHINESE_MULTIPLIERS) { total += (current || 1) * CHINESE_MULTIPLIERS[char]; current = 0 }
    else return undefined
  }
  const digits = [...fraction].map((char) => CHINESE_DIGITS[char])
  if (digits.some((digit) => digit === undefined)) return undefined
  return Number(`${total + current}${digits.length ? `.${digits.join('')}` : ''}`)
}

/** Whether `next` continues the number that `previous` started: "twenty three", "hundred and five", "две тысячи". */
function continuesNumber(previous: NumberWord, next: NumberWord): boolean {
  if (next.times) return !previous.times || previous.value < next.value
  if (previous.times) return next.value < previous.value
  if (previous.value >= 20 && previous.value < 100 && previous.value % 10 === 0) return next.value >= 1 && next.value <= 9
  if (previous.value >= 100 && previous.value % 100 === 0) return next.value < 100
  return false
}

function spelledNumberTokens(text: string, language: LanguageCode): NumberToken[] {
  if (language === 'zh') {
    return [...text.matchAll(CHINESE_SPELLED_PATTERN)].flatMap((match): NumberToken[] => {
      const value = parseChineseNumeral(match[2])
      return value === undefined ? [] : [{ source: match[0], value, kind: match[1] ? 'percent' : 'quantity', start: match.index ?? 0, spelled: true }]
    })
  }
  const words = language === 'en' ? ENGLISH_NUMBER_WORDS : RUSSIAN_NUMBER_WORDS
  type Word = { start: number; end: number; word: NumberWord; article: boolean }
  // Case-insensitive matching can accept look-alike letters the table does not list (U+1C83 for "с"): skip those.
  const found = [...text.matchAll(language === 'en' ? ENGLISH_WORD_PATTERN : RUSSIAN_WORD_PATTERN)].flatMap((match): Word[] => {
    const word = words.get(match[0].toLowerCase())
    const start = match.index ?? 0
    return word ? [{ start, end: start + match[0].length, word, article: match[0].toLowerCase() === 'a' }] : []
  })
  const groups: Word[][] = []
  for (const current of found) {
    const group = groups.at(-1), previous = group?.at(-1)
    const gap = previous ? text.slice(previous.end, current.start) : ''
    const joined = previous && continuesNumber(previous.word, current.word)
      && (language === 'en' ? ENGLISH_WORD_GAP.test(gap) || (previous.word.times && ENGLISH_AND_GAP.test(gap)) : RUSSIAN_WORD_GAP.test(gap))
    if (joined) group!.push(current)
    else groups.push([current])
  }
  return groups.flatMap((group): NumberToken[] => {
    // "a" counts only before hundred, thousand or dozen ("a dozen" = 12); alone it is an article.
    if (group[0].article && group.length === 1) return []
    let total = 0, current = 0
    for (const { word } of group) {
      if (!word.times) current += word.value
      else if (word.value < 1000) current = (current || 1) * word.value
      else { total += (current || 1) * word.value; current = 0 }
    }
    const start = group[0].start, end = group.at(-1)!.end
    return [{ source: text.slice(start, end), value: total + current, kind: SPELLED_PERCENT_AFTER.test(text.slice(end)) ? 'percent' : 'quantity', start, spelled: true }]
  })
}

/** Year-first or year-last numeric dates with one consistent separator. "1.03.2024" must not read as the decimal 1.03. */
const NUMERIC_DATE_PATTERN = /(?<![\d.,])(?:\d{4}([-/.])\d{1,2}\1\d{1,2}|\d{1,2}([-/.])\d{1,2}\2\d{4})(?!\d)(?![.,]\d)/gu

function numericDateTokens(text: string): { tokens: NumberToken[]; masked: string } {
  const tokens: NumberToken[] = []
  let masked = text
  for (const match of text.matchAll(NUMERIC_DATE_PATTERN)) {
    const start = match.index ?? 0
    for (const part of match[0].matchAll(/\d+/gu)) {
      tokens.push({ source: part[0], value: Number(part[0]), kind: 'quantity', start: start + (part.index ?? 0), inDate: true })
    }
    // Blank the date out (keeping offsets) so the general number pattern does not read it again.
    masked = masked.slice(0, start) + ' '.repeat(match[0].length) + masked.slice(start + match[0].length)
  }
  return { tokens, masked }
}

function monthTokens(text: string, language: LanguageCode): NumberToken[] {
  if (language === 'en') {
    return [...text.matchAll(ENGLISH_MONTH_PATTERN)]
      .filter((match) => isEnglishCalendarMonth(text, match.index ?? 0, (match.index ?? 0) + match[0].length))
      .map((match) => ({ source: match[0], value: ENGLISH_MONTHS.indexOf(match[0]) + 1, kind: 'month' as const, start: match.index ?? 0 }))
  }
  if (language === 'ru') {
    return [...text.matchAll(RUSSIAN_MONTH_PATTERN)].map((match) => {
      const name = match[0]
      const value = /^ма(?:й|я|е|ю|ем)$/u.test(name) ? 5 : RUSSIAN_MONTH_STEMS.findIndex((stem, index) => index !== 4 && name.startsWith(stem)) + 1
      return { source: name, value, kind: 'month' as const, start: match.index ?? 0 }
    })
  }
  return []
}

type RawFigure = { source: string; start: number; end: number; base: number; unit: string; value: number; compound?: boolean; tailScale?: number }

/**
 * Joins a figure written in parts, largest unit first: "1万5000" = 15000, "3亿2000万" = 320 000 000,
 * "1 млн 200 тыс." = 1 200 000, "2 million 300 thousand" = 2 300 000. Chinese parts touch; other languages put a
 * space between parts that both carry a unit. A single trailing digit ("2万3") is too colloquial to read safely.
 */
function joinCompoundFigures(raw: RawFigure[], text: string, language: LanguageCode): RawFigure[] {
  const joined = [...raw]
  for (let i = 0; i < joined.length - 1;) {
    const head = joined[i], tail = joined[i + 1]
    const headScale = head.tailScale ?? unitScale(head.unit), tailScale = unitScale(tail.unit)
    const gap = text.slice(head.end, tail.start)
    const joinable = headScale > 1 && tailScale < headScale && Math.abs(tail.value) < headScale
      && !isPercentUnit(head.unit) && !isPercentUnit(tail.unit)
      // Parts are separated by spaces only: a tab or line break separates two figures ("1 million\n\n200 thousand in profit").
      && (language === 'zh' ? gap === '' && (tail.unit !== '' || tail.base >= 10) : /^[    ]+$/u.test(gap) && tailScale > 1)
      // A year or day after the last part is a date of its own; 日元 (yen) is not.
      && !(language === 'zh' && /^\s*(?:[年月号]|日(?!元))/u.test(text.slice(tail.end)))
    if (!joinable) { i++; continue }
    joined.splice(i, 2, { ...head, source: text.slice(head.start, tail.end).trim(), end: tail.end, value: head.value + tail.value,
      compound: true, tailScale })
  }
  return joined
}

function numericTokens(text: string, language: LanguageCode, options: { spelled?: boolean } = {}): NumberToken[] {
  const normalized = text.normalize('NFKC')
  const dates = numericDateTokens(normalized)
  const matches = [...dates.masked.matchAll(NUMBER_PATTERNS[language])]
  const raw = joinCompoundFigures(matches.map((match): RawFigure => {
    const base = Number(`${match[1].replace(SEPARATOR_PATTERN, '')}${match[2] ? `.${match[2].slice(1)}` : ''}`)
    const unit = (match[3] ?? '').toLowerCase()
    return { source: match[0].trim(), start: match.index ?? 0, end: (match.index ?? 0) + match[0].length, base, unit, value: base * unitScale(unit) }
  }), normalized, language)
  // A bare number that opens a range inherits the unit written after the range's second number.
  for (let i = raw.length - 2; i >= 0; i--) {
    const next = raw[i + 1]
    if (!raw[i].compound && !raw[i].unit && next.unit && RANGE_JOINER.test(normalized.slice(raw[i].end, next.start))) {
      raw[i].unit = next.unit
      raw[i].value = raw[i].base * unitScale(next.unit)
    }
  }
  const figures = raw.map((token): NumberToken => {
    // "3月" is March; "3个月" (three months) stays a quantity.
    const isChineseMonth = language === 'zh' && !token.unit && !token.compound && Number.isInteger(token.base) && token.base >= 1 && token.base <= 12
      && /^\s*月/u.test(normalized.slice(token.end))
    const sign = isChineseMonth ? {} : readSign(normalized, token.start)
    const negative = sign.polarity === 'negative'
    return {
      source: negative ? `-${token.source}` : sign.polarity === 'positive' ? `+${token.source}` : token.source,
      value: negative ? -token.value : token.value,
      kind: isPercentUnit(token.unit) ? 'percent' : isChineseMonth ? 'month' : 'quantity',
      start: token.start,
      ...sign,
    }
  })
  // Numbers written in words are read only from the translation, after blanking out every figure already read.
  let unread = dates.masked
  for (const token of raw) unread = unread.slice(0, token.start) + ' '.repeat(token.end - token.start) + unread.slice(token.end)
  const spelled = options.spelled ? spelledNumberTokens(unread, language).filter((token) => Number.isFinite(token.value)) : []
  return [...figures, ...dates.tokens, ...monthTokens(normalized, language), ...spelled].sort((a, b) => a.start - b.start)
}

function sameNumber(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(1e-7, Math.abs(a) * 1e-9)
}
function grams(text: string): Map<string, number> {
  const chars = Array.from(text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ''))
  const result = new Map<string, number>()
  // Short strings retain a single gram so exact short references can still match.
  const size = Math.min(3, chars.length)
  if (!size) return result
  for (let i = 0; i <= chars.length - size; i++) {
    const gram = chars.slice(i, i + size).join('')
    result.set(gram, (result.get(gram) ?? 0) + 1)
  }
  return result
}
export function roughSimilarity(answer: string, reference: string): number {
  const a = grams(answer), r = grams(reference)
  let overlap = 0, totalA = 0, totalR = 0
  for (const [g, n] of a) { totalA += n; overlap += Math.min(n, r.get(g) ?? 0) }
  for (const n of r.values()) totalR += n
  if (!totalA || !totalR || !overlap) return 0
  const precision = overlap / totalA, recall = overlap / totalR
  return Math.round(1000 * 5 * precision * recall / (4 * precision + recall)) / 10
}
function length(text: string, language: LanguageCode): number {
  return language === 'zh' ? (text.match(/\p{Script=Han}/gu) ?? []).length : (text.match(/[\p{L}\p{N}]+(?:['’’-][\p{L}\p{N}]+)*/gu) ?? []).length
}
/**
 * Each figure in the translation accounts for one *distinct* source figure, so "15" and "15%" cannot both be
 * satisfied by one "15%", and "有3个项目" is not satisfied by "March". Percentages and months only match their
 * own kind; a bare source number may be rendered as a percentage, but prefers a plain number. A figure the
 * source simply repeats ("出口增长15%，进口增长15%" → "both grew by 15%") is satisfied by one occurrence.
 */
/**
 * Signs: a figure matches only a figure of the same sign. When one side writes the sign and the other does not
 * ("-5%" and "fell by 5%"), the sign may be in words, so the figure is "unchecked" rather than found or missing.
 * Opposite explicit signs ("-5" and "+5") never match. A figure still missing after that is "unchecked" when the
 * translation writes the same number in words.
 */
function matchFigures(sourceTokens: NumberToken[], translatedTokens: NumberToken[]): OfflineCheckResult['numbers'] {
  const available = translatedTokens.map(() => true)
  const status: FigureStatus[] = sourceTokens.map(() => 'missing')
  const reasons: ('sign' | 'words' | undefined)[] = sourceTokens.map(() => undefined)
  // A minus after a Chinese character may be a hyphen ("歼-20" = "J-20"), so it also agrees with a hyphenated figure,
  // but only after every figure with the very same sign has been matched.
  const hyphenPair = (a: NumberToken, b: NumberToken) => (a.softMinus === true && b.hyphen === true) || (b.softMinus === true && a.hyphen === true)
  type SignRule = 'same' | 'hyphen' | 'unwritten'
  const signsFit = (rule: SignRule, a: NumberToken, b: NumberToken) => rule === 'same' ? a.polarity === b.polarity
    : rule === 'hyphen' ? hyphenPair(a, b)
      : a.polarity !== b.polarity && !hyphenPair(a, b) && !(a.polarity && b.polarity)
  let rule: SignRule = 'same'
  const claim = (index: number, accepts: (candidate: NumberToken) => boolean, exact: boolean) => {
    const token = sourceTokens[index], magnitude = Math.abs(token.value)
    const match = translatedTokens.findIndex((candidate, i) => available[i] && !candidate.spelled && accepts(candidate) && signsFit(rule, token, candidate)
      && (exact ? Math.abs(candidate.value) === magnitude : sameNumber(Math.abs(candidate.value), magnitude)))
    if (match < 0) return
    available[match] = false
    status[index] = rule === 'unwritten' ? 'unchecked' : 'found'
    if (rule === 'unwritten') reasons[index] = 'sign'
  }
  const found = { get: (index: number) => status[index] !== 'missing' }
  // Only the first occurrence of each distinct figure claims a translated figure; repeats inherit its result,
  // so a repeated "1000000000" cannot take the figure a different source number needs.
  const figureKey = (token: NumberToken) => `${token.kind}:${token.value}:${token.polarity ?? ''}`
  const firstIndexByKey = new Map<string, number>()
  sourceTokens.forEach((token, index) => { if (!firstIndexByKey.has(figureKey(token))) firstIndexByKey.set(figureKey(token), index) })
  const isDateComponent = (token: NumberToken) => token.kind === 'quantity' && token.inDate === true
  const passes: { source: (token: NumberToken) => boolean; accepts: (candidate: NumberToken) => boolean }[] = [
    { source: (token) => token.kind === 'percent', accepts: (candidate) => candidate.kind === 'percent' },
    { source: (token) => token.kind === 'month', accepts: (candidate) => candidate.kind === 'month' },
    // A numeric date's parts may carry the month: 2024年3月1日 → 2024-03-01.
    { source: (token) => token.kind === 'month', accepts: isDateComponent },
    { source: (token) => token.kind === 'quantity', accepts: (candidate) => candidate.kind === 'quantity' },
    { source: isDateComponent, accepts: (candidate) => candidate.kind === 'month' },
    { source: (token) => token.kind === 'quantity', accepts: (candidate) => candidate.kind === 'percent' },
  ]
  // Every exact match is reserved before any near-value match, so the result does not depend on token order;
  // figures whose signs agree are matched before any figure whose sign is written on one side only.
  for (const signRule of ['same', 'hyphen', 'unwritten'] as const) {
    rule = signRule
    for (const exact of [true, false]) {
      for (const pass of passes) {
        for (const index of firstIndexByKey.values()) if (!found.get(index) && pass.source(sourceTokens[index])) claim(index, pass.accepts, exact)
      }
    }
  }
  for (const index of firstIndexByKey.values()) {
    const token = sourceTokens[index]
    if (found.get(index) || token.kind === 'month' || token.inDate) continue
    const match = translatedTokens.findIndex((candidate, i) => available[i] && candidate.spelled && candidate.kind === token.kind
      && candidate.value === Math.abs(token.value))
    if (match < 0) continue
    available[match] = false
    status[index] = 'unchecked'
    reasons[index] = 'words'
  }
  return sourceTokens.map((token, index) => {
    const first = firstIndexByKey.get(figureKey(token)) ?? index
    return { source: token.source, value: token.value, percent: token.kind === 'percent', found: status[first] === 'found', status: status[first],
      ...(reasons[first] ? { reason: reasons[first] } : {}) }
  })
}

/** Scripts written without spaces between words, where a term may start anywhere. */
const UNSPACED_SCRIPT = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
/** Whether text ends inside a word: its last code point, with any combining marks, is a letter or digit of a spaced script. */
function endsInWord(text: string): boolean {
  const last = /([\p{L}\p{N}])\p{M}*$/u.exec(text)
  return !!last && !UNSPACED_SCRIPT.test(last[1])
}
function foldTermText(text: string): string {
  return text.normalize('NFKC').toLowerCase().normalize('NFC').replace(/ё/gu, 'е').replace(/ς/gu, 'σ').replace(/[\s\u2010-\u2015-]+/gu, ' ')
}
/**
 * Accepted key terms are written as stems or prefixes ("urbani", "урбанизац", "water-saving cit"), so a match may
 * continue into a longer word (inflection) but must start at a word boundary: "operating" is not found in
 * "cooperating". Hyphens and spaces are interchangeable, and ё equals е.
 */
export function containsTerm(text: string, accepted: string): boolean {
  const needle = foldTermText(accepted).trim()
  if (!needle) return false
  const haystack = foldTermText(text)
  const needsBoundary = /^[\p{L}\p{N}]/u.test(needle) && !UNSPACED_SCRIPT.test(needle)
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    if (!needsBoundary || !endsInWord(haystack.slice(0, at))) return true
  }
  return false
}
type AlignedRow = { paragraph?: number; part?: number }
/**
 * Pairs translated paragraphs with source paragraphs in order, maximising total similarity to the references, so a
 * skipped middle paragraph is reported as missing instead of shifting every later comparison. Unpaired translated
 * paragraphs keep their own row after the paragraph they follow.
 */
function alignParagraphs(parts: string[], paragraphs: OfflineCheckInput['paragraphs']): AlignedRow[] {
  const m = parts.length, n = paragraphs.length
  if (!m || !n) {
    return Array.from({ length: Math.max(m, n) }, (_, i) => ({ paragraph: i < n ? i : undefined, part: i < m ? i : undefined }))
  }
  // A pairing earns 1000 plus its similarity in tenths: integers, so ties compare exactly. Leaving a gap costs a whole
  // pairing, which similarity outweighs only when the content clearly fits another paragraph. So equal counts still
  // reveal an omitted paragraph plus an added one.
  const score = parts.map(part => paragraphs.map(p => 1000 + Math.round(roughSimilarity(part, p.reference) * 10)))
  const best = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      best[i][j] = Math.max(score[i][j] + best[i + 1][j + 1], best[i + 1][j], best[i][j + 1])
    }
  }
  const rows: AlignedRow[] = []
  let i = 0, j = 0
  while (i < m && j < n) {
    // On ties, pair first, so equally plausible alignments keep the original order and report gaps at the end.
    if (best[i][j] === score[i][j] + best[i + 1][j + 1]) rows.push({ paragraph: j++, part: i++ })
    else if (best[i][j] === best[i][j + 1]) rows.push({ paragraph: j++ })
    else rows.push({ part: i++ })
  }
  while (j < n) rows.push({ paragraph: j++ })
  while (i < m) rows.push({ part: i++ })
  return rows
}
export function checkTranslation(input: OfflineCheckInput): OfflineCheckResult {
  const { translation, paragraphs, targetLanguage } = input
  const trimmed = translation.trim(), empty = !trimmed
  const parts = empty ? [] : trimmed.split(/\r?\n\s*\r?\n/u).length > 1
    ? trimmed.split(/\r?\n\s*\r?\n/u).map(s => s.trim()).filter(Boolean)
    : trimmed.split(/\r?\n/u).map(s => s.trim()).filter(Boolean)
  const referenceText = paragraphs.map(p => p.reference).join('\n\n')
  const numbers = matchFigures(
    numericTokens(paragraphs.map(p => p.source).join('\n\n'), input.sourceLanguage),
    empty ? [] : numericTokens(translation, targetLanguage, { spelled: true }),
  )
  const keyTerms = input.keyTerms.map(term => ({ ...term, found: !empty && term.accepted.some(accepted => containsTerm(translation, accepted)) }))
  const actual = length(translation, targetLanguage), reference = length(referenceText, targetLanguage)
  const ratio = reference ? actual / reference : 0
  const status = ratio < 0.6 ? 'possible omission' : ratio > 1.6 ? 'possible padding' : 'within range'
  const similarity = roughSimilarity(translation, referenceText)
  const rows = alignParagraphs(parts, paragraphs)
  const missingIndexes = paragraphs.flatMap((_, i) => rows.some(row => row.paragraph === i && row.part !== undefined) ? [] : [i + 1])
  const alignment = { expected: paragraphs.length, actual: parts.length, missingIndexes,
    passed: !empty && parts.length === paragraphs.length && !missingIndexes.length }
  return { empty, paragraphAlignment: alignment,
    paragraphs: rows.map((row, i) => {
      const paragraph = row.paragraph === undefined ? undefined : paragraphs[row.paragraph]
      const part = row.part === undefined ? '' : parts[row.part]
      return { index: i + 1, source: paragraph?.source ?? '', reference: paragraph?.reference ?? '', translation: part,
        similarity: roughSimilarity(part, paragraph?.reference ?? '') }
    }), numbers, keyTerms, length: { actual, reference, ratio, status }, similarity,
    // Rough similarity stays informational: one reference cannot decide whether a translation is close enough.
    checks: { paragraphs: alignment.passed, numbers: !empty && numbers.every(n => n.found), keyTerms: !empty && keyTerms.every(t => t.found),
      length: !empty && status === 'within range' },
  }
}
