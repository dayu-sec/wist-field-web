import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'

/** 「复制」反馈的三态：空闲 / 已复制 / 失败。 */
export type CopyState = 'idle' | 'ok' | 'failed'

/**
 * 复制文本到剪贴板：优先 Clipboard API（HTTPS / localhost），失败时回落到
 * 临时 textarea + `execCommand`（非安全上下文 / 老浏览器）。返回是否成功。
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // 权限被拒 / 页面未聚焦：落到下面的兜底。
    }
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

/**
 * 点击复制的反馈状态：成功后 1.5s 内显示「已复制」，失败显示「复制失败」。
 * `label` 是这次复制的内容描述（哪一行），和剪贴板里的 JSON 一起给用户看。
 */
export function useCopyFeedback(): {
  state: CopyState
  label: string
  copy: (text: string, label: string) => void
} {
  const [state, setState] = useState<CopyState>('idle')
  const [label, setLabel] = useState('')
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = useCallback((text: string, nextLabel: string) => {
    void copyToClipboard(text).then((ok) => {
      setLabel(nextLabel)
      setState(ok ? 'ok' : 'failed')
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setState('idle'), 1_500)
    })
  }, [])

  return { state, label, copy }
}

/**
 * 这次点击该不该忽略：用户正在框选文本（想只选一段字段），或点在行内的
 * 链接 / 按钮 / 输入框上时，都不当作「复制整行」。
 */
function skipRowClick(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target as HTMLElement | null
  if (target?.closest('a, button, input, select, textarea')) return true
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false
  // 只有选区落在本行内才跳过；页面别处残留的选中不该挡住这次点击。
  return event.currentTarget.contains(selection.getRangeAt(0).commonAncestorContainer)
}

/**
 * 整行点击复制：返回可直接摊到 `<tr>` 的属性（点击 / 回车 / 空格都复制整行 JSON）。
 * `label` 决定提示里显示什么；不传则只显示「已复制」。
 */
export function useCopyRow(): {
  state: CopyState
  label: string
  rowProps: (row: unknown, label?: string) => {
    className: string
    tabIndex: number
    title: string
    onClick: (event: MouseEvent<HTMLElement>) => void
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
  }
} {
  const { state, label, copy } = useCopyFeedback()

  const rowProps = useCallback(
    (row: unknown, rowLabel?: string) => ({
      className: 'table__row--copy',
      tabIndex: 0,
      title: '点击复制该行 JSON',
      onClick: (event: MouseEvent<HTMLElement>) => {
        if (skipRowClick(event)) return
        copy(JSON.stringify(row, null, 2), rowLabel ?? '')
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        copy(JSON.stringify(row, null, 2), rowLabel ?? '')
      },
    }),
    [copy],
  )

  return { state, label, rowProps }
}
