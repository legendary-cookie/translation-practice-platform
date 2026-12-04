import type { LanguageCode } from './languages'

export type OfflineCheckInput = {
  sourceLanguage: LanguageCode
  targetLanguage: LanguageCode
  paragraphs: { source: string; reference: string }[]
  keyTerms: { source: string; accepted: string[] }[]
  translation: string
}
export type OfflineCheckResult = {
  empty: boolean
  paragraphAlignment: { expected: number; actual: number; passed: boolean; missingIndexes: number[] }
  paragraphs: { index: number; source: string; translation: string; reference: string; similarity: number }[]
  numbers: { source: string; value: number; percent: boolean; found: boolean }[]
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
/** `inDate` marks a component of a numeric date such as 2024-03-01, 1.03.2024 or 03/01/2024, whose month position is ambiguous. */
type NumberToken = { source: string; value: number; kind: FigureKind; start: number; inDate?: boolean }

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

function numericTokens(text: string, language: LanguageCode): NumberToken[] {
  const normalized = text.normalize('NFKC')
  const dates = numericDateTokens(normalized)
  const raw = [...dates.masked.matchAll(NUMBER_PATTERNS[language])].map((match) => ({
    source: match[0].trim(),
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
    base: Number(`${match[1].replace(SEPARATOR_PATTERN, '')}${match[2] ? `.${match[2].slice(1)}` : ''}`),
    unit: (match[3] ?? '').toLowerCase(),
  }))
  // A bare number that opens a range inherits the unit written after the range's second number.
  for (let i = raw.length - 2; i >= 0; i--) {
    const next = raw[i + 1]
    if (!raw[i].unit && next.unit && RANGE_JOINER.test(normalized.slice(raw[i].end, next.start))) raw[i].unit = next.unit
  }
  const figures = raw.map((token): NumberToken => {
    const isPercent = /%|％|cent|процент/u.test(token.unit)
    // "3月" is March; "3个月" (three months) stays a quantity.
    const isChineseMonth = language === 'zh' && !token.unit && Number.isInteger(token.base) && token.base >= 1 && token.base <= 12
      && /^\s*月/u.test(normalized.slice(token.end))
    return {
      source: token.source,
      value: token.base * unitScale(token.unit),
      kind: isPercent ? 'percent' : isChineseMonth ? 'month' : 'quantity',
      start: token.start,
    }
  })
  return [...figures, ...dates.tokens, ...monthTokens(normalized, language)].sort((a, b) => a.start - b.start)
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
function matchFigures(sourceTokens: NumberToken[], translatedTokens: NumberToken[]): OfflineCheckResult['numbers'] {
  const available = translatedTokens.map(() => true)
  const found = sourceTokens.map(() => false)
  const claim = (index: number, accepts: (candidate: NumberToken) => boolean, exact: boolean) => {
    const value = sourceTokens[index].value
    const match = translatedTokens.findIndex((candidate, i) => available[i] && accepts(candidate)
      && (exact ? candidate.value === value : sameNumber(candidate.value, value)))
    if (match < 0) return
    available[match] = false
    found[index] = true
  }
  // Only the first occurrence of each distinct figure claims a translated figure; repeats inherit its result,
  // so a repeated "1000000000" cannot take the figure a different source number needs.
  const figureKey = (token: NumberToken) => `${token.kind}:${token.value}`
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
  // Every exact match is reserved before any near-value match, so the result does not depend on token order.
  for (const exact of [true, false]) {
    for (const pass of passes) {
      for (const index of firstIndexByKey.values()) if (!found[index] && pass.source(sourceTokens[index])) claim(index, pass.accepts, exact)
    }
  }
  return sourceTokens.map((token, index) => ({
    source: token.source, value: token.value, percent: token.kind === 'percent', found: found[firstIndexByKey.get(figureKey(token)) ?? index],
  }))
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
    empty ? [] : numericTokens(translation, targetLanguage),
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
