import type {
  DeepPartial,
  DocumentConfig,
  DocumentFormat,
  HeaderOrgAlign,
  HeaderSeparatorStyle,
} from '../types/documentConfig'

export interface DocxTemplateImportResult {
  /** 仅包含非正文的版头、版记、页边距配置补丁 */
  patch: DeepPartial<DocumentConfig>
  /** 识别摘要，用于向用户反馈提取结果 */
  summary: string[]
  /** 是否提取到了版头 */
  hasHeader: boolean
  /** 是否提取到了版记 */
  hasFooterNote: boolean
  /** 是否提取到了页边距 */
  hasMargins: boolean
}

interface TopBlock {
  kind: 'p' | 'tbl'
  xml: string
}

interface ExtractedImage {
  dataUrl: string
  heightMm: number
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function isRedHex(hex: string | null | undefined): boolean {
  if (!hex) return false
  const cleaned = hex.replace(/^#/, '').trim()
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return false
  const r = parseInt(cleaned.slice(0, 2), 16)
  const g = parseInt(cleaned.slice(2, 4), 16)
  const b = parseInt(cleaned.slice(4, 6), 16)
  return r >= 160 && g <= 85 && b <= 85
}

function extractTextFromXml(xml: string): string {
  const parts: string[] = []
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    parts.push(decodeXmlEntities(m[1]))
  }
  return parts.join('').replace(/\u00a0/g, ' ').trim()
}

function extractRuns(pXml: string): Array<{
  text: string
  color?: string
  font?: string
  sizePt?: number
}> {
  const runs: Array<{ text: string; color?: string; font?: string; sizePt?: number }> = []
  const runRe = /<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>/g
  let m: RegExpExecArray | null
  while ((m = runRe.exec(pXml)) !== null) {
    const inner = m[1]
    const text = extractTextFromXml(inner)
    if (!text) continue
    const colorMatch = inner.match(/<w:color\b[^>]*\bw:val="([^"]+)"/)
    const eastAsiaMatch = inner.match(/<w:rFonts\b[^>]*\bw:eastAsia="([^"]+)"/)
    const asciiMatch = inner.match(/<w:rFonts\b[^>]*\bw:ascii="([^"]+)"/)
    const szMatch = inner.match(/<w:sz\b[^>]*\bw:val="(\d+)"/)
    runs.push({
      text,
      color: colorMatch?.[1],
      font: eastAsiaMatch?.[1] ?? asciiMatch?.[1],
      sizePt: szMatch ? Number(szMatch[1]) / 2 : undefined,
    })
  }
  return runs
}

function extractParagraphAlignment(pXml: string): string | undefined {
  return pXml.match(/<w:jc\b[^>]*\bw:val="([^"]+)"/)?.[1]
}

function splitTopLevelBodyBlocks(bodyXml: string): TopBlock[] {
  const blocks: TopBlock[] = []
  let i = 0
  const len = bodyXml.length

  while (i < len) {
    const nextP = bodyXml.indexOf('<w:p', i)
    const nextTbl = bodyXml.indexOf('<w:tbl', i)

    let kind: 'p' | 'tbl' | null = null
    let start = -1

    const validP = nextP !== -1 && /[\s>]/.test(bodyXml[nextP + 4] ?? '')
    const validTbl = nextTbl !== -1 && /[\s>]/.test(bodyXml[nextTbl + 6] ?? '')

    if (validP && (!validTbl || nextP < nextTbl)) {
      kind = 'p'
      start = nextP
    } else if (validTbl) {
      kind = 'tbl'
      start = nextTbl
    } else {
      // Advance past false prefix matches like <w:pPr or <w:tblPr
      const candidates = [nextP, nextTbl].filter((idx) => idx !== -1)
      if (candidates.length === 0) break
      i = Math.min(...candidates) + 4
      continue
    }

    const openTag = kind === 'p' ? '<w:p' : '<w:tbl'
    const closeTag = kind === 'p' ? '</w:p>' : '</w:tbl>'

    // Check self-closing tag e.g. <w:p/>
    const tagEnd = bodyXml.indexOf('>', start)
    if (tagEnd === -1) break
    if (bodyXml[tagEnd - 1] === '/') {
      blocks.push({ kind, xml: bodyXml.slice(start, tagEnd + 1) })
      i = tagEnd + 1
      continue
    }

    let depth = 1
    let cursor = tagEnd + 1
    while (depth > 0 && cursor < len) {
      const nOpen = bodyXml.indexOf(openTag, cursor)
      const nClose = bodyXml.indexOf(closeTag, cursor)
      if (nClose === -1) {
        cursor = len
        break
      }
      if (
        nOpen !== -1
        && nOpen < nClose
        && /[\s>/]/.test(bodyXml[nOpen + openTag.length] ?? '')
      ) {
        const subEnd = bodyXml.indexOf('>', nOpen)
        if (subEnd !== -1 && bodyXml[subEnd - 1] !== '/') {
          depth++
        }
        cursor = subEnd !== -1 ? subEnd + 1 : nOpen + openTag.length
      } else {
        depth--
        cursor = nClose + closeTag.length
      }
    }

    blocks.push({ kind, xml: bodyXml.slice(start, cursor) })
    i = cursor
  }

  return blocks
}

function extractTableRows(tblXml: string): string[][] {
  const rows: string[][] = []
  const rowRe = /<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/g
  let rm: RegExpExecArray | null
  while ((rm = rowRe.exec(tblXml)) !== null) {
    const cells: string[] = []
    const cellRe = /<w:tc(?:\s[^>]*)?>([\s\S]*?)<\/w:tc>/g
    let cm: RegExpExecArray | null
    while ((cm = cellRe.exec(rm[1])) !== null) {
      cells.push(cm[1])
    }
    if (cells.length > 0) rows.push(cells)
  }
  return rows
}

function extractParagraphsInXml(xml: string): string[] {
  const out: string[] = []
  const re = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    out.push(m[0])
  }
  return out
}

function parseRelsMap(relsXml: string | undefined): Map<string, string> {
  const map = new Map<string, string>()
  if (!relsXml) return map
  const re = /<Relationship\b[^>]*>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(relsXml)) !== null) {
    const tag = m[0]
    const id = tag.match(/\bId="([^"]+)"/)?.[1]
    const target = tag.match(/\bTarget="([^"]+)"/)?.[1]
    if (id && target) {
      map.set(id, target)
    }
  }
  return map
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64')
  }
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

async function extractFirstImageFromXml(
  xml: string,
  rels: Map<string, string>,
  zip: import('jszip'),
  fallbackHeightMm: number,
  minMm: number,
  maxMm: number,
): Promise<ExtractedImage | null> {
  const embedMatch =
    xml.match(/\br:embed="([^"]+)"/)
    ?? xml.match(/\br:id="([^"]+)"/)
  if (!embedMatch) return null

  const target = rels.get(embedMatch[1])
  if (!target) return null

  const normalizedPath = target.startsWith('/')
    ? target.slice(1)
    : target.startsWith('word/')
      ? target
      : `word/${target.replace(/^\.\.\//, '')}`

  const file = zip.file(normalizedPath)
  if (!file) return null

  const lower = normalizedPath.toLowerCase()
  let mime: string | null = null
  if (lower.endsWith('.png')) mime = 'image/png'
  else if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) mime = 'image/jpeg'
  if (!mime) return null

  const bytes = await file.async('uint8array')
  const dataUrl = `data:${mime};base64,${uint8ToBase64(bytes)}`

  const cyMatch = xml.match(/<wp:extent\b[^>]*\bcy="(\d+)"/)
  const rawMm = cyMatch ? Math.round(Number(cyMatch[1]) / 36000) : fallbackHeightMm
  const heightMm = Math.min(maxMm, Math.max(minMm, rawMm || fallbackHeightMm))

  return { dataUrl, heightMm }
}

function detectRedBorderKind(xml: string): 'letter-double' | 'solid' | null {
  const borderRe = /<w:(?:top|bottom|insideH)\b[^>]*>/g
  let m: RegExpExecArray | null
  let foundSolid = false
  while ((m = borderRe.exec(xml)) !== null) {
    const tag = m[0]
    const color = tag.match(/\bw:color="([^"]+)"/)?.[1]
    const val = tag.match(/\bw:val="([^"]+)"/)?.[1]
    if (!val || val === 'none' || val === 'nil') continue
    if (!isRedHex(color)) continue
    if (/thickThin|thinThick|double/i.test(val)) {
      return 'letter-double'
    }
    foundSolid = true
  }
  return foundSolid ? 'solid' : null
}

function isDocNumberText(text: string): boolean {
  const t = text.trim()
  if (!t || t.length > 36) return false
  return (
    /[〔[【（(]\d{4}[〕\]】）)]\s*第?\s*\d+\s*[号期]/.test(t)
    || /^第\s*\d+\s*号$/.test(t)
  )
}

function stripTrailingPeriod(text: string): string {
  return text.trim().replace(/[。．.]$/, '').trim()
}

function roundCm(twips: number): number {
  return Math.round((twips / 567) * 100) / 100
}

function extractMarginsFromXml(docXml: string): DocumentConfig['margins'] | null {
  const pgMarMatches = Array.from(docXml.matchAll(/<w:pgMar\b[^>]*>/g))
  if (pgMarMatches.length === 0) return null
  const tag = pgMarMatches[pgMarMatches.length - 1][0]
  const top = Number(tag.match(/\bw:top="(\d+)"/)?.[1])
  const bottom = Number(tag.match(/\bw:bottom="(\d+)"/)?.[1])
  const left = Number(tag.match(/\bw:left="(\d+)"/)?.[1])
  const right = Number(tag.match(/\bw:right="(\d+)"/)?.[1])
  if (![top, bottom, left, right].every((n) => Number.isFinite(n) && n > 0)) {
    return null
  }
  const margins = {
    top: roundCm(top),
    bottom: roundCm(bottom),
    left: roundCm(left),
    right: roundCm(right),
  }
  const sane = Object.values(margins).every((v) => v >= 0.5 && v <= 6.5)
  return sane ? margins : null
}

/**
 * 从 .docx 文件中仅提取除正文外的版头、版记与页边距模板配置。
 * 不改动编辑器正文内容。
 */
export async function importDocxHeaderFooterTemplate(
  file: File | ArrayBuffer | Uint8Array,
): Promise<DocxTemplateImportResult> {
  const { default: JSZip } = await import('jszip')
  const buffer = file instanceof Uint8Array
    ? file
    : file instanceof ArrayBuffer
      ? file
      : await file.arrayBuffer()

  let zip: import('jszip')
  try {
    zip = await JSZip.loadAsync(buffer)
  } catch {
    throw new Error('无法解析该 .docx 文件，请确认文件未损坏且为标准 Word 文档')
  }

  const docXml = await zip.file('word/document.xml')?.async('string')
  if (!docXml) {
    throw new Error('该文件缺少 word/document.xml，不是有效的 .docx 模板')
  }

  const bodyMatch = docXml.match(/<w:body(?:\s[^>]*)?>([\s\S]*?)<\/w:body>/)
  if (!bodyMatch) {
    throw new Error('无法读取 .docx 文档正文结构')
  }

  const docRelsXml = await zip.file('word/_rels/document.xml.rels')?.async('string')
  const docRels = parseRelsMap(docRelsXml)
  const blocks = splitTopLevelBodyBlocks(bodyMatch[1])

  const patch: DeepPartial<DocumentConfig> = {}
  const summary: string[] = []

  // 1. 页面边距
  const margins = extractMarginsFromXml(docXml)
  let hasMargins = false
  if (margins) {
    patch.margins = margins
    hasMargins = true
  }

  // 2. 提取版记（从文档末尾向上扫描）
  let hasFooterNote = false
  let footerNoteBlockIndex = -1
  let fnMainRecipient = ''
  let fnCc = ''
  let fnPrinter = ''
  let fnPrintDate = ''
  let fnImage: ExtractedImage | null = null

  const tailStart = Math.max(0, blocks.length - 6)
  for (let idx = blocks.length - 1; idx >= tailStart; idx--) {
    const block = blocks[idx]
    const text = extractTextFromXml(block.xml)
    const isBottomFloatTable =
      block.kind === 'tbl'
      && /<w:tblpPr\b[^>]*\bw:tblpYSpec="bottom"/.test(block.xml)

    if (block.kind === 'tbl') {
      const rows = extractTableRows(block.xml)
      let matchedFooterText = false
      for (const cells of rows) {
        const cellTexts = cells.map((c) => extractTextFromXml(c)).filter(Boolean)
        const rowJoined = cellTexts.join(' ')
        if (!rowJoined) continue

        const mainMatch = rowJoined.match(/^主送[：:]\s*(.+)$/)
        if (mainMatch) {
          fnMainRecipient = stripTrailingPeriod(mainMatch[1])
          matchedFooterText = true
          continue
        }

        const ccMatch = rowJoined.match(/^抄送[：:]\s*(.+)$/)
        if (ccMatch) {
          fnCc = stripTrailingPeriod(ccMatch[1])
          matchedFooterText = true
          continue
        }

        if (rowJoined.includes('印发')) {
          matchedFooterText = true
          if (cells.length >= 2) {
            const leftText = extractTextFromXml(cells[0])
            const rightText = extractTextFromXml(cells[cells.length - 1])
            if (leftText && !leftText.includes('印发')) {
              fnPrinter = leftText
            }
            const dateMatch = rightText.match(/(.+?)印发$/)
            if (dateMatch) {
              fnPrintDate = dateMatch[1].trim()
            }
          } else {
            const singleMatch = rowJoined.match(/^(.+?)\s*(\d{4}年\d{1,2}月\d{1,2}日)印发$/)
            if (singleMatch) {
              fnPrinter = singleMatch[1].trim()
              fnPrintDate = singleMatch[2].trim()
            } else {
              fnPrintDate = rowJoined.replace(/印发$/, '').trim()
            }
          }
        }
      }

      if (matchedFooterText) {
        hasFooterNote = true
        footerNoteBlockIndex = idx
        break
      }

      // 底部浮动无文字表格且含图片 → 版记图片
      if (isBottomFloatTable && !text) {
        const img = await extractFirstImageFromXml(block.xml, docRels, zip, 24, 10, 80)
        if (img) {
          fnImage = img
          hasFooterNote = true
          footerNoteBlockIndex = idx
          break
        }
      }
    } else if (block.kind === 'p' && text) {
      const mainMatch = text.match(/^主送[：:]\s*(.+)$/)
      if (mainMatch) {
        fnMainRecipient = stripTrailingPeriod(mainMatch[1])
        hasFooterNote = true
        footerNoteBlockIndex = Math.min(footerNoteBlockIndex === -1 ? idx : footerNoteBlockIndex, idx)
      }
      const ccMatch = text.match(/^抄送[：:]\s*(.+)$/)
      if (ccMatch) {
        fnCc = stripTrailingPeriod(ccMatch[1])
        hasFooterNote = true
        footerNoteBlockIndex = Math.min(footerNoteBlockIndex === -1 ? idx : footerNoteBlockIndex, idx)
      }
      const printMatch = text.match(/^(.+?)\s*(\d{4}年\d{1,2}月\d{1,2}日)印发$/)
      if (printMatch) {
        fnPrinter = printMatch[1].trim()
        fnPrintDate = printMatch[2].trim()
        hasFooterNote = true
        footerNoteBlockIndex = Math.min(footerNoteBlockIndex === -1 ? idx : footerNoteBlockIndex, idx)
      }
    }
  }

  // 3. 提取版头（先扫描 word/header*.xml，再扫描正文前部区域）
  let copyNumber = ''
  let secretLevel = ''
  let urgency = ''
  const orgLines: string[] = []
  let orgNameSuffix = ''
  let orgNameFontFamily: string | undefined
  let orgNameFontSize: number | undefined
  let orgNameAlign: HeaderOrgAlign | undefined
  let docNumber = ''
  const signerNames: string[] = []
  let separatorStyle: HeaderSeparatorStyle | undefined
  let detectedLetterDoubleLine = false
  let headerImage: ExtractedImage | null = null

  // 检查 word/header1.xml 等页眉中是否放置了红头图片或红头文字
  const headerXmlFiles = Object.keys(zip.files)
    .filter((name) => /^word\/header\d*\.xml$/i.test(name))
    .sort()

  for (const headerPath of headerXmlFiles) {
    const hXml = await zip.file(headerPath)?.async('string')
    if (!hXml) continue
    const relsPath = headerPath.replace(/^word\//, 'word/_rels/') + '.rels'
    const hRels = parseRelsMap(await zip.file(relsPath)?.async('string'))
    if (!headerImage) {
      headerImage = await extractFirstImageFromXml(hXml, hRels, zip, 38, 12, 90)
    }
    const borderKind = detectRedBorderKind(hXml)
    if (borderKind === 'letter-double') detectedLetterDoubleLine = true
    else if (borderKind === 'solid' && !separatorStyle) separatorStyle = 'solid'
  }

  // 扫描正文顶部块（排除已识别为版记的块，最多扫前 14 个块，遇红线结束或遇长黑字正文停止）
  const headerScanLimit = Math.min(
    footerNoteBlockIndex === -1 ? blocks.length : footerNoteBlockIndex,
    14,
  )

  let passedRedSeparator = false
  for (let idx = 0; idx < headerScanLimit; idx++) {
    const block = blocks[idx]
    const fullText = extractTextFromXml(block.xml)

    // 检查图片（在遇到正文前）
    if (!headerImage && !passedRedSeparator && orgLines.length === 0) {
      const img = await extractFirstImageFromXml(block.xml, docRels, zip, 38, 12, 90)
      if (img) {
        headerImage = img
        continue
      }
    }

    const borderKind = detectRedBorderKind(block.xml)
    if (borderKind === 'letter-double') {
      detectedLetterDoubleLine = true
      passedRedSeparator = true
      continue
    }

    if (borderKind === 'solid') {
      separatorStyle = fullText.includes('★') ? 'star' : 'solid'
      passedRedSeparator = true
      break
    }

    // 信函双红线之后仅允许提取紧随其后的份号/密级/紧急/发文字号表格或段落
    if (passedRedSeparator) {
      if (!fullText) continue
      if (block.kind === 'tbl') {
        const rows = extractTableRows(block.xml)
        for (const cells of rows) {
          for (const cell of cells) {
            for (const pXml of extractParagraphsInXml(cell)) {
              const t = extractTextFromXml(pXml)
              if (!t) continue
              if (!copyNumber && /^\d{6}$/.test(t)) copyNumber = t
              else if (!secretLevel && /^(秘密|机密|绝密)/.test(t)) secretLevel = t
              else if (!urgency && /^(特急|加急|平急)/.test(t)) urgency = t
              else if (!docNumber && isDocNumberText(t)) docNumber = t
            }
          }
        }
        break
      }
      if (!docNumber && isDocNumberText(fullText)) {
        docNumber = fullText
      }
      break
    }

    if (block.kind === 'tbl') {
      const rows = extractTableRows(block.xml)
      let tableHandledAsHeader = false

      // 检查联合行文红头表格（左列红色机关名，右列红色缀字如「文件」）
      if (rows.length === 1 && rows[0].length === 2) {
        const leftParas = extractParagraphsInXml(rows[0][0])
        const rightParas = extractParagraphsInXml(rows[0][1])
        const leftRedLines: string[] = []
        let rightRedText = ''
        for (const lp of leftParas) {
          const runs = extractRuns(lp)
          if (runs.length > 0 && runs.every((r) => isRedHex(r.color))) {
            leftRedLines.push(runs.map((r) => r.text).join(''))
            if (!orgNameFontFamily) orgNameFontFamily = runs[0].font
            if (!orgNameFontSize && runs[0].sizePt) orgNameFontSize = runs[0].sizePt
            if (!orgNameAlign && extractParagraphAlignment(lp) === 'distribute') {
              orgNameAlign = 'distribute'
            }
          }
        }
        for (const rp of rightParas) {
          const runs = extractRuns(rp)
          if (runs.length > 0 && runs.every((r) => isRedHex(r.color))) {
            rightRedText += runs.map((r) => r.text).join('')
          }
        }
        if (leftRedLines.length > 0) {
          orgLines.push(...leftRedLines)
          if (rightRedText && rightRedText.length <= 4) {
            orgNameSuffix = rightRedText
          }
          tableHandledAsHeader = true
        }
      }

      // 检查发文字号 + 签发人表格
      if (!tableHandledAsHeader) {
        for (const cells of rows) {
          for (const cell of cells) {
            const cellText = extractTextFromXml(cell)
            if (!cellText) continue
            if (!docNumber && isDocNumberText(cellText)) {
              docNumber = cellText
              tableHandledAsHeader = true
              continue
            }
            const signerMatch = cellText.match(/^签发人[：:]\s*(.+)$/)
            if (signerMatch) {
              signerNames.push(signerMatch[1].trim())
              tableHandledAsHeader = true
              continue
            }
            if (signerNames.length > 0 && cellText.length <= 12 && !isDocNumberText(cellText)) {
              signerNames.push(cellText)
              tableHandledAsHeader = true
            }
          }
        }
      }

      if (tableHandledAsHeader) continue
      if (orgLines.length > 0 || headerImage) break
      continue
    }

    // 普通段落
    if (!fullText) continue

    const runs = extractRuns(block.xml)
    const isAllRed = runs.length > 0 && runs.every((r) => isRedHex(r.color))

    if (isAllRed && fullText !== '★') {
      orgLines.push(fullText)
      if (!orgNameFontFamily && runs[0].font) orgNameFontFamily = runs[0].font
      if (!orgNameFontSize && runs[0].sizePt) {
        orgNameFontSize = Math.min(72, Math.max(16, Math.round(runs[0].sizePt)))
      }
      const jc = extractParagraphAlignment(block.xml)
      if (!orgNameAlign) {
        orgNameAlign = jc === 'distribute' ? 'distribute' : 'center'
      }
      continue
    }

    if (orgLines.length === 0 && !headerImage) {
      if (!copyNumber && /^\d{6}$/.test(fullText)) {
        copyNumber = fullText
        continue
      }
      if (!secretLevel && /^(秘密|机密|绝密)/.test(fullText)) {
        secretLevel = fullText
        continue
      }
      if (!urgency && /^(特急|加急|平急)/.test(fullText)) {
        urgency = fullText
        continue
      }
    }

    if (!docNumber && isDocNumberText(fullText)) {
      docNumber = fullText
      continue
    }

    const signerMatch = fullText.match(/^签发人[：:]\s*(.+)$/)
    if (signerMatch) {
      signerNames.push(signerMatch[1].trim())
      continue
    }

    // 已经遇到非红头的普通文本（可能是公文标题或正文），停止向后扫描版头
    if (orgLines.length > 0 || headerImage || docNumber) {
      break
    }
  }

  const orgName = orgLines.join('\n')
  const hasHeader = Boolean(orgName || headerImage)

  if (hasHeader) {
    let format: DocumentFormat = 'standard'
    if (detectedLetterDoubleLine) {
      format = 'letter'
    } else if (/(?:命令|令)$/.test(orgName)) {
      format = 'command'
    } else if (/纪要$/.test(orgName)) {
      format = 'minutes'
    }

    patch.header = {
      enabled: true,
      format,
      copyNumber,
      secretLevel,
      urgency,
      orgName,
      orgNameSuffix,
      ...(orgNameFontFamily ? { orgNameFontFamily } : {}),
      ...(orgNameFontSize ? { orgNameFontSize } : {}),
      ...(orgNameAlign ? { orgNameAlign } : {}),
      docNumber,
      signer: signerNames.join('、'),
      separatorStyle: separatorStyle ?? (format === 'command' ? 'none' : 'solid'),
      customImageDataUrl: headerImage ? headerImage.dataUrl : '',
      ...(headerImage ? { customImageHeightMm: headerImage.heightMm } : {}),
    }

    if (headerImage) {
      summary.push('红头图片版头')
    } else {
      const firstLine = orgLines[0] ?? ''
      summary.push(`版头「${firstLine.length > 16 ? `${firstLine.slice(0, 16)}…` : firstLine}」`)
    }
    if (format === 'letter') summary.push('信函格式')
    else if (format === 'command') summary.push('命令格式')
    else if (format === 'minutes') summary.push('纪要格式')
    if (docNumber) summary.push(`文号 ${docNumber}`)
    if (signerNames.length > 0) summary.push('签发人')
  }

  if (hasFooterNote) {
    patch.footerNote = {
      enabled: true,
      mainRecipient: fnMainRecipient,
      cc: fnCc,
      printer: fnPrinter,
      printDate: fnPrintDate,
      customImageDataUrl: fnImage ? fnImage.dataUrl : '',
      ...(fnImage ? { customImageHeightMm: fnImage.heightMm } : {}),
    }
    summary.push(fnImage ? '自定义版记图片' : '末页版记')
  }

  if (hasMargins) {
    summary.push('页边距')
  }

  if (!hasHeader && !hasFooterNote) {
    throw new Error(
      '未在该 .docx 中识别到红头版头或末页版记（请确认文档包含红色发文机关标志、红头图片或抄送/印发版记）',
    )
  }

  return {
    patch,
    summary,
    hasHeader,
    hasFooterNote,
    hasMargins,
  }
}
