> 归属：[通用验证原子](../README.md)

# verify-ui-light：轻量界面直连档

在仓内 `localinst` 自隔离会话内拉起 Vite 开发服务，用无头 Chromium/Edge 经原生 CDP 高频验证宿主现役界面链路。整条链路不启动桌面宿主、不写源码树、不占用宿主真实端口。

## 入口

```text
node .dev-tools/general-verification-tools/verify-ui-light/run.mjs
```

由仓根 `eucli-run.json` 的 `atom-ui-light` 登记，也可经封装 `verify-e2e` 与真实静默宿主档串行执行。

## 前置条件

- Node.js 22+（CDP 驱动使用 Node 内置 WebSocket，不引入第三方包）；
- 已执行 `pnpm install`；
- 本机存在 Edge 或 Chrome。可用 `FAST_WINDOW_CDP_BROWSER`（或 `CHROME_PATH` / `EDGE_PATH`）显式指定浏览器可执行文件。

## 验证内容

1. 宿主主页以纯单图标自由桌面网格挂载，搜索框可用，已注册应用条目正常展示；
2. 无需切换模式直接拖拽图标到任意空格 (4, 2)（确认邻居不左移跳动），再拖到已占格子验证精准互换，并验证刷新后坐标保持；
3. 分别搜索应用与快捷入口，检查主页不再显示已退役的能力登记、导入插件、旧布局切换与排序模式按钮；
4. 设置页（分类胶囊自然居中、无插件管理/WebView 分类）、外观面板、应用注册面板、应用商店依次可切换，无白屏；
5. 宿主更新徽章与应用更新转圈预览态下验证图标外围转圈动效、左侧新版本胶囊、点击跳转宿主更新、频率切换与独立忽略；
6. 全程 0 个 `console.error`、0 个未捕获 `pageerror`；
7. 会话回收后 Vite 端口关闭、哨兵主目录全空、源码工作区 `git status` 前后一致。

## 隔离机制

- 由 `.dev-tools/common/node-cdp/` 分配动态回环端口与隔离会话，直接托管 `scripts/dev-web-harness.mjs`；
- `FAST_WINDOW_BROWSER_DIRECT=1` 只在该开发服务进程内生效，`vite.config.ts` 据此把 `@tauri-apps/*` 别名到 `src/host/browserDirect/` 受控适配层，并注册只读元数据端点 `/__fast_window_dev_endpoint`；
- Vite `cacheDir` 改道 `FAST_WINDOW_VITE_CACHE_DIR`（会话临时目录），绝不写入源码树；
- 无头浏览器使用 `--remote-debugging-port=0` 与会话内的独立用户数据目录，端口由浏览器自选，不与宿主机既有调试端口冲突；
- 运行前后自动校验 `git status --porcelain` 与哨兵用户主目录零越界写入。

## 输出与证据

- 每个检查项打印 `PASS | ...`，末尾打印 `ALL PASS | verify-ui-light | 总耗时 ...`；
- 明细报告写入租约证据目录：`fast-window-ui-light/<lease>/ui-light-report.json`（含控制台告警、页面错误与各步骤状态）；
- 失败时以非 0 退出，并原样打印 console.error / pageerror 内容。
