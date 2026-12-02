import { strToU8, zipSync } from 'fflate'

const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageRel = 'http://schemas.openxmlformats.org/package/2006/relationships'
const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml'

export function sampleWorkbook(extra = {}) {
  const parts = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/>
      <Override PartName="/xl/worksheets/sheet2.xml" ContentType="${type}.worksheet+xml"/>
      <Override PartName="/xl/sharedStrings.xml" ContentType="${type}.sharedStrings+xml"/>
      <Override PartName="/xl/comments1.xml" ContentType="${type}.comments+xml"/>
      <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
    </Types>`,
    '_rels/.rels': `<Relationships xmlns="${packageRel}">
      <Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/>
      <Relationship Id="rId2" Type="${packageRel}/metadata/core-properties" Target="docProps/core.xml"/>
    </Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets>
      <sheet name="Данные" sheetId="1" r:id="rId1"/>
      <sheet name="ООО «Маяк»" sheetId="2" state="hidden" r:id="rId2"/>
    </sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageRel}">
      <Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="${rel}/worksheet" Target="worksheets/sheet2.xml"/>
      <Relationship Id="rId3" Type="${rel}/sharedStrings" Target="sharedStrings.xml"/>
    </Relationships>`,
    'xl/worksheets/_rels/sheet1.xml.rels': `<Relationships xmlns="${packageRel}">
      <Relationship Id="rId1" Type="${rel}/comments" Target="../comments1.xml"/>
    </Relationships>`,
    'xl/sharedStrings.xml': `<sst xmlns="${main}"><si>
      <r><rPr><b/></rPr><t xml:space="preserve">Иванов </t></r><r><t>Иван Иванович</t></r>
    </si></sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>Наименование</t></is></c><c r="B1" t="s"><v>0</v></c></row>
      <row r="2"><c r="A2" t="inlineStr"><is><t>Лунный проект</t></is></c><c r="B2"><v>45292</v></c></row>
      <row r="3"><c r="A3" t="inlineStr"><is><t>Итого</t></is></c><c r="B3"><f>'ООО «Маяк»'!B1+1</f><v>43</v></c></row>
      <row r="4"><c r="B4" t="str"><f>"Иванов Иван Иванович"</f><v>Иванов Иван Иванович</v></c></row>
    </sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml': `<worksheet xmlns="${main}"><sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>Ответственный: иванов  Иван Иванович</t></is></c><c r="B1"><v>42</v></c><c r="C1" t="inlineStr"><is><t>ИНН</t></is></c></row>
      <row r="2"><c r="A2" t="inlineStr"><is><t>Код Небула и НебулаПлюс</t></is></c><c r="B2" t="inlineStr"><is><t>Договор с ООО «Маяк»</t></is></c><c r="C2"><v>7701234567</v></c></row>
    </sheetData></worksheet>`,
    'xl/comments1.xml': `<comments xmlns="${main}"><authors><author>Иванов Иван Иванович</author></authors><commentList><comment ref="B1" authorId="0"><text><t>Проверено: ООО «Маяк»</t></text></comment></commentList></comments>`,
    'docProps/core.xml': '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Иванов Иван Иванович</dc:creator></cp:coreProperties>',
    ...extra,
  }
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, strToU8(text)])))
}
