import type { StoreCatalog } from '../../appStore/catalogTypes'
import type { StoreAppState } from '../../appStore/localApps'

const DEMO_SHA = '6f4b7e2c9a1d5f8034c7b2e19a0d4f6c8b3e2a1f5c9d7e0b4a6f8c2e1d3b5a79'

function svgIcon(bg: string, fg: string, glyph: string): { type: 'data'; dataUrl: string } {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="${bg}"/><text x="50%" y="53%" dominant-baseline="middle" text-anchor="middle" fill="${fg}" font-family="Segoe UI,system-ui,sans-serif" font-weight="700" font-size="26">${glyph}</text></svg>`
  return { type: 'data', dataUrl: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}` }
}

function makeAsset(id: string, version: string, sizeBytes: number) {
  return {
    windows: {
      downloadUrl: `https://github.com/eucli-projects/${id}/releases/download/v${id}-${version}/${id}-${version}-windows.zip`,
      sha256: DEMO_SHA,
      sizeBytes,
    },
  }
}

export function isBrowserDirectStoreDemoEnabled(search?: string): boolean {
  const rawSearch = search ?? (typeof window !== 'undefined' && window.location ? window.location.search : '')
  const value = new URLSearchParams(rawSearch).get('previewStoreDemo')
  if (value === null) return false
  const normalized = value.trim().toLowerCase()
  return normalized === '1' || normalized === 'true' || normalized === ''
}

export function buildPreviewStoreDemoCatalog(): StoreCatalog {
  return {
    catalogVersion: 2,
    generatedAt: '2026-12-31T12:00:00Z',
    apps: [
      {
        type: 'desktop-app',
        id: 'agent-deck',
        name: 'Agent Deck',
        description: '多 Agent 调度服务端桌面可视化视窗，实时监控队列与会话执行态。',
        summary: 'Agent Deck 是 eucli-agent-scheduler 的官方桌面工作台，面向多智能体并行编排场景打造。\n\n核心特性：\n• 实时追踪多个 Agent 会话状态、任务耗时与事件日志流\n• 支持直接唤起暂停、重试与日志回放，无需反复切换终端\n• 自动对接本地调度服务端，支持独立快捷键秒级呼出',
        homepageUrl: 'https://github.com/eucli-projects/agent-deck',
        version: '0.2.0',
        icon: svgIcon('#EFE7FA', '#5E3F99', 'AD'),
        platforms: makeAsset('agent-deck', '0.2.0', 7_820_000),
        commands: [
          { id: 'open-deck', title: '打开调度视窗', hotkey: 'Alt+D' },
          { id: 'new-job', title: '新建调度任务' },
        ],
        versions: [
          {
            version: '0.2.0',
            tag: 'vagent-deck-0.2.0',
            publishedAt: '2026-12-31T09:30:00Z',
            changelog: '• 新增多会话时间线总览，支持按运行态快速筛选\n• 优化高频日志流滚动性能，内存占用降低约 35%\n• 修复服务端重启后偶发状态未自动重连的问题',
            platforms: makeAsset('agent-deck', '0.2.0', 7_820_000),
          },
          {
            version: '0.1.7',
            tag: 'vagent-deck-0.1.7',
            publishedAt: '2026-12-30T14:20:00Z',
            changelog: '• 支持自定义面板默认排序与会话置顶\n• 修复 Windows 高 DPI 缩放下工具栏文字轻微裁切',
            platforms: makeAsset('agent-deck', '0.1.7', 7_640_000),
          },
          {
            version: '0.1.4',
            tag: 'vagent-deck-0.1.4',
            publishedAt: '2026-12-29T18:10:00Z',
            changelog: '• 新增任务失败一键复制诊断上下文\n• 精简初始安装包体积',
            platforms: makeAsset('agent-deck', '0.1.4', 7_590_000),
          },
          {
            version: '0.1.0',
            tag: 'vagent-deck-0.1.0',
            publishedAt: '2026-12-28T11:00:00Z',
            platforms: makeAsset('agent-deck', '0.1.0', 7_410_000),
          },
        ],
      },
      {
        type: 'desktop-app',
        id: 'hypercortex',
        name: 'HyperCortex',
        description: '本地优先知识库、双链笔记与附件工作台，支持瞬时全文检索。',
        summary: 'HyperCortex 将碎片记录、项目规范与文档附件组织在同一套本地优先工作空间里。\n\n亮点能力：\n• 全文秒级索引与标签聚合视图，完全离线可用\n• 原生 Markdown 编辑体验与双向链接跳转\n• 深度集成 Fast Window 快捷入口，随时随地一键新建笔记',
        version: '0.4.30',
        icon: svgIcon('#1D2432', '#F5D26A', 'HC'),
        platforms: makeAsset('hypercortex', '0.4.30', 14_300_000),
        commands: [
          { id: 'new-note', title: '新建笔记', hotkey: 'Alt+N' },
          { id: 'search-kb', title: '全局检索知识库' },
        ],
        versions: [
          {
            version: '0.4.30',
            tag: 'vhypercortex-0.4.30',
            publishedAt: '2026-12-30T21:15:00Z',
            changelog: '• 升级附件预览引擎，PDF 与大图打开速度显著提升\n• 新增侧栏大纲自动跟随当前段落',
            platforms: makeAsset('hypercortex', '0.4.30', 14_300_000),
          },
          {
            version: '0.4.28',
            tag: 'vhypercortex-0.4.28',
            publishedAt: '2026-12-27T16:40:00Z',
            changelog: '• 修复代码围栏内嵌套符号导致预览排版错位\n• 改进本地索引增量重建机制',
            platforms: makeAsset('hypercortex', '0.4.28', 14_120_000),
          },
          {
            version: '0.4.24',
            tag: 'vhypercortex-0.4.24',
            publishedAt: '2026-12-22T09:05:00Z',
            changelog: '• 新增附件拖拽入库与自动去重',
            platforms: makeAsset('hypercortex', '0.4.24', 13_950_000),
          },
        ],
      },
      {
        type: 'desktop-app',
        id: 'eucli-code-factory-console',
        name: 'eucli-repodesk',
        description: '多分支仓库登记与只读 Git 视图客户端，统一洞察并行工作树。',
        summary: '专为多分支并行开发空间（worktrees）打造的只读 Git 检视控制台。\n\n• 跨工作树集中查看分支状态、提交图谱与文件差异\n• 内置 eucli-rdd 服务端并支持无缝切换至远端实例\n• 轻量只读设计，绝不干扰正在执行构建的工作目录',
        version: '0.15.0',
        icon: svgIcon('#E2F3EC', '#1B6B50', 'RD'),
        platforms: makeAsset('eucli-code-factory-console', '0.15.0', 11_250_000),
        commands: [{ id: 'open-console', title: '打开仓库视图' }],
        versions: [
          {
            version: '0.15.0',
            tag: 'veucli-code-factory-console-0.15.0',
            publishedAt: '2026-12-31T06:10:00Z',
            changelog: '• 新增多工作树并行 diff 并排对照视图\n• 优化大仓库提交历史虚拟滚动流畅度',
            platforms: makeAsset('eucli-code-factory-console', '0.15.0', 11_250_000),
          },
          {
            version: '0.13.0',
            tag: 'veucli-code-factory-console-0.13.0',
            publishedAt: '2026-12-26T13:00:00Z',
            changelog: '• 支持记住最近访问的仓库分组折叠状态',
            platforms: makeAsset('eucli-code-factory-console', '0.13.0', 10_980_000),
          },
        ],
      },
      {
        type: 'desktop-app',
        id: 'clipboard-history',
        name: '剪贴板历史',
        description: '轻量剪贴板历史记录与收藏夹，支持文本与图片快速回填。',
        summary: '随时回溯近期复制过的文本、代码片段与截图，支持置顶常用模板与关键词即时过滤。',
        version: '1.0.15',
        icon: svgIcon('#E5F2F8', '#226C8A', 'CB'),
        platforms: makeAsset('clipboard-history', '1.0.15', 5_420_000),
        commands: [{ id: 'open-history', title: '打开剪贴板历史', hotkey: 'Alt+V' }],
        versions: [
          {
            version: '1.0.15',
            tag: 'vclipboard-history-1.0.15',
            publishedAt: '2026-12-25T10:00:00Z',
            changelog: '• 修复高频截图复制偶发缩略图空白的问题',
            platforms: makeAsset('clipboard-history', '1.0.15', 5_420_000),
          },
          {
            version: '1.0.12',
            tag: 'vclipboard-history-1.0.12',
            publishedAt: '2026-12-18T10:00:00Z',
            changelog: '• 新增纯文本粘贴快捷开关',
            platforms: makeAsset('clipboard-history', '1.0.12', 5_310_000),
          },
        ],
      },
      {
        type: 'service-app',
        id: 'eucli-agent-scheduler',
        name: 'eucli-agent-scheduler',
        description: '插件驱动的中央多 Agent 调度服务端，负责后台排队与会话托管。',
        summary: '作为本地常驻核心调度服务端，为 Agent Deck 与各类自动化工作流提供稳定的任务编排、并发限流与状态订阅接口。',
        version: '0.4.0',
        icon: svgIcon('#E7EEF9', '#2E5EA8', 'AS'),
        platforms: makeAsset('eucli-agent-scheduler', '0.4.0', 9_150_000),
        versions: [
          {
            version: '0.4.0',
            tag: 'veucli-agent-scheduler-0.4.0',
            publishedAt: '2026-12-31T08:00:00Z',
            changelog: '• 新增任务优先级队列与优雅停止钩子\n• 增强崩溃后状态恢复幂等保障',
            platforms: makeAsset('eucli-agent-scheduler', '0.4.0', 9_150_000),
          },
          {
            version: '0.3.2',
            tag: 'veucli-agent-scheduler-0.3.2',
            publishedAt: '2026-12-28T15:30:00Z',
            changelog: '• 优化心跳检测开销与日志按日切分',
            platforms: makeAsset('eucli-agent-scheduler', '0.3.2', 8_920_000),
          },
        ],
      },
      {
        type: 'service-app',
        id: 'eucli-box',
        name: 'eucli-box',
        description: '本地常驻 AI Agent 执行内核，提供统一工具调用与沙箱管理。',
        summary: '轻量化后台服务内核，面向桌面应用提供统一模型路由、本地工具执行与会话持久化基础设施。',
        version: '0.1.49',
        icon: svgIcon('#E3F4EE', '#207259', 'BX'),
        platforms: makeAsset('eucli-box', '0.1.49', 16_800_000),
        versions: [
          {
            version: '0.1.49',
            tag: 'veucli-box-0.1.49',
            publishedAt: '2026-12-29T19:00:00Z',
            changelog: '• 提升流式输出稳定性与长连接保活表现',
            platforms: makeAsset('eucli-box', '0.1.49', 16_800_000),
          },
          {
            version: '0.1.46',
            tag: 'veucli-box-0.1.46',
            publishedAt: '2026-12-24T12:00:00Z',
            changelog: '• 修复高并发请求下的上下文缓存释放时机',
            platforms: makeAsset('eucli-box', '0.1.46', 16_540_000),
          },
        ],
      },
    ],
  }
}

const PREVIEW_STORE_LOCAL_STATES: Record<string, StoreAppState> = {
  'agent-deck': { id: 'agent-deck', state: 'installed', version: '0.1.7' },
  hypercortex: { id: 'hypercortex', state: 'installed', version: '0.4.30' },
  'eucli-code-factory-console': { id: 'eucli-code-factory-console', state: 'notInstalled' },
  'clipboard-history': { id: 'clipboard-history', state: 'broken' },
  'eucli-agent-scheduler': { id: 'eucli-agent-scheduler', state: 'installed', version: '0.3.2' },
  'eucli-box': { id: 'eucli-box', state: 'installed', version: '0.1.49' },
}

export function previewStoreDemoAppState(id: string): StoreAppState {
  return PREVIEW_STORE_LOCAL_STATES[id] ?? { id, state: 'notInstalled' }
}
