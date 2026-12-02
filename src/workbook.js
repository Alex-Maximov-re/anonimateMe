import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { classifyHeading, labeledData, maskDigits } from './classification.js'
import { automaticNames, isNameValue, makeReplacer, normalize } from './names.js'

export const MAX_FILE_SIZE = 25 * 1024 * 1024
const MAX_UNPACKED_SIZE = 100 * 1024 * 1024
const spreadsheetNamespaces = new Set([
  'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  'http://purl.oclc.org/ooxml/spreadsheetml/main',
])
const formulaElements = new Set([
  'f', 'formula', 'formula1', 'formula2', 'definedName',
  'calculatedColumnFormula', 'totalsRowFormula',
])
const formulaToken = /"(?:[^"]|"")*"|'(?:[^']|'')+'(?=!)|(?<![\p{L}\p{N}_.\]])[\p{L}\p{N}_.]+(?::[\p{L}\p{N}_.]+)?(?=!)/gu
const numericValue = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?\s*$/u
const linkedContent = /(?:externalLink|pivotCache|slicerCache|queryTable|connections|embeddings|media|activeX|model|customXml|vbaProject|_xmlsignatures|persons\/|charts\/)/i

function elements(node, name) {
  return Array.from(node.getElementsByTagNameNS('*', name))
}

function children(node, name) {
  return Array.from(node.childNodes).filter(child => child.nodeType === 1 && child.localName === name)
}

function unpack(bytes) {
  if (bytes.byteLength > MAX_FILE_SIZE) {
    throw new Error('Файл превышает 25 МБ.')
  }
  try {
    let total = 0
    return unzipSync(bytes, {
      filter(entry) {
        total += entry.originalSize
        if (total > MAX_UNPACKED_SIZE) throw new RangeError()
        return true
      },
    })
  } catch (error) {
    if (error instanceof RangeError) throw new Error('Книга слишком велика после распаковки.')
    throw new Error('Не удалось открыть книгу .xlsx. Проверьте формат и защиту паролем.')
  }
}

function loadDocuments(archive) {
  const parser = new DOMParser({ onError(level, message) { throw new Error(message) } })
  const documents = new Map()
  for (const [path, bytes] of Object.entries(archive)) {
    if (!/\.xml$/i.test(path)) continue
    try {
      const charset = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
        : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8'
      const xml = new TextDecoder(charset, { fatal: true }).decode(bytes)
      if (/<!DOCTYPE\b/i.test(xml)) throw new Error()
      documents.set(path, parser.parseFromString(xml, 'application/xml'))
    } catch {
      throw new Error('В книге .xlsx есть повреждённая или неподдерживаемая часть XML.')
    }
  }
  return documents
}

function richRuns(container) {
  return Array.from(container.childNodes).flatMap(node => {
    if (node.localName === 't') return [node]
    return node.localName === 'r' ? children(node, 't') : []
  })
}

function getRichText(container) {
  return richRuns(container).map(node => node.textContent).join('')
}

function writeRichText(container, edits) {
  if (!edits.length) return false

  const runs = richRuns(container)
  let start = 0
  let editIndex = 0
  for (const run of runs) {
    const text = run.textContent
    const end = start + text.length
    let cursor = start
    let result = ''
    while (edits[editIndex]?.start < end) {
      const edit = edits[editIndex]
      if (edit.start >= start) {
        result += text.slice(cursor - start, edit.start - start) + edit.value
      }
      cursor = edit.end
      if (cursor > end) break
      editIndex++
    }
    if (cursor < end) result += text.slice(cursor - start)
    if (result !== text) {
      run.textContent = result
      if (/^\s|\s$/u.test(result)) {
        run.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
      }
    }
    start = end
  }
  for (const phonetic of children(container, 'rPh')) container.removeChild(phonetic)
  return true
}

function collectFields(document) {
  const root = document.documentElement
  const fields = []
  const formulas = []
  const rich = []
  const sheetNames = []
  const spreadsheet = spreadsheetNamespaces.has(root.namespaceURI)

  for (const node of elements(document, '*')) {
    const name = node.localName
    const parent = node.parentNode.localName
    const main = spreadsheetNamespaces.has(node.namespaceURI)

    if (spreadsheet && root.localName === 'workbook' && name === 'sheet' && parent === 'sheets') {
      sheetNames.push(node)
    } else if (main && (name === 'si' || name === 'is' || (name === 'text' && parent === 'comment'))) {
      rich.push(node)
    } else if ((main && name === 'v' && parent === 'c' && node.parentNode.getAttribute('t') === 'str') ||
      (main && (name === 'author' || /^(?:odd|even|first)(?:Header|Footer)$/.test(name))) ||
      (['coreProperties', 'Properties'].includes(root.localName) && !elements(node, '*').length) ||
      (root.localName === 'chartSpace' && (name === 't' || (name === 'v' && parent === 'pt')))) {
      const identify = name === 'Company' ? 'organizations' :
        ['creator', 'lastModifiedBy', 'Manager', 'author'].includes(name) ? 'people' : undefined
      fields.push({ node, identify })
    } else if (main && name === 'hyperlink') {
      for (const attribute of ['display', 'tooltip']) {
        if (node.hasAttribute(attribute)) fields.push({ node, attribute })
      }
      if (node.hasAttribute('location')) formulas.push({ node, attribute: 'location' })
    } else if ((main || root.localName === 'chartSpace' ||
      /spreadsheetml\/20/.test(node.namespaceURI ?? '')) && formulaElements.has(name)) {
      formulas.push({ node })
    } else if (name === 'person' && parent === 'personList' && node.hasAttribute('displayName')) {
      fields.push({ node, attribute: 'displayName', identify: 'people' })
    } else if (name === 'text' && parent === 'threadedComment') {
      fields.push({ node, mentions: children(node.parentNode, 'mentions') })
    }
  }
  return { fields, formulas, rich, sheetNames }
}

function read({ node, attribute }) {
  return attribute ? node.getAttribute(attribute) : node.textContent
}

function write({ node, attribute, mentions }, value) {
  if (attribute) node.setAttribute(attribute, value)
  else node.textContent = value
  // Mention offsets refer to characters in the original comment text.
  for (const mentionList of mentions ?? []) node.parentNode.removeChild(mentionList)
}

function literal(token) {
  return token.slice(1, -1).replaceAll('""', '"')
}

function rewriteFormula(text, replacer, renamedSheets) {
  return text.replace(formulaToken, token => {
    if (token.startsWith('"')) return '"' + replacer.replace(literal(token)).replaceAll('"', '""') + '"'
    const quoted = token.startsWith("'")
    const reference = quoted ? token.slice(1, -1).replaceAll("''", "'") : token
    if (reference.startsWith('[')) return token
    const rewritten = reference.split(':').map(sheet => renamedSheets.get(sheet.toLowerCase()) ?? sheet).join(':')
    return rewritten === reference ? token : "'" + rewritten.replaceAll("'", "''") + "'"
  })
}

function sheetParts(documents) {
  const sheets = []
  let sharedStrings = []
  let workbook
  let dateStyles = []
  for (const document of documents.values()) {
    const root = document.documentElement
    if (!spreadsheetNamespaces.has(root.namespaceURI)) continue
    if (root.localName === 'workbook') workbook = root
    if (root.localName === 'worksheet') sheets.push(document)
    if (root.localName === 'sst') sharedStrings = children(root, 'si').map(node => ({ node, text: getRichText(node) }))
    if (root.localName === 'styleSheet') {
      const customDates = new Set(elements(root, 'numFmt').filter(format => {
        const code = format.getAttribute('formatCode').replace(/"[^"]*"|\\.|_.|\*./gu, '')
        return /\[(?:h+|m+|s+)\]|[ymdhs]/iu.test(code.replace(/\[(?![hms]+\])[^\]]+\]/giu, ''))
      }).map(format => Number(format.getAttribute('numFmtId'))))
      const cellFormats = children(root, 'cellXfs')[0]
      dateStyles = cellFormats ? children(cellFormats, 'xf').map(format => {
        const id = Number(format.getAttribute('numFmtId'))
        return (id >= 14 && id <= 22) || (id >= 27 && id <= 36) ||
          (id >= 45 && id <= 47) || (id >= 50 && id <= 58) || customDates.has(id)
      }) : []
    }
  }
  return { sheets, sharedStrings, workbook, dateStyles }
}

function readCell(cell, { sharedStrings, dateStyles }) {
  const type = cell.getAttribute('t')
  const value = children(cell, 'v')[0]
  const raw = value?.textContent
  const inline = children(cell, 'is')[0]
  const shared = type === 's' && raw !== undefined ? sharedStrings[Number(raw)] : undefined
  const formula = children(cell, 'f')[0]
  const number = (!type || type === 'n') && numericValue.test(raw ?? '')
  const date = type === 'd' || (number && dateStyles[Number(cell.getAttribute('s') || 0)])
  const text = shared ? shared.text : inline ? getRichText(inline)
    : type === 'str' || number ? raw : undefined
  const column = cell.getAttribute('r').match(/^[A-Z]+/u)?.[0]
  return { cell, column, value, inline, shared, formula, number, date, text, heading: text && !number && classifyHeading(text) }
}

function scanCells(parts, visit) {
  for (const sheet of parts.sheets) {
    const columns = new Map()
    let previousRow = 0
    for (const row of elements(sheet, 'row')) {
      const rowNumber = Number(row.getAttribute('r'))
      const cells = children(row, 'c').map(cell => readCell(cell, parts))
      if ((previousRow && rowNumber > previousRow + 1) || cells.every(item => !item.text)) columns.clear()
      previousRow = rowNumber
      for (let index = 0; index < cells.length; index++) {
        const item = cells[index]
        const { column } = item
        const text = item.text?.trim()
        const hits = []
        if (column && text && !item.date && !item.formula) {
          if (item.heading) {
            const next = cells[index + 1]
            const isPairedValue = item.heading.kind === 'data' && next?.text && !next.heading &&
              !next.date && !next.formula && (next.number || /\d|@|https?:/iu.test(next.text) ||
                (item.heading.wholeText && /[:=]\s*$/u.test(text))) &&
              item.heading.accepts?.(next.text.trim()) !== false &&
              !columns.has(next.column)
            if (isPairedValue) {
              next.inlineHeading = item.heading
              if (item.heading.series) {
                for (let offset = index + 2; offset < cells.length; offset++) {
                  const period = cells[offset]
                  if (period.date || !period.number || columns.has(period.column)) break
                  period.inlineHeading = item.heading
                }
              }
              columns.delete(column)
            } else {
              columns.set(column, item.heading)
            }
          } else {
            hits.push(...labeledData(item.text))
            const heading = item.inlineHeading ?? columns.get(column)
            if (heading && !hits.length && heading.accepts?.(text) !== false &&
              (heading.kind === 'data' ? (item.number || isNameValue(text) || /\d/u.test(text)) : !item.number && isNameValue(text))) {
              const start = item.text.indexOf(text)
              hits.push({ ...heading, value: text, start, end: start + text.length })
            }
          }
        }
        visit(item, hits)
      }
    }
  }
}

function analyze(documents) {
  const names = new Map()
  const data = new Map()
  const sheetNames = []
  const add = (value, category, kind = 'name', wholeText = false) => {
    const key = normalize(value)
    const index = kind === 'name' ? names : data
    const id = kind === 'name' ? key : category + ':' + key
    if (key && !index.has(id)) index.set(id, { category, kind, wholeText, value: value.trim().replace(/\s+/gu, ' ') })
  }
  const scan = text => {
    for (const [category, matches] of Object.entries(automaticNames(text))) {
      for (const value of matches) add(value, category)
    }
  }

  for (const document of documents.values()) {
    const part = collectFields(document)
    for (const field of part.fields) {
      const value = read(field)
      if (field.identify && isNameValue(value) && !classifyHeading(value)) add(value, field.identify)
      else scan(value)
    }
    for (const node of part.rich) scan(getRichText(node))
    for (const node of part.sheetNames) {
      const name = node.getAttribute('name')
      sheetNames.push(name)
      scan(name)
    }
    for (const field of part.formulas) {
      for (const match of read(field).matchAll(formulaToken)) {
        if (match[0].startsWith('"')) scan(literal(match[0]))
      }
    }
  }
  const parts = sheetParts(documents)
  if (!parts.workbook || !sheetNames.length) throw new Error('Файл не содержит книгу Excel .xlsx.')
  scanCells(parts, (_cell, hits) => {
    for (const hit of hits) add(hit.value, hit.category, hit.kind, hit.wholeText)
  })
  const groups = { organizations: [], people: [], accounting: [] }
  for (const index of [names, data]) {
    for (const item of index.values()) groups[item.category].push(item)
  }
  return { groups, candidates: Array.from(names.values(), item => item.value), sheetNames }
}

function dataKey({ category, value }) {
  return category + ':' + normalize(value)
}

function createSiblingElement(node, name) {
  return node.ownerDocument.createElementNS(node.namespaceURI, node.prefix ? node.prefix + ':' + name : name)
}

function markForRecalculation(parts, changed) {
  for (const sheet of parts.sheets) {
    for (const cell of elements(sheet, 'c')) {
      if (!children(cell, 'f').length) continue
      const cached = children(cell, 'v')[0]
      if (cached) {
        cell.removeChild(cached)
        changed.add(sheet)
      }
    }
  }
  const { workbook } = parts
  let settings = children(workbook, 'calcPr')[0]
  if (!settings) {
    settings = createSiblingElement(workbook, 'calcPr')
    const later = new Set(['oleSize', 'customWorkbookViews', 'pivotCaches', 'smartTagPr', 'smartTagTypes',
      'webPublishing', 'fileRecoveryPr', 'webPublishObjects', 'extLst'])
    const next = Array.from(workbook.childNodes).find(node => later.has(node.localName))
    workbook.insertBefore(settings, next ?? null)
  }
  settings.setAttribute('fullCalcOnLoad', '1')
  changed.add(workbook.ownerDocument)
}

function replaceBusinessData(documents, selected) {
  const changed = new Set()
  if (!selected.length) return changed
  const parts = sheetParts(documents)
  const useDigits = item => numericValue.test(item.value) || (!item.wholeText && /\d/u.test(item.value))
  const fallback = makeReplacer(selected.filter(item => !useDigits(item)).map(item => item.value), [])
  const replacements = new Map()
  const manual = new Map()
  for (const item of selected) {
    const replacement = useDigits(item) ? maskDigits(item.value) : fallback.replace(item.value)
    if (item.kind === 'manual') manual.set(normalize(item.value), replacement)
    else replacements.set(dataKey(item), replacement)
  }

  const affectedShared = new Map()
  const sharedUses = new Map()
  scanCells(parts, (cell, hits) => {
    if (cell.shared) sharedUses.set(cell.shared, (sharedUses.get(cell.shared) ?? 0) + 1)
    if (!cell.text || cell.heading || cell.date || cell.formula) return
    const value = manual.get(normalize(cell.text))
    const edits = value === undefined ? hits.filter(hit => hit.kind === 'data').flatMap(hit => {
      const replacement = replacements.get(dataKey(hit))
      return replacement === undefined ? [] : [{ start: hit.start, end: hit.end, value: replacement }]
    }) : [{ start: 0, end: cell.text.length, value }]
    if (!edits.length) return
    edits.sort((a, b) => a.start - b.start || b.end - a.end)
    const disjoint = []
    for (const edit of edits) {
      if (!disjoint.length || edit.start >= disjoint.at(-1).end) disjoint.push(edit)
    }

    if (cell.shared) {
      const inline = createSiblingElement(cell.cell, 'is')
      for (const child of Array.from(cell.shared.node.childNodes)) inline.appendChild(child.cloneNode(true))
      writeRichText(inline, disjoint)
      cell.cell.replaceChild(inline, cell.value)
      cell.cell.setAttribute('t', 'inlineStr')
      const entry = affectedShared.get(cell.shared) ?? { count: 0, edits: disjoint }
      entry.count++
      affectedShared.set(cell.shared, entry)
    } else if (cell.inline) {
      writeRichText(cell.inline, disjoint)
    } else {
      let updated = cell.text
      for (const { start, end, value } of disjoint.reverse()) updated = updated.slice(0, start) + value + updated.slice(end)
      cell.value.textContent = updated
    }
    changed.add(cell.cell.ownerDocument)
  })

  for (const [shared, entry] of affectedShared) {
    if (entry.count === sharedUses.get(shared)) writeRichText(shared.node, entry.edits)
    const table = shared.node.parentNode
    table.removeAttribute('count')
    table.removeAttribute('uniqueCount')
    changed.add(table.ownerDocument)
  }
  if (changed.size) markForRecalculation(parts, changed)
  return changed
}

function exportArchive(archive, selections, originalSheetNames, candidates) {
  const names = selections.flatMap(item => typeof item === 'string' ? [item] : item.kind === 'name' ? [item.value] : [])
  const replacer = makeReplacer(names, [...originalSheetNames, ...candidates])
  const documents = loadDocuments(archive)
  const changedDocuments = replaceBusinessData(documents, selections.filter(item =>
    typeof item !== 'string' && (item.kind === 'data' || item.kind === 'manual'),
  ))
  const renamedSheets = new Map()
  const occupied = new Set(originalSheetNames.map(name => name.toLowerCase()))
  for (const name of originalSheetNames) {
    let updated = replacer.replace(name)
    if (name === updated) continue
    if (updated.length > 31 || occupied.has(updated.toLowerCase())) {
      const base = updated.slice(0, 27).replace(/'$/, '')
      let suffix = 2
      do {
        const serial = String(suffix++)
        updated = base.slice(0, 30 - serial.length) + ' ' + serial
      } while (occupied.has(updated.toLowerCase()))
    }
    occupied.add(updated.toLowerCase())
    renamedSheets.set(name.toLowerCase(), updated)
  }

  const output = { ...archive }
  const serializer = new XMLSerializer()
  for (const [path, document] of documents) {
    let changed = changedDocuments.has(document)
    const part = collectFields(document)
    for (const node of part.sheetNames) {
      const updated = renamedSheets.get(node.getAttribute('name').toLowerCase())
      if (updated) {
        node.setAttribute('name', updated)
        changed = true
      }
    }
    for (const node of part.rich) {
      if (writeRichText(node, replacer.edits(getRichText(node)))) changed = true
    }
    for (const [fields, replace] of [
      [part.fields, replacer.replace],
      [part.formulas, text => rewriteFormula(text, replacer, renamedSheets)],
    ]) {
      for (const field of fields) {
        const original = read(field)
        const replacement = replace(original)
        if (original !== replacement) {
          write(field, replacement)
          changed = true
        }
      }
    }
    if (changed) {
      const xml = serializer.serializeToString(document)
      output[path] = strToU8(xml.replace(/^(<\?xml\b[^?]*\bencoding\s*=\s*['"])[^'"]+/i, '$1UTF-8'))
    }
  }
  return zipSync(output)
}

export function inspectWorkbook(bytes) {
  const archive = unpack(bytes)
  if (!Object.hasOwn(archive, '[Content_Types].xml')) throw new Error('Файл не содержит книгу Excel .xlsx.')
  const { candidates, groups, sheetNames } = analyze(loadDocuments(archive))
  return {
    candidates,
    groups,
    sheetCount: sheetNames.length,
    hasAdditionalContent: Object.keys(archive).some(path => linkedContent.test(path)),
    export: names => exportArchive(archive, names, sheetNames, candidates),
  }
}

export function outputName(name) {
  return name.replace(/\.xlsx$/i, '') + '_anonimated.xlsx'
}
