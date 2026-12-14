import { describe, expect, it } from 'vitest'
import { Packer } from 'docx'
import { buildDocument } from '../../exporter/docxBuilder'
import { NodeType, type GongwenAST } from '../../types/ast'
import { DEFAULT_CONFIG, type DocumentConfig } from '../../types/documentConfig'
import { importDocxHeaderFooterTemplate } from '../docxTemplateImporter'

// 1x1 透明 PNG base64
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

const SAMPLE_AST: GongwenAST = {
  title: { type: NodeType.DOCUMENT_TITLE, content: '关于测试模板导入的通知', lineNumber: 1 },
  body: [
    { type: NodeType.ADDRESSEE, content: '各有关单位：', lineNumber: 2 },
    { type: NodeType.PARAGRAPH, content: '这是一段不应被模板导入覆盖的正文内容。', lineNumber: 3 },
  ],
}

describe('importDocxHeaderFooterTemplate', () => {
  it('能从标准红头公文 .docx 提取版头、分散对齐、发文字号、版记与页边距', async () => {
    const config: DocumentConfig = {
      ...DEFAULT_CONFIG,
      header: {
        ...DEFAULT_CONFIG.header,
        enabled: true,
        format: 'standard',
        orgName: '国务院办公厅',
        orgNameAlign: 'distribute',
        orgNameFontFamily: '方正小标宋_GBK',
        orgNameFontSize: 32,
        docNumber: '国办发〔2026〕9号',
        separatorStyle: 'solid',
      },
      footerNote: {
        ...DEFAULT_CONFIG.footerNote,
        enabled: true,
        cc: '各省人民政府',
        printer: '国务院办公厅秘书局',
        printDate: '2026年12月14日',
      },
    }

    const buffer = await Packer.toBuffer(buildDocument(SAMPLE_AST, config))
    const result = await importDocxHeaderFooterTemplate(new Uint8Array(buffer))

    expect(result.hasHeader).toBe(true)
    expect(result.hasFooterNote).toBe(true)
    expect(result.hasMargins).toBe(true)
    expect(result.patch.header?.enabled).toBe(true)
    expect(result.patch.header?.format).toBe('standard')
    expect(result.patch.header?.orgName).toBe('国务院办公厅')
    expect(result.patch.header?.orgNameAlign).toBe('distribute')
    expect(result.patch.header?.orgNameFontSize).toBe(32)
    expect(result.patch.header?.docNumber).toBe('国办发〔2026〕9号')
    expect(result.patch.header?.separatorStyle).toBe('solid')
    expect(result.patch.footerNote?.enabled).toBe(true)
    expect(result.patch.footerNote?.cc).toBe('各省人民政府')
    expect(result.patch.footerNote?.printer).toBe('国务院办公厅秘书局')
    expect(result.patch.footerNote?.printDate).toBe('2026年12月14日')
  })

  it('能识别上行文签发人与红星分隔线', async () => {
    const config: DocumentConfig = {
      ...DEFAULT_CONFIG,
      header: {
        ...DEFAULT_CONFIG.header,
        enabled: true,
        format: 'standard',
        orgName: 'XX省教育厅',
        docNumber: 'X教呈〔2026〕12号',
        signer: '张明',
        separatorStyle: 'star',
      },
    }

    const buffer = await Packer.toBuffer(buildDocument(SAMPLE_AST, config))
    const result = await importDocxHeaderFooterTemplate(new Uint8Array(buffer))

    expect(result.patch.header?.orgName).toBe('XX省教育厅')
    expect(result.patch.header?.docNumber).toBe('X教呈〔2026〕12号')
    expect(result.patch.header?.signer).toBe('张明')
    expect(result.patch.header?.separatorStyle).toBe('star')
  })

  it('能识别信函格式（双红线、无发文字号和签发人）', async () => {
    const config: DocumentConfig = {
      ...DEFAULT_CONFIG,
      header: {
        ...DEFAULT_CONFIG.header,
        enabled: true,
        format: 'letter',
        orgName: 'XX市发展和改革委员会',
        docNumber: '',
        signer: '',
      },
    }

    const buffer = await Packer.toBuffer(buildDocument(SAMPLE_AST, config))
    const result = await importDocxHeaderFooterTemplate(new Uint8Array(buffer))

    expect(result.patch.header?.format).toBe('letter')
    expect(result.patch.header?.orgName).toBe('XX市发展和改革委员会')
    expect(result.patch.header?.docNumber).toBe('')
    expect(result.patch.header?.signer).toBe('')
  })

  it('能从 .docx 提取自定义红头图片和自定义版记图片', async () => {
    const config: DocumentConfig = {
      ...DEFAULT_CONFIG,
      header: {
        ...DEFAULT_CONFIG.header,
        enabled: true,
        customImageDataUrl: TINY_PNG_DATA_URL,
        customImageHeightMm: 36,
      },
      footerNote: {
        ...DEFAULT_CONFIG.footerNote,
        enabled: true,
        customImageDataUrl: TINY_PNG_DATA_URL,
        customImageHeightMm: 22,
      },
    }

    const buffer = await Packer.toBuffer(buildDocument(SAMPLE_AST, config))
    const result = await importDocxHeaderFooterTemplate(new Uint8Array(buffer))

    expect(result.hasHeader).toBe(true)
    expect(result.hasFooterNote).toBe(true)
    expect(result.patch.header?.customImageDataUrl).toMatch(/^data:image\/png;base64,/)
    expect(result.patch.footerNote?.customImageDataUrl).toMatch(/^data:image\/png;base64,/)
  })

  it('无版头和版记的普通正文 .docx 会给出明确提示', async () => {
    const buffer = await Packer.toBuffer(buildDocument(SAMPLE_AST, DEFAULT_CONFIG))
    await expect(
      importDocxHeaderFooterTemplate(new Uint8Array(buffer)),
    ).rejects.toThrow('未在该 .docx 中识别到红头版头或末页版记')
  })
})
