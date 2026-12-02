import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { chromium } from 'playwright-core'
import { build, preview } from 'vite'
import { sampleWorkbook } from './fixture.mjs'

async function assertVersionAtBottomRight(page) {
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const [major, minor, patch] = version.split('.')
  const twoDigits = new Intl.NumberFormat('en-US', { minimumIntegerDigits: 2, useGrouping: false })
  const label = page.getByText('v ' + major + '.' + twoDigits.format(minor) + '.' + twoDigits.format(patch), { exact: true })
  await label.waitFor({ timeout: 5000 })
  const box = await label.boundingBox()
  const viewport = page.viewportSize()
  const right = viewport.width - box.x - box.width
  const bottom = viewport.height - box.y - box.height
  assert.ok(right >= 0 && right <= 24)
  assert.ok(bottom >= 0 && bottom <= 24)
}

test('uploads a workbook, reviews names and downloads the edited .xlsx', { timeout: 35000 }, async t => {
  await build({ logLevel: 'error' })
  const server = await preview({
    preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error',
  })
  t.after(() => server.close())
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const errors = []
  const requests = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => requests.push(request.url()))
  const address = server.httpServer.address()
  const origin = 'http://127.0.0.1:' + address.port
  await page.goto(origin)
  await page.getByRole('heading', { name: 'Анонимизация Excel' }).waitFor({ timeout: 5000 })
  await assertVersionAtBottomRight(page)
  const anonymize = page.getByRole('button', { name: 'Сделать анонимным' })
  assert.equal(await anonymize.isEnabled(), false)
  await page.locator('input[type=file]').setInputFiles({
    name: 'Отчёт.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(sampleWorkbook()),
  })
  await anonymize.click()
  await page.getByRole('heading', { name: 'Проверьте совпадения' }).waitFor()
  const organizations = page.getByRole('region', { name: 'Организации', exact: true })
  const people = page.getByRole('region', { name: 'Имена людей' })
  const accounting = page.getByRole('region', { name: 'Бухгалтерские и отчётные данные' })
  await organizations.getByRole('checkbox', { name: 'ООО «Маяк»' }).waitFor({ timeout: 5000 })
  assert.ok(await organizations.getByRole('checkbox', { name: '7701234567' }).isChecked())
  assert.ok(await people.getByRole('checkbox', { name: 'Иванов Иван Иванович' }).isChecked())
  assert.ok(await accounting.getByRole('checkbox', { name: 'Лунный проект' }).isChecked())
  const choices = organizations.getByRole('checkbox')
  const selectAll = organizations.getByRole('button', { name: 'Выбрать все', exact: true })
  const clearAll = organizations.getByRole('button', { name: 'Снять все отметки', exact: true })
  const downloadButton = page.getByRole('button', { name: 'Скачать Excel' })
  const toggleBox = await clearAll.boundingBox()
  const checkboxBox = await choices.first().boundingBox()
  assert.ok(Math.abs(toggleBox.x - checkboxBox.x) <= 1, 'Bulk toggle aligns with the checkboxes')
  assert.ok(toggleBox.y + toggleBox.height <= checkboxBox.y, 'Bulk toggle sits above the checkboxes')
  await clearAll.click({ timeout: 5000 })
  assert.equal(await organizations.getByRole('checkbox', { checked: true }).count(), 0)
  assert.ok(await people.getByRole('checkbox', { name: 'Иванов Иван Иванович' }).isChecked())
  assert.ok(await accounting.getByRole('checkbox', { name: 'Лунный проект' }).isChecked())
  assert.equal(await downloadButton.isEnabled(), true)
  await selectAll.click()
  assert.equal(await organizations.getByRole('checkbox', { checked: true }).count(), await choices.count())
  await accounting.getByRole('button', { name: 'Снять все отметки', exact: true }).click()
  await page.getByLabel('Добавить значение').fill('Небула')
  await page.getByRole('button', { name: 'Добавить', exact: true }).click()
  await organizations.getByRole('checkbox', { name: 'Небула' }).waitFor()
  const downloaded = page.waitForEvent('download')
  await downloadButton.click()
  const download = await downloaded
  assert.equal(download.suggestedFilename(), 'Отчёт_anonimated.xlsx')
  const entries = unzipSync(await readFile(await download.path()))
  assert.match(strFromU8(entries['xl/worksheets/sheet1.xml']), /Лунный проект/)
  const hidden = strFromU8(entries['xl/worksheets/sheet2.xml'])
  assert.doesNotMatch(hidden, /Иванович|Маяк|Код Небула и/)
  assert.match(hidden, /НебулаПлюс/)
  assert.match(hidden, /r="C2"><v>\d{10}<\/v>/)
  assert.doesNotMatch(hidden, /7701234567/)
  assert.deepEqual(errors, [])
  assert.ok(requests.every(url => new URL(url).origin === origin))

  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
  await assertVersionAtBottomRight(page)
})
