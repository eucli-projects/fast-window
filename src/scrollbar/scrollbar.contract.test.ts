import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      collectSourceFiles(full, out)
      continue
    }
    if (!/\.(ts|tsx|css)$/.test(entry.name)) continue
    if (/\.test\.(ts|tsx)$/.test(entry.name)) continue
    out.push(full)
  }
  return out
}

describe('全局自定义悬浮滚动条防回归契约', () => {
  it('全局样式表从根上禁用原生滚动条，且自定义浮层层级高于 MUI Popover/Dialog', () => {
    const css = fs.readFileSync(path.join(srcRoot, 'styles.css'), 'utf8')
    expect(css).toMatch(/scrollbar-width:\s*none/)
    expect(css).toMatch(/\*::-webkit-scrollbar\s*\{[^}]*display:\s*none/s)
    expect(css).toContain('.fw-scrollbar-viewport')
    const zIndexMatch = /\.fw-scrollbar-viewport\s*\{[^}]*z-index:\s*(\d+)/s.exec(css)
    expect(Number(zIndexMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(1400)
  })

  it('应用入口统一安装全局悬浮滚动条控制器并挂载浮层视口', () => {
    const mainSource = fs.readFileSync(path.join(srcRoot, 'main.tsx'), 'utf8')
    expect(mainSource).toContain('installOverlayScrollbar()')
    expect(mainSource).toContain('<OverlayScrollbarViewport />')
  })

  it('业务组件不私自写散落的 ::-webkit-scrollbar 或局部遮盖补丁', () => {
    const offenders: string[] = []
    for (const file of collectSourceFiles(srcRoot)) {
      const rel = path.relative(srcRoot, file).replace(/\\/g, '/')
      if (rel === 'styles.css') continue
      const content = fs.readFileSync(file, 'utf8')
      if (content.includes('::-webkit-scrollbar') || /scrollbarWidth\s*:\s*['"]none['"]/.test(content)) {
        offenders.push(rel)
      }
    }
    expect(offenders).toEqual([])
  })
})
