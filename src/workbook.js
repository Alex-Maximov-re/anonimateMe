import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { automaticNames, isNameHeader, isNameValue, makeReplacer, normalize } from './names.js'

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
const linkedContent = /(?:externalLink|pivotCache|slicerCache|queryTable|connections|embeddings|media|activeX|model|customXml|vbaProject|_xmlsignatures|persons\/)/i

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

function writeRichText(container, replacer) {
  const runs = richRuns(container)
  const edits = replacer.edits(runs.map(node => node.textContent).join(''))
  if (!edits.length) return false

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
      fields.push({ node, identify: ['creator', 'lastModifiedBy', 'Company', 'Manager', 'author'].includes(name) })
    } else if (main && name === 'hyperlink') {
      for (const attribute of ['display', 'tooltip']) {
        if (node.hasAttribute(attribute)) fields.push({ node, attribute })
      }
      if (node.hasAttribute('location')) formulas.push({ node, attribute: 'location' })
    } else if ((main || root.localName === 'chartSpace' ||
      /spreadsheetml\/20/.test(node.namespaceURI ?? '')) && formulaElements.has(name)) {
      formulas.push({ node })
    } else if (name === 'person' && parent === 'personList' && node.hasAttribute('displayName')) {
      fields.push({ node, attribute: 'displayName', identify: true })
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

function readColumnNames(sheet, sharedStrings, add) {
  const nameColumns = new Set()
  for (const cell of elements(sheet, 'c')) {
    const column = cell.getAttribute('r').match(/^[A-Z]+/)?.[0]
    if (!column) continue
    const type = cell.getAttribute('t')
    const value = children(cell, 'v')[0]?.textContent
    const inline = children(cell, 'is')[0]
    const text = type === 's' && value !== undefined ? sharedStrings[Number(value)]
      : type === 'inlineStr' && inline ? getRichText(inline) : type === 'str' ? value : undefined
    if (!text) continue
    if (isNameHeader(text)) nameColumns.add(column)
    else if (nameColumns.has(column) && isNameValue(text)) add(text)
  }
}

function analyze(documents) {
  const candidates = new Map()
  const sheetNames = []
  const sheets = []
  const sharedStrings = []
  const add = value => {
    const key = normalize(value)
    if (key && !candidates.has(key)) candidates.set(key, value.trim().replace(/\s+/gu, ' '))
  }
  const scan = text => automaticNames(text).forEach(add)
  let hasWorkbook = false

  for (const document of documents.values()) {
    const root = document.documentElement
    if (spreadsheetNamespaces.has(root.namespaceURI)) {
      if (root.localName === 'workbook') hasWorkbook = true
      if (root.localName === 'worksheet') sheets.push(document)
      if (root.localName === 'sst') {
        for (const item of children(root, 'si')) sharedStrings.push(getRichText(item))
      }
    }
    const part = collectFields(document)
    for (const field of part.fields) {
      const value = read(field)
      if (field.identify && isNameValue(value)) add(value)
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
  if (!hasWorkbook || !sheetNames.length) throw new Error('Файл не содержит книгу Excel .xlsx.')
  for (const sheet of sheets) readColumnNames(sheet, sharedStrings, add)
  return { candidates: Array.from(candidates.values()), sheetNames }
}

function exportArchive(archive, names, originalSheetNames, candidates) {
  const replacer = makeReplacer(names, [...originalSheetNames, ...candidates])
  const documents = loadDocuments(archive)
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
    let changed = false
    const part = collectFields(document)
    for (const node of part.sheetNames) {
      const updated = renamedSheets.get(node.getAttribute('name').toLowerCase())
      if (updated) {
        node.setAttribute('name', updated)
        changed = true
      }
    }
    for (const node of part.rich) {
      if (writeRichText(node, replacer)) changed = true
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
  const { candidates, sheetNames } = analyze(loadDocuments(archive))
  return {
    candidates,
    sheetCount: sheetNames.length,
    hasAdditionalContent: Object.keys(archive).some(path => linkedContent.test(path)),
    export: names => exportArchive(archive, names, sheetNames, candidates),
  }
}

export function outputName(name) {
  return name.replace(/\.xlsx$/i, '') + '_anonimated.xlsx'
}
