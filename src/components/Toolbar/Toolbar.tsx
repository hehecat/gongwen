import { memo, useState, useRef, useCallback } from 'react'
import type { GongwenAST } from '../../types/ast'
import { SettingsModal } from '../SettingsModal/SettingsModal'
import './Toolbar.css'

interface ToolbarProps {
  ast: GongwenAST
  onExport: () => void
  onClear: () => void
  /** 文件导入回调 */
  onImport: (file: File) => void
  /** 是否正在导入中 */
  importing?: boolean
  /** 是否正在导出中 */
  exporting?: boolean
}

export const Toolbar = memo(function Toolbar({
  ast,
  onExport,
  onClear,
  onImport,
  importing,
  exporting,
}: ToolbarProps) {
  const hasContent = ast.title !== null || ast.body.length > 0
  const nodeCount = (ast.title ? 1 : 0) + ast.body.length
  const [showSettings, setShowSettings] = useState(false)
  const displayVersion = __APP_VERSION__.split('-')[0]
  const showV2Link = import.meta.env.BASE_URL !== './'
  const v2Href = `${import.meta.env.BASE_URL}v2/`

  // 隐藏的 file input 引用
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleImportClick = useCallback(() => {
    fileInputRef.current?.click()
  }, [])

  const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) onImport(file)
    // 重置 input 以允许连续选择同一文件
    e.target.value = ''
  }, [onImport])

  return (
    <div className="toolbar">
      <div className="toolbar-left">
        <h1 className="toolbar-title">公文排版工具</h1>
        <div className="toolbar-meta" aria-label="版本信息">
          <span className="toolbar-version">{displayVersion}</span>
        </div>
        {showV2Link && (
          <a
            className="toolbar-v2-link"
            href={v2Href}
            title="前往新版公文排版工作台（支持红头分散对齐、信函格式、DOCX 模板导入等）"
          >
            体验 v2 新版 ↗
          </a>
        )}
      </div>
      <div className="toolbar-right">
        {hasContent && (
          <span className="toolbar-stats">
            已识别 {nodeCount} 个段落
          </span>
        )}
        <button
          className="toolbar-btn toolbar-btn--settings"
          onClick={() => setShowSettings(true)}
          title="设置"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M6.5 1L6.87 2.96C6.08 3.24 5.37 3.67 4.77 4.22L2.87 3.5L1.37 6.1L2.93 7.4C2.85 7.76 2.8 8.12 2.8 8.5C2.8 8.88 2.85 9.24 2.93 9.6L1.37 10.9L2.87 13.5L4.77 12.78C5.37 13.33 6.08 13.76 6.87 14.04L7.25 16H9.75L10.13 14.04C10.92 13.76 11.63 13.33 12.23 12.78L14.13 13.5L15.63 10.9L14.07 9.6C14.15 9.24 14.2 8.88 14.2 8.5C14.2 8.12 14.15 7.76 14.07 7.4L15.63 6.1L14.13 3.5L12.23 4.22C11.63 3.67 10.92 3.24 10.13 2.96L9.75 1H6.5Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" fill="none"/>
            <circle cx="8.5" cy="8.5" r="2.5" stroke="currentColor" strokeWidth="1.2" fill="none"/>
          </svg>
          <span>设置</span>
        </button>
        <button
          className="toolbar-btn toolbar-btn--import"
          onClick={handleImportClick}
          disabled={importing}
          title="导入 .docx 或 .txt 文件"
        >
          {importing ? '导入中…' : '导入'}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".docx,.txt,.doc,.wps"
          onChange={handleFileChange}
          style={{ display: 'none' }}
        />
        <button
          className="toolbar-btn toolbar-btn--clear"
          onClick={onClear}
          disabled={!hasContent}
        >
          清空
        </button>
        <button
          className="toolbar-btn toolbar-btn--export"
          onClick={onExport}
          disabled={!hasContent || exporting}
        >
          导出 Word
        </button>
      </div>
      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
    </div>
  )
})
