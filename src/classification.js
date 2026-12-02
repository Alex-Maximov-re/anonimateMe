import { normalize } from './names.js'

const companyCodes = 'инн|кпп|огрнип|огрн|окпо|октмо|окато|оквэд|бик|бин|иин|унп|tax\\s*id|vat\\s*(?:id|number)'
const companyContacts = '(?:юридический|фактический|почтовый) адрес|адрес (?:компании|организации)|сайт(?: организации| компании)?|(?:email|электронная почта|телефон) (?:организации|компании)'
const documentCodes = '(?:номер|№|код)\\s+(?:договора|контракта|сч[её]та|накладной|заказа|проводки)|договор(?:а)?|контракт|сч[её]т(?:-фактура)?|артикул|sku|invoice|account(?:\\s+number)?|contract(?:\\s+(?:number|id))?'
const indicator = 'сумма|итого|выручка|прибыль|убыток|остаток|оборот|сальдо|цена|стоимость|количество|объ[её]м|тариф|дебет|кредит|себестоимость|расходы|доходы|ндс|бюджет|факт|план|amount|total|balance|revenue|profit|price|quantity'
const headingSuffix = '(?:\\s*[,(/].*|\\s+(?:руб(?:лей|\\.)?|тыс\\.?|млн\\.?|без ндс|с ндс|на начало|на конец).*)?$'
const groups = {
  organization: { category: 'organizations', kind: 'name' },
  person: { category: 'people', kind: 'name' },
  label: { category: 'accounting', kind: 'name' },
  companyData: { category: 'organizations', kind: 'data' },
  companyContact: { category: 'organizations', kind: 'data', wholeText: true },
  report: { category: 'accounting', kind: 'data' },
  indicator: { category: 'accounting', kind: 'data', series: true },
}
const headings = [
  [new RegExp('^(?:' + companyCodes + ')(?:\\s*[/,]\\s*(?:' + companyCodes + '))?$', 'iu'), groups.companyData],
  [new RegExp('^(?:' + companyContacts + '|банк(?: получателя| плательщика)?)$', 'iu'), groups.companyContact],
  [/^(?:реквизиты(?: организации| компании)?|(?:корреспондентский|расч[её]тный) сч[её]т)$/iu, groups.companyData],
  [/^(?:(?:(?:полное|краткое|фирменное) )?(?:(?:наименование|название) (?:организации|компании|контрагента|поставщика|покупателя|заказчика|подрядчика|юридического лица))|организация|компания|контрагент|юрлицо|юридическое лицо|поставщик|покупатель|заказчик|подрядчик|исполнитель|работодатель|manufacturer|company(?: name)?|organization(?: name)?|supplier|customer|vendor)$/iu, groups.organization],
  [/^(?:ф\.?\s*и\.?\s*о\.?(?: [\p{L} -]+)?|имя|полное имя|фамилия|отчество|сотрудник|руководитель|представитель|ответственный|менеджер|full name|first name|last name|employee name|contact person)$/iu, groups.person],
  [new RegExp('^(?:' + documentCodes + ')' + headingSuffix, 'iu'), groups.report],
  [new RegExp('^(?:' + indicator + ')' + headingSuffix, 'iu'), groups.indicator],
  [/^(?:наименование|название|показател[ьи]|наименование (?:показателя|проекта|товара|продукции|работ|услуг)|название (?:проекта|товара)|name|description)$/iu, groups.label],
]

export function classifyHeading(text) {
  const key = normalize(text).replace(/[:.№#]+$/u, '').trimEnd()
  return headings.find(([pattern]) => pattern.test(key))?.[1]
}

const labeledCompany = new RegExp(
  '(?<![\\p{L}\\p{N}_])(?:' + companyCodes + ')\\s*(?:[:№#=]\\s*)?([\\d][\\d/-]*)(?![\\p{L}\\p{N}_])', 'giu',
)
const labeledDocument = new RegExp(
  '(?<![\\p{L}\\p{N}_])(?:' + documentCodes + ')\\s*(?:[:№#=]\\s*|\\s+)([\\p{L}\\p{N}]+(?:[./_-][\\p{L}\\p{N}]+)*)(?![\\p{L}\\p{N}_])', 'giu',
)
const labeledAmount = new RegExp(
  '(?<![\\p{L}\\p{N}_])(?:' + indicator + ')\\s*[:=]\\s*([+-]?\\d+(?:[ \\u00a0\\u202f]\\d{3})*(?:[.,]\\d+)?%?)(?![\\p{L}\\p{N}_])', 'giu',
)
const labeledContacts = new RegExp(
  '(?<![\\p{L}\\p{N}_])(?:' + companyContacts + ')\\s*[:=][ \\t]*([^;\\r\\n]+)', 'giu',
)

export function labeledData(text) {
  const result = []
  for (const [pattern, group] of [[labeledCompany, groups.companyData], [labeledContacts, groups.companyContact],
    [labeledDocument, groups.report], [labeledAmount, groups.indicator]]) {
    for (const match of text.matchAll(pattern)) {
      const value = match[1].trim()
      if (!value || (!group.wholeText && !/\d/u.test(value))) continue
      const start = match.index + match[0].length - match[1].trimStart().length
      result.push({ ...group, value, start, end: start + value.length })
    }
  }
  return result
}

export function maskDigits(value) {
  const number = value.match(/^([+-]?\d*(?:\.\d+)?)([Ee][+-]?\d+)?$/u)
  const body = number?.[1] ?? value
  const positions = Array.from(body.matchAll(/\d/gu))
  const random = crypto.getRandomValues(new Uint32Array(positions.length))
  const leadingZeros = body.match(/^[+-]?0+(?=\d)/u)?.[0].match(/0/g).length ?? 0
  let digit = 0
  return body.replace(/\d/gu, (character, index) => {
    const position = digit++
    if (position < leadingZeros && position < positions.length - 1) return character
    const nonzero = index === 0 || (index === 1 && /^[+-]/u.test(body))
    if (nonzero && character === '0' && /^[+-]?0[.,]/u.test(body)) return character
    const min = nonzero && character !== '0' ? 1 : 0
    const original = Number(character)
    const next = min + random[position] % (9 - min)
    return String(next < original ? next : next + 1)
  }) + (number?.[2] ?? '')
}
