import { ImageRun } from 'docx'
import { A4_WIDTH_MM } from '../layout/constants'
import type { DocumentConfig } from '../types/documentConfig'

function decodeBase64(base64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  }
  return new Uint8Array(Buffer.from(base64, 'base64'))
}

function readImageDimensions(
  bytes: Uint8Array,
  type: 'png' | 'jpg',
): { width: number; height: number } | null {
  if (type === 'png' && bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
    const width = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]
    const height = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]
    if (width > 0 && height > 0) return { width, height }
  }
  if (type === 'jpg' && bytes.length >= 4 && bytes[0] === 0xFF && bytes[1] === 0xD8) {
    let i = 2
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xFF) {
        i++
        continue
      }
      const marker = bytes[i + 1]
      if (marker === 0xC0 || marker === 0xC1 || marker === 0xC2) {
        const height = (bytes[i + 5] << 8) | bytes[i + 6]
        const width = (bytes[i + 7] << 8) | bytes[i + 8]
        if (width > 0 && height > 0) return { width, height }
        break
      }
      if (i + 3 >= bytes.length) break
      const segLen = (bytes[i + 2] << 8) | bytes[i + 3]
      if (segLen < 2) break
      i += 2 + segLen
    }
  }
  return null
}

export function parseImageDataUrl(
  dataUrl: string,
): { type: 'png' | 'jpg'; data: Uint8Array } | null {
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/i)
  if (!match) return null
  const type = match[1].toLowerCase() === 'png' ? 'png' : 'jpg'
  try {
    return { type, data: decodeBase64(match[2]) }
  } catch {
    return null
  }
}

export function createFittedImageRun(
  dataUrl: string,
  targetHeightMm: number,
  config: DocumentConfig,
): ImageRun | null {
  const parsed = parseImageDataUrl(dataUrl)
  if (!parsed) return null

  const pxPerMm = 96 / 25.4
  const maxWidthPx = Math.max(
    120,
    (A4_WIDTH_MM - config.margins.left * 10 - config.margins.right * 10) * pxPerMm,
  )
  const targetHeightPx = Math.max(20, targetHeightMm * pxPerMm)
  const dims = readImageDimensions(parsed.data, parsed.type)

  let width = maxWidthPx
  let height = targetHeightPx
  if (dims) {
    const ratio = dims.width / dims.height
    width = targetHeightPx * ratio
    if (width > maxWidthPx) {
      width = maxWidthPx
      height = width / ratio
    }
  }

  return new ImageRun({
    type: parsed.type,
    data: parsed.data,
    transformation: { width: Math.round(width), height: Math.round(height) },
  })
}
