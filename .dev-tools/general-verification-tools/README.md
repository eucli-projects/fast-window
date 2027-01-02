> 归属：[开发工具总索引](../README.md)

# `general-verification-tools`：宿主应用栈与原生 CDP 验证插件

本目录存放 `fast-window` 专属的插件式验证原子（与 `.dev-tools/cmd/` 中的纯 Go `eucli-test-base` 通用底座互补，模板版本见 `eucli-templates.json`）。每颗原子独立可执行、自带离线单测，共享底层位于 [`.dev-tools/common/`](../common/README.md)（`node-cdp/` 与 `host-harness/`），并统一通过仓根 `eucli-run.json` 编排。

## 插件原子清单

| 工具 | 干嘛的 | 入口 |
| --- | --- | --- |
| [verify-app-lint](verify-app-lint/README.md) | 前端与双 Rust crate 静态检查插槽：`tsc --noEmit`、类型感知 `eslint .`、`src-tauri` 与 `fastwindow-cli` 双 crate `cargo clippy -- -D warnings`；支持 `--frontend-only` / `--rust-only` 按栈分流与 `--rust-test` 双 crate 单元测试 | `node .dev-tools/general-verification-tools/verify-app-lint/run.mjs` |
| [verify-host-isolation](verify-host-isolation/README.md) | 宿主完整自隔离自检器：双宿主并发隔离、数据目录锁冲突拒绝、控制端口冲突拒绝、参数覆盖优先级、哨兵目录零越界与停机清零 | `node .dev-tools/general-verification-tools/verify-host-isolation/run.mjs` |
| [verify-host-testdata](verify-host-testdata/README.md) | 宿主测试数据端到端验收：生成器契约自检、`showcase` 真实宿主装载与界面展示、故障样本负向注册与注册表零篡改 | `node .dev-tools/general-verification-tools/verify-host-testdata/run.mjs` |
| [verify-ui-light](verify-ui-light/README.md) | 轻量界面直连档：受控浏览器适配层 + 无头 CDP 验证主页应用与快捷入口搜索、设置、应用商店与应用注册视图 | `node .dev-tools/general-verification-tools/verify-ui-light/run.mjs` |
| [verify-ui-property](verify-ui-property/README.md) | 固定种子 UI 状态机探索：主页搜索、列表点击、各宿主页与设置页签随机转移，每步核验根容器非空与 0 console error / 0 pageerror | `node .dev-tools/general-verification-tools/verify-ui-property/run.mjs` |
| [verify-host-silent](verify-host-silent/README.md) | 真实静默桌面宿主实机档：0 可见窗口、WebView2 CDP、数据隔离与真实 `fwin` 注册正/负向闭环 | `node .dev-tools/general-verification-tools/verify-host-silent/run.mjs` |
| [verify-service-discovery](verify-service-discovery/README.md) | 真实宿主 + 模拟应用服务发现与直连端到端验收（覆盖发现、隔离、精确连接、3 秒超时、透明转交、重启重连与双宿主多实例隔离） | `node .dev-tools/general-verification-tools/verify-service-discovery/run.mjs` |

## `eucli-run` 封装入口

底层原子统一由仓根 `eucli-run.json` 声明，经纯 Go 编排器 `go -C .dev-tools run ./cmd/run-actions --root .. <动作名>` 或 `eucli-run` 执行：

| 封装 | 用途 |
| --- | --- |
| `verify-static` | Go 静态门禁 + 前端/双 Rust crate 静态检查 + 密钥扫描 + 文档体检 + 版本 SSOT / 多栈 Lint / 超时 / 造数目录基线 + 体系元自检 + 宿主版本校验 |
| `verify-unit` | Go 开发工具单测 + 构建脚本单测 + 前端单测与治理契约 + TS 属性测试 + 双 Rust crate 单测（含 `proptest`）+ Node 验证插件单测 |
| `verify-ui-fast` | 轻量界面直连档（`atom-ui-light`）+ 固定种子 UI 状态机探索（`atom-ui-property`） |
| `verify-fast` | 快速闭环：`verify-static` → `verify-unit` |
| `verify-e2e` | 宿主隔离实机与模拟应用服务发现直连验收（`atom-ui-light` → `atom-host-silent` → `atom-service-discovery`） |
| `verify-placeholders` | 运行全部 9 个按仓定制占位入口并打印补全/清理指引 |
| `verify-instances` | 经 Go `ci-route` 默认路由至云端 CI 执行真机实例全量验收 |
| `verify-instances-local` | 本机兜底与 Windows 云端 CI 实际执行的真机实例全量验收（底座原子 + 占位入口 + 全部宿主实机插件） |
| `verify-all` | 经 Go `ci-route` 默认路由至云端 CI 执行全量闭环 |
| `verify-all-local` | 本机兜底：`verify-static` → `verify-unit` → `verify-instances-local` |

## 自测

```powershell
go -C .dev-tools run ./cmd/run-actions --root .. atom-test-app-plugins
```

<!-- edm-dep: eucli-run.json @ 2ce2adc49609 -->
