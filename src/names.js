const legalForm = [
  ...'ООО АО ПАО ОАО ЗАО НКО АНО ФГУП ГУП МУП ИП LLC LLP LTD INC GMBH'.split(' '),
  'госкорпорация', 'госкорпорации', 'госкорпорацию', 'госкорпорацией',
  'государственная корпорация', 'государственной корпорации',
  'государственную корпорацию', 'государственной корпорацией',
]
  .map(form => form.split(' ').map(part =>
    Array.from(part, letter => '[' + letter.toUpperCase() + letter.toLowerCase() + ']').join(''),
  ).join('\\s+'))
  .join('|')
const word = /[\p{L}\p{M}\p{N}_]+|[^\s\p{L}\p{M}\p{N}_]/gu
const personPart = '[А-ЯЁ][а-яё]+(?:-[А-ЯЁ][а-яё]+)?'
const patronymic = '[А-ЯЁ][а-яё]+(?:ович|евич|ич|овна|евна|ична|инична)'
const fullName = new RegExp(
  '(?<![\\p{L}\\p{N}_])(?:' + personPart + '\\s+' + personPart + '\\s+' + patronymic +
  '|' + personPart + '\\s+' + patronymic + '\\s+' + personPart +
  ')(?![\\p{L}\\p{N}_])', 'gu',
)
const initials = new RegExp(
  '(?<![\\p{L}\\p{N}_])(?:' + personPart + '\\s+[А-ЯЁ]\\.\\s*[А-ЯЁ]\\.)(?![\\p{L}\\p{N}_])', 'gu',
)
const organizationWord = "[\\p{Lu}\\p{N}][\\p{L}\\p{M}\\p{N}&'’-]*(?:\\.[\\p{L}\\p{N}][\\p{L}\\p{M}\\p{N}&'’-]*)*"
const organization = new RegExp(
  '(?<![\\p{L}\\p{N}_])(?:' + legalForm + ')\\.?\\s*' +
  '(?:«[^»\\r\\n]{1,120}»|„[^“\\r\\n]{1,120}“|“[^”\\r\\n]{1,120}”|"[^"\\r\\n]{1,120}"|' +
  '(?<=\\s)' + organizationWord + '(?:[ \\t]+' + organizationWord + '){0,3})', 'gu',
)
const nameHeader = /^(?:фио(?: сотрудника| клиента| руководителя| представителя| ответственного)?|ф\.?\s*и\.?\s*о\.?|полное имя|имя|фамилия|отчество|сотрудник|контрагент|организация|компания|название|наименование(?: (?:организации|компании|контрагента|проекта|товара))?|название (?:организации|компании|контрагента|проекта|товара)|поставщик|покупатель|full name|first name|last name|employee name|company(?: name)?|organization(?: name)?|supplier|customer|name)$/iu
const summary = /^(?:всего|итог[ои]?|сумма|total|subtotal)(?:[:.]|\s|$)/iu
const words = 'Агат Айва Альфа Астра Атлас Багет Базальт Бамбук Барвинок Берилл Бисер Бук Буревестник Валенок Вереск Ветер Вишня Волна Вулкан Галька Гейзер Гиацинт Горизонт Гранат Графит Гроза Дуб Дюна Ель Жасмин Жёлудь Жимолость Заир Зефир Зима Иволга Изумруд Иней Ирис Искра Калина Камыш Кедр Клевер Клен Коралл Космос Кристалл Лагуна Лаванда Лазурь Лайм Ландыш Лён Лилия Лотос Луна Магма Малахит Манго Миндаль Молния Мрамор Мята Нарцисс Облако Обсидиан Олива Оникс Опал Орбита Орхидея Осина Папоротник Парус Песок Пион Пихта Платан Плющ Прибой Пурпур Ракита Рассвет Риф Роса Рубин Сапфир Свирель Север Слива Слюда Снег Соболь Сокол Сосна Сфера Топаз Туман Тундра Утёс Факел Фиалка Финик Флюорит Халцедон Хвоя Цапля Цитрин Чайка Черёмуха Шёлк Эдельвейс Эфир Юпитер Яблоня Ялта Янтарь Ясень'.split(' ')

export function normalize(text) {
  return text.trim().replace(/\s+/gu, ' ').toLowerCase()
}

export function automaticNames(text) {
  return [organization, fullName, initials].flatMap(pattern =>
    Array.from(text.matchAll(pattern), match => match[0].trim()),
  )
}

export function isNameHeader(text) {
  return nameHeader.test(text.trim())
}

export function isNameValue(text) {
  return text.trim().length <= 180 && /\p{L}/u.test(text) &&
    !isNameHeader(text) && !summary.test(text.trim()) && !/^(?:н\/д|n\/a|нет)$/iu.test(text.trim())
}

export function makeReplacer(names, reserved) {
  const unavailable = new Set([...names, ...reserved].map(normalize))
  const pool = words.slice()
  const random = new Uint32Array(1)
  let compound = 0
  const entries = new Map()

  for (const original of new Set(names.map(normalize))) {
    if (!original) continue
    let replacement
    do {
      if (pool.length) {
        crypto.getRandomValues(random)
        const index = random[0] % pool.length
        replacement = pool[index]
        pool[index] = pool.at(-1)
        pool.pop()
      } else {
        if (compound === 0) crypto.getRandomValues(random)
        const index = random[0] + compound++
        replacement = words[index % words.length] + words[Math.floor(index / words.length) % words.length].toLowerCase() +
          words[Math.floor(index / (words.length ** 2)) % words.length].toLowerCase()
      }
    } while (unavailable.has(normalize(replacement)))
    unavailable.add(normalize(replacement))

    let level = entries
    for (const match of original.matchAll(word)) {
      const token = match[0]
      if (!level.has(token)) level.set(token, { next: new Map() })
      const node = level.get(token)
      level = node.next
      if (match.index + token.length === original.length) node.replacement = replacement
    }
  }

  function edits(text) {
    const tokens = Array.from(text.matchAll(word))
    const result = []
    for (let start = 0; start < tokens.length; start++) {
      let level = entries
      let best
      for (let index = start; index < tokens.length; index++) {
        const token = tokens[index]
        const node = level.get(token[0].toLowerCase())
        if (!node) break
        if (node.replacement) {
          best = { index, start: tokens[start].index, end: token.index + token[0].length, value: node.replacement }
        }
        level = node.next
      }
      if (best) {
        result.push(best)
        start = best.index
      }
    }
    return result
  }

  return {
    edits,
    replace(text) {
      let result = ''
      let offset = 0
      for (const edit of edits(text)) {
        result += text.slice(offset, edit.start) + edit.value
        offset = edit.end
      }
      return result + text.slice(offset)
    },
  }
}
