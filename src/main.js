import { version } from '../package.json'
import './style.css'

const byId = id => document.getElementById(id)
const [major, minor, patch] = version.split('.')
byId('app-version').textContent = 'v ' + [major, minor.padStart(2, '0'), patch.padStart(2, '0')].join('.')

const input = byId('file')
const drop = byId('drop')
const picked = byId('picked')
const anonymize = byId('anonymize')
const review = byId('review')
const matches = byId('matches')
const toggleMatches = byId('toggle-matches')
const download = byId('download')
const status = byId('status')
const downloadStatus = byId('download-status')
const error = byId('error')
const phrase = byId('phrase')
const choices = new Map()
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
  choices.clear()
  matches.replaceChildren()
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
  const selectedCount = Array.from(choices.values()).filter(choice => choice.checked).length
  toggleMatches.hidden = choices.size === 0
  toggleMatches.textContent = selectedCount === choices.size ? 'Снять все отметки' : 'Выбрать все'
  download.disabled = pendingDownload || selectedCount === 0
}

function addChoice(value) {
  const name = value.trim().replace(/\s+/gu, ' ')
  const key = name.toLowerCase()
  if (!name) return
  const existing = choices.get(key)
  if (existing) {
    existing.checked = true
    return
  }
  const checkbox = document.createElement('input')
  checkbox.type = 'checkbox'
  checkbox.checked = true
  checkbox.value = name
  checkbox.addEventListener('change', updateSelection)
  const label = document.createElement('label')
  label.append(checkbox, document.createTextNode(name))
  matches.append(label)
  choices.set(key, checkbox)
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
    for (const candidate of data.candidates) addChoice(candidate)
    review.hidden = false
    byId('review-description').textContent = 'Листов в книге: ' + data.sheetCount + '. ' + (data.candidates.length
      ? 'Снимите отметки с лишних совпадений и добавьте пропущенные.'
      : 'Совпадений пока нет. Добавьте слова или фразы для замены.')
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
toggleMatches.addEventListener('click', () => {
  const checkboxes = Array.from(choices.values())
  const checked = checkboxes.some(choice => !choice.checked)
  for (const checkbox of checkboxes) checkbox.checked = checked
  updateSelection()
})
byId('manual').addEventListener('submit', event => {
  event.preventDefault()
  if (!phrase.value.trim()) return
  addChoice(phrase.value)
  updateSelection()
  phrase.value = ''
  phrase.focus()
})
download.addEventListener('click', () => {
  const names = Array.from(choices.values()).filter(choice => choice.checked).map(choice => choice.value)
  pendingDownload = true
  updateSelection()
  downloadStatus.textContent = 'Готовим файл…'
  worker.postMessage({ type: 'export', names })
})
