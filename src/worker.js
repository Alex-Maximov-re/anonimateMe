import { inspectWorkbook, outputName } from './workbook.js'

let workbook
let filename

self.onmessage = ({ data }) => {
  try {
    if (data.type === 'inspect') {
      filename = data.filename
      workbook = inspectWorkbook(new Uint8Array(data.bytes))
      const { groups, sheetCount, hasAdditionalContent } = workbook
      self.postMessage({ type: 'review', groups, sheetCount, hasAdditionalContent })
    } else {
      const bytes = workbook.export(data.selections)
      self.postMessage({ type: 'download', filename: outputName(filename), bytes }, [bytes.buffer])
    }
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message })
  }
}
