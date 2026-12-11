import assert from 'node:assert/strict'
import test from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { inspectWorkbook, outputName } from '../src/workbook.js'
import { sampleWorkbook } from './fixture.mjs'

function exportedParts(workbook, names) {
  const parts = unzipSync(workbook.export(names))
  return Object.fromEntries(Object.entries(parts).map(([name, bytes]) => [name, strFromU8(bytes)]))
}

test('masks a business group name inside a report caption', () => {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const workbook = inspectWorkbook(sampleWorkbook({
    'xl/worksheets/sheet2.xml': '<worksheet xmlns="' + ns + '"><sheetData><row r="1">' +
      '<c r="A1" t="inlineStr"><is><t>По контрагентам, входящим в Группу РусГидро (с НДС)</t></is></c>' +
      '<c r="B1" t="inlineStr"><is><t>Данные РусГидро и группы поставщиков</t></is></c>' +
      '</row></sheetData></worksheet>',
  }))
  const organizations = workbook.groups.organizations
  assert.ok(organizations.some(item => item.value === 'РусГидро'))
  assert.ok(!organizations.some(item => /поставщиков/i.test(item.value)))
  const sheet = exportedParts(workbook, organizations)['xl/worksheets/sheet2.xml']
  const replacement = sheet.match(/в Группу (\p{L}+) \(с НДС\)/u)?.[1]
  assert.ok(replacement && replacement !== 'РусГидро')
  assert.ok(sheet.includes('Данные ' + replacement + ' и группы поставщиков'))
})

test('excludes report captions and short numbers from company matches', () => {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const rows = [
    ['Организация', 'ИНН', 'Реквизиты', 'ОКВЭД', 'БИК'],
    ['Северный завод', '7701234567', 'КПП: 770101001', '62.01', 'HSBKKZKX'],
    ['Топливо - Уголь', '2', 'Топливо - Мазут'],
    ['Топливо - Дизтопливо', 'ИНН: 2', 'Топливо - Прочее (в том числе торф и пр.)'],
    ['Прочие', '', 'Сворачивание НДС по авансам, полученным от иных контрагентов'],
    ['Сворачивание НДС по авансам, полученным от иных контрагентов'],
    ['ООО «Топливо - Уголь»'],
  ]
  const sheet = '<worksheet xmlns="' + ns + '"><sheetData>' + rows.map((row, i) =>
    '<row r="' + (i + 1) + '">' + row.map((value, j) => value
      ? '<c r="' + 'ABCDE'[j] + (i + 1) + '" t="inlineStr"><is><t>' + value + '</t></is></c>' : '',
    ).join('') + '</row>',
  ).join('') + '</sheetData></worksheet>'
  const workbook = inspectWorkbook(sampleWorkbook({ 'xl/worksheets/sheet2.xml': sheet }))
  const names = workbook.groups.organizations.map(item => item.value)
  for (const [name, code] of [['Северный завод', '7701234567'], ['ООО «Топливо - Уголь»', '770101001']]) {
    assert.ok(names.includes(name) && names.includes(code))
  }
  assert.ok(names.includes('62.01') && names.includes('HSBKKZKX'))
  assert.ok(!names.some(value => /^топливо|^прочие$|^сворачивание|^2$/iu.test(value)), names.join(', '))
  const output = exportedParts(workbook, workbook.groups.organizations)['xl/worksheets/sheet2.xml']
  assert.match(output, /<t>Топливо - Уголь<\/t>/)
  assert.match(output, /<t>ИНН: 2<\/t>/)
})

test('ends a company column at a new section or a skipped blank row', () => {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const rows = [[1, 'Организация'], [2, 'Северный завод'], [3, 'Статья затрат'], [4, 'Электроэнергия'],
    [6, 'Организация'], [7, 'Южный завод'], [10, 'Арендная плата']]
  const sheet = '<worksheet xmlns="' + ns + '"><sheetData>' + rows.map(([row, value]) =>
    '<row r="' + row + '"><c r="A' + row + '" t="inlineStr"><is><t>' + value + '</t></is></c></row>',
  ).join('') + '</sheetData></worksheet>'
  const workbook = inspectWorkbook(sampleWorkbook({ 'xl/worksheets/sheet2.xml': sheet }))
  const names = workbook.groups.organizations.map(item => item.value)
  assert.ok(names.includes('Северный завод') && names.includes('Южный завод'))
  assert.ok(!names.some(value => /статья затрат|электроэнергия|арендная плата/iu.test(value)), names.join(', '))
})

test('groups contextual business data and keeps selected numbers numeric', () => {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const sheet = '<worksheet xmlns="' + ns + '"><sheetData>' +
    '<row r="1">' + ['ИНН', 'Сумма', 'Артикул', 'Организация', 'ФИО', 'Дата', 'Комментарий'].map(
      (label, i) => '<c r="' + 'ABCDEFG'[i] + '1" t="inlineStr"><is><t>' + label + '</t></is></c>',
    ).join('') + '</row><row r="2">' +
    '<c r="A2"><v>7701234567</v></c><c r="B2" s="1"><v>1234.50</v></c>' +
    '<c r="C2" t="inlineStr"><is><t>SKU-0017</t></is></c>' +
    '<c r="D2" t="inlineStr"><is><t>Северный завод</t></is></c>' +
    '<c r="E2" t="inlineStr"><is><t>Анна Волкова</t></is></c>' +
    '<c r="F2"><v>45292</v></c><c r="G2"><v>1234.50</v></c></row>' +
    '<row r="3"><c r="B3" s="2"><v>45293</v></c><c r="G3"><f>B2*2</f><v>2469</v></c>' +
    '<c r="H3" t="inlineStr"><is><t>Договор № АБ-17/24; ИНН: 7701234567</t></is></c></row>' +
    '</sheetData></worksheet>'
  const workbook = inspectWorkbook(sampleWorkbook({
    'xl/worksheets/sheet2.xml': sheet,
    'xl/styles.xml': '<styleSheet xmlns="' + ns + '"><cellXfs><xf numFmtId="0"/><xf numFmtId="2"/><xf numFmtId="14"/></cellXfs></styleSheet>',
  }))
  const values = key => workbook.groups[key].map(item => item.value)
  assert.ok(values('organizations').includes('Северный завод'))
  assert.ok(values('organizations').includes('7701234567'))
  assert.ok(values('people').includes('Анна Волкова'))
  assert.ok(values('accounting').includes('1234.50'))
  assert.ok(values('accounting').includes('SKU-0017'))
  assert.ok(values('accounting').includes('АБ-17/24'))
  assert.ok(!values('accounting').includes('45293'))
  const parts = exportedParts(workbook, [...workbook.groups.organizations, ...workbook.groups.accounting])
  const output = parts['xl/worksheets/sheet2.xml']
  const inn = output.match(/r="A2"><v>(\d{10})<\/v>/)?.[1]
  assert.ok(inn)
  assert.doesNotMatch(output, /7701234567|SKU-0017|АБ-17\/24|Северный завод/)
  assert.ok(output.includes('ИНН: ' + inn))
  assert.match(output, /r="B2" s="1"><v>\d{4}\.\d{2}<\/v>/)
  assert.doesNotMatch(output, /r="B2" s="1"><v>1234\.50/)
  assert.match(output, /Анна Волкова/)
  assert.match(output, /<v>45292<\/v>/)
  assert.match(output, /<v>45293<\/v>/)
  assert.match(output, /r="G2"><v>1234\.50<\/v>/)
  assert.match(output, /<f>B2\*2<\/f>/)
  assert.doesNotMatch(output, /<v>2469<\/v>/)
  assert.match(parts['xl/workbook.xml'], /fullCalcOnLoad="1"/)
})

test('keeps an unselected cell that shares a string with a business identifier', () => {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const workbook = inspectWorkbook(sampleWorkbook({
    'xl/sharedStrings.xml': '<sst xmlns="' + ns + '" count="2" uniqueCount="1"><si><r><rPr><b/></rPr><t>0017</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="' + ns + '"><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>Артикул</t></is></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="s"><v>0</v></c></row></sheetData></worksheet>',
  }))
  const parts = exportedParts(workbook, workbook.groups.accounting)
  assert.match(parts['xl/worksheets/sheet1.xml'], /r="A2" t="inlineStr"><is><r><rPr><b\/><\/rPr><t>00\d{2}/)
  assert.doesNotMatch(parts['xl/worksheets/sheet1.xml'], /<t>0017<\/t>/)
  assert.match(parts['xl/worksheets/sheet1.xml'], /r="B2" t="s"><v>0<\/v>/)
  assert.match(parts['xl/sharedStrings.xml'], /<t>0017<\/t>/)
})

test('finds reporting rows across periods and keeps period headings out of the list', () => {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const workbook = inspectWorkbook(sampleWorkbook({
    'xl/worksheets/sheet2.xml': '<worksheet xmlns="' + ns + '"><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>Показатель</t></is></c><c r="B1"><v>2024</v></c><c r="C1"><v>2025</v></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>Выручка</t></is></c><c r="B2"><v>7000</v></c><c r="C2"><v>8000</v></c></row>' +
      '</sheetData></worksheet>',
  }))
  const values = workbook.groups.accounting.map(item => item.value)
  assert.ok(values.includes('7000'))
  assert.ok(values.includes('8000'))
  assert.ok(!values.includes('2024') && !values.includes('2025'))
})

test('recognizes full Russian and trailing foreign legal forms', () => {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const workbook = inspectWorkbook(sampleWorkbook({
    'xl/worksheets/sheet2.xml': '<worksheet xmlns="' + ns + '"><sheetData><row r="1">' +
      '<c r="A1" t="inlineStr"><is><t>от Общества с ограниченной ответственностью «Волна»</t></is></c>' +
      '<c r="B1" t="inlineStr"><is><t>Client: Harbor Works Ltd.</t></is></c></row></sheetData></worksheet>',
  }))
  const names = workbook.groups.organizations.map(item => item.value)
  assert.ok(names.includes('Общества с ограниченной ответственностью «Волна»'))
  assert.ok(names.includes('Harbor Works Ltd.'))
})

test('masks company contact details as whole values', () => {
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const workbook = inspectWorkbook(sampleWorkbook({
    'xl/worksheets/sheet2.xml': '<worksheet xmlns="' + ns + '"><sheetData><row r="1">' +
      '<c r="A1" t="inlineStr"><is><t>Юридический адрес: Москва, улица Полевая, дом 7; Сайт компании: https://company7.example</t></is></c>' +
      '<c r="B1" t="inlineStr"><is><t>Телефон компании</t></is></c>' +
      '</row><row r="2"><c r="B2"><v>79991234567</v></c></row></sheetData></worksheet>',
  }))
  const output = exportedParts(workbook, workbook.groups.organizations)['xl/worksheets/sheet2.xml']
  assert.match(output, /Юридический адрес: \p{L}+; Сайт компании: \p{L}+<\/t>/u)
  assert.match(output, /r="B2"><v>\d{11}<\/v>/)
  assert.doesNotMatch(output, /79991234567/)
})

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
