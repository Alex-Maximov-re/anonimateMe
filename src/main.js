import { version } from '../package.json'
import { normalize } from './names.js'
import './style.css'

const byId = id => document.getElementById(id)
const [major, minor, patch] = version.split('.')
byId('app-version').textContent = 'v ' + [major, minor.padStart(2, '0'), patch.padStart(2, '0')].join('.')

const input = byId('file')
const drop = byId('drop')
const picked = byId('picked')
const anonymize = byId('anonymize')
const review = byId('review')
const download = byId('download')
const status = byId('status')
const downloadStatus = byId('download-status')
const error = byId('error')
const phrase = byId('phrase')
const phraseGroup = byId('phrase-group')
const panels = new Map(Array.from(document.querySelectorAll('[data-group]'), panel => [
  panel.dataset.group, {
    choices: new Map(),
    list: panel.querySelector('.match-list'),
    toggle: panel.querySelector('.match-toggle'),
    empty: panel.querySelector('.match-empty'),
  },
]))
const formatNumber = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })
let selectedFile
let worker
let pendingDownload = false

function showError(message) {
  const target = review.hidden ? error : downloadStatus
  target.textContent = message
  target.hidden = !message
}

function selectFile(file) {
  worker?.terminate()
  worker = undefined
  selectedFile = undefined
  pendingDownload = false
  review.hidden = true
  for (const { choices, list } of panels.values()) {
    choices.clear()
    list.replaceChildren()
  }
  status.textContent = ''
  downloadStatus.textContent = ''
  phrase.value = ''
  anonymize.disabled = true
  picked.hidden = true
  drop.hidden = false
  input.value = ''
  showError('')

  if (!file) return
  if (!/\.xlsx$/i.test(file.name)) {
    showError('Выберите файл в формате .xlsx.')
    return
  }
  if (file.size > 25 * 1024 * 1024) {
    showError('Файл превышает 25 МБ.')
    return
  }
  selectedFile = file
  byId('filename').textContent = file.name
  byId('filesize').textContent = formatNumber.format(file.size / 1024) + ' КБ'
  picked.hidden = false
  drop.hidden = true
  anonymize.disabled = false
}

function updateSelection() {
  let total = 0
  for (const { choices, toggle, empty } of panels.values()) {
    const selectedCount = Array.from(choices.values()).filter(({ checkbox }) => checkbox.checked).length
    toggle.hidden = choices.size === 0
    empty.hidden = choices.size !== 0
    toggle.textContent = selectedCount === choices.size ? 'Снять все отметки' : 'Выбрать все'
    total += selectedCount
  }
  download.disabled = pendingDownload || total === 0
}

function addChoice(item) {
  const { list, choices } = panels.get(item.category)
  const key = normalize(item.value)
  if (!key) return
  const existing = choices.get(key)
  if (existing) {
    existing.checkbox.checked = true
    return
  }
  const checkbox = document.createElement('input')
  checkbox.type = 'checkbox'
  checkbox.checked = true
  checkbox.addEventListener('change', updateSelection)
  const label = document.createElement('label')
  label.append(checkbox, document.createTextNode(item.value))
  list.append(label)
  choices.set(key, { checkbox, item })
}

function save({ filename, bytes }) {
  const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const href = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(href), 30000)
  downloadStatus.textContent = 'Скачивание началось.'
}

function handleResult({ data }) {
  status.textContent = ''
  pendingDownload = false
  if (data.type === 'review') {
    const candidates = Object.values(data.groups).flat()
    for (const candidate of candidates) addChoice(candidate)
    review.hidden = false
    byId('review-description').textContent = 'Листов в книге: ' + data.sheetCount + '. ' + (candidates.length
      ? 'Снимите отметки с лишних совпадений и добавьте пропущенные.'
      : 'Добавьте значения для замены вручную.')
    byId('content-notice').hidden = !data.hasAdditionalContent
    byId('review-title').focus()
  } else if (data.type === 'download') {
    save(data)
  } else {
    if (review.hidden) anonymize.disabled = false
    showError(data.message)
  }
  updateSelection()
}

async function inspect() {
  if (!selectedFile) return
  worker?.terminate()
  const nextWorker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
  worker = nextWorker
  anonymize.disabled = true
  showError('')
  status.textContent = 'Читаем книгу…'
  nextWorker.addEventListener('message', handleResult)
  nextWorker.addEventListener('error', () => handleResult({
    data: { type: 'error', message: 'Не удалось обработать книгу. Попробуйте выбрать файл заново.' },
  }))
  try {
    const bytes = await selectedFile.arrayBuffer()
    if (worker === nextWorker) nextWorker.postMessage({ type: 'inspect', bytes, filename: selectedFile.name }, [bytes])
  } catch {
    if (worker === nextWorker) handleResult({
      data: { type: 'error', message: 'Не удалось прочитать файл. Попробуйте выбрать его заново.' },
    })
  }
}

byId('choose').addEventListener('click', () => input.click())
byId('remove').addEventListener('click', () => {
  selectFile()
  byId('choose').focus()
})
input.addEventListener('change', () => selectFile(input.files[0]))
anonymize.addEventListener('click', inspect)
document.addEventListener('dragover', event => {
  if (event.dataTransfer.types.includes('Files')) {
    event.preventDefault()
    drop.classList.add('dragging')
  }
})
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget) drop.classList.remove('dragging')
})
document.addEventListener('drop', event => {
  event.preventDefault()
  drop.classList.remove('dragging')
  if (event.dataTransfer.files.length) selectFile(event.dataTransfer.files[0])
})
for (const { choices, toggle } of panels.values()) {
  toggle.addEventListener('click', () => {
    const checked = Array.from(choices.values()).some(({ checkbox }) => !checkbox.checked)
    for (const { checkbox } of choices.values()) checkbox.checked = checked
    updateSelection()
  })
}
byId('manual').addEventListener('submit', event => {
  event.preventDefault()
  const value = phrase.value.trim()
  if (!value) return
  const category = phraseGroup.value
  addChoice({ category, value, kind: category !== 'people' && /\d/u.test(value) ? 'manual' : 'name' })
  updateSelection()
  phrase.value = ''
  phrase.focus()
})
download.addEventListener('click', () => {
  const selections = []
  for (const { choices } of panels.values()) {
    for (const { checkbox, item } of choices.values()) {
      if (checkbox.checked) selections.push(item)
    }
  }
  pendingDownload = true
  updateSelection()
  downloadStatus.textContent = 'Готовим файл…'
  worker.postMessage({ type: 'export', selections })
})
