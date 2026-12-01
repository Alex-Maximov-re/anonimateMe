import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { chromium } from 'playwright-core'
import { build, preview } from 'vite'
import { sampleWorkbook } from './fixture.mjs'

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
  const anonymize = page.getByRole('button', { name: 'Сделать анонимным' })
  assert.equal(await anonymize.isEnabled(), false)
  await page.locator('input[type=file]').setInputFiles({
    name: 'Отчёт.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(sampleWorkbook()),
  })
  await anonymize.click()
  await page.getByRole('heading', { name: 'Проверьте совпадения' }).waitFor()
  await page.getByRole('checkbox', { name: 'Лунный проект' }).uncheck()
  await page.getByLabel('Добавить имя или название').fill('Небула')
  await page.getByRole('button', { name: 'Добавить', exact: true }).click()
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Скачать Excel' }).click()
  const download = await downloaded
  assert.equal(download.suggestedFilename(), 'Отчёт_anonimated.xlsx')
  const entries = unzipSync(await readFile(await download.path()))
  assert.match(strFromU8(entries['xl/worksheets/sheet1.xml']), /Лунный проект/)
  const hidden = strFromU8(entries['xl/worksheets/sheet2.xml'])
  assert.doesNotMatch(hidden, /Иванович|Маяк|Код Небула и/)
  assert.match(hidden, /НебулаПлюс/)
  assert.deepEqual(errors, [])
  assert.ok(requests.every(url => new URL(url).origin === origin))

  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true)
})
