import assert from 'node:assert/strict'
import test from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { inspectWorkbook, outputName } from '../src/workbook.js'
import { sampleWorkbook } from './fixture.mjs'

function exportedParts(workbook, names) {
  const parts = unzipSync(workbook.export(names))
  return Object.fromEntries(Object.entries(parts).map(([name, bytes]) => [name, strFromU8(bytes)]))
}

test('finds people and organizations across visible and hidden sheets', () => {
  const workbook = inspectWorkbook(sampleWorkbook())
  assert.equal(workbook.sheetCount, 2)
  assert.deepEqual(new Set(workbook.candidates), new Set([
    'Иванов Иван Иванович', 'ООО «Маяк»', 'Лунный проект',
  ]))
})

test('reuses one word for rich text, formula strings, comments and document properties', () => {
  const workbook = inspectWorkbook(sampleWorkbook())
  const parts = exportedParts(workbook, workbook.candidates)
  const word = parts['docProps/core.xml'].match(/<dc:creator>(\p{L}+)<\/dc:creator>/u)?.[1]
  assert.ok(word)
  assert.match(parts['xl/sharedStrings.xml'], new RegExp(`<b\\s*/>.*>${word}</t>`))
  assert.match(parts['xl/worksheets/sheet1.xml'], new RegExp(`<f>"${word}"</f><v>${word}</v>`))
  assert.match(parts['xl/worksheets/sheet2.xml'], new RegExp(`Ответственный: ${word}</t>`))
  assert.match(parts['xl/comments1.xml'], new RegExp(`<author>${word}</author>`))
})

test('renames sheet references and preserves hidden state and numeric values', () => {
  const workbook = inspectWorkbook(sampleWorkbook())
  const parts = exportedParts(workbook, workbook.candidates)
  const word = parts['xl/workbook.xml'].match(/name="(\p{L}+)" sheetId="2" state="hidden"/u)?.[1]
  assert.ok(word)
  assert.notEqual(word, 'Маяк')
  assert.match(parts['xl/worksheets/sheet1.xml'], new RegExp(`<f>'${word}'!B1\\+1</f><v>43</v>`))
  assert.match(parts['xl/worksheets/sheet1.xml'], /<v>45292<\/v>/)
  assert.match(parts['xl/worksheets/sheet2.xml'], new RegExp(`Договор с ${word}</t>`))
})

test('applies manual choices at word boundaries without cascading replacements', () => {
  const workbook = inspectWorkbook(sampleWorkbook())
  const parts = exportedParts(workbook, ['Небула', 'Лунный проект'])
  const first = parts['xl/worksheets/sheet2.xml'].match(/Код (\p{L}+) и НебулаПлюс/u)?.[1]
  assert.ok(first)
  assert.notEqual(first, 'Небула')
  const second = parts['xl/worksheets/sheet1.xml'].match(/r="A2"[^>]*><is><t>(\p{L}+)/u)?.[1]
  assert.ok(second)
  assert.notEqual(first, second)
  assert.match(parts['xl/worksheets/sheet2.xml'], /Договор с ООО «Маяк»/)
})

test('rejects invalid archives and names the download', () => {
  assert.throws(() => inspectWorkbook(new Uint8Array([0, 1, 2])), /\.xlsx/)
  assert.equal(outputName('Отчёт за год.XLSX'), 'Отчёт за год_anonimated.xlsx')
})

test('finds lowercase legal forms without including sentence punctuation', () => {
  const phrase = 'Договор с ооо Маяк. Акт готов.'
  const comments = '<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><commentList><comment ref="B1" authorId="0"><text><t>' + phrase + '</t></text></comment></commentList></comments>'
  const workbook = inspectWorkbook(sampleWorkbook({ 'xl/comments1.xml': comments }))
  assert.ok(workbook.candidates.includes('ооо Маяк'))
  assert.match(exportedParts(workbook, ['ооо Маяк'])['xl/comments1.xml'], /Договор с \p{L}+\. Акт готов\./u)
})

test('finds abbreviated and declined state corporation names in cell text', () => {
  const phrase = 'для Государственной корпорации "РОСПАНОС"'
  const workbook = inspectWorkbook(sampleWorkbook({
    'xl/worksheets/sheet2.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">' +
      '<c r="A1" t="inlineStr"><is><t>' + phrase + '</t></is></c>' +
      '<c r="B1" t="inlineStr"><is><t>Госкорпорация РОСПАНОС</t></is></c>' +
      '</row></sheetData></worksheet>',
  }))
  const names = ['Государственной корпорации "РОСПАНОС"', 'Госкорпорация РОСПАНОС']
  for (const name of names) assert.ok(workbook.candidates.includes(name), name)
  const sheet = exportedParts(workbook, workbook.candidates)['xl/worksheets/sheet2.xml']
  assert.match(sheet, /<t>для \p{L}+<\/t>/u)
  assert.match(sheet, /r="B1"[^>]*><is><t>\p{L}+<\/t>/u)
  assert.doesNotMatch(sheet, /РОСПАНОС/)
})

test('replaces names in threaded comments and their author records', () => {
  const ns = 'http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments'
  const comments = '<ThreadedComments xmlns="' + ns + '"><threadedComment ref="A1" personId="p1"><text>Автор: Александра Волкова</text><mentions><mention startIndex="7" length="19" personId="p1"/></mentions></threadedComment></ThreadedComments>'
  const people = '<personList xmlns="' + ns + '"><person id="p1" displayName="Александра Волкова"/></personList>'
  const workbook = inspectWorkbook(sampleWorkbook({
    'xl/threadedComments/threadedComment1.xml': comments,
    'xl/persons/person.xml': people,
  }))
  assert.ok(workbook.candidates.includes('Александра Волкова'))
  const parts = exportedParts(workbook, ['Александра Волкова'])
  const word = parts['xl/persons/person.xml'].match(/displayName="(\p{L}+)"/u)?.[1]
  assert.ok(word)
  assert.ok(parts['xl/threadedComments/threadedComment1.xml'].includes('Автор: ' + word))
  assert.doesNotMatch(parts['xl/threadedComments/threadedComment1.xml'], /<mentions>/)
})
