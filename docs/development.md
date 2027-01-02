> 归属：[Fast Window 架构与专题文档](README.md)

# 开发、构建与自动化验证

本文记录 Fast Window 宿主仓的本地开发入口、构建命令与自动化验证矩阵（通用测试与治理底座对齐 `eucli-repo-base` + `eucli-test-base`，模板版本印记以仓根 `eucli-templates.json` 为准）。

## 环境要求

- Node.js 22+ 与 `pnpm`（版本固定在 `package.json` 的 `packageManager` 字段）
- Go 1.24+ 与 `golangci-lint` v2（驱动 `.dev-tools` 纯标准库 Go 治理与验证底座）
- Rust stable + Cargo + `clippy`（`src-tauri` 与 `fastwindow-cli` 两个 crate）
- Windows 开发需要 MSVC 工具链
- 静态密钥扫描需要本机可用的 `gitleaks`（可通过 `GITLEAKS_BIN` 或 `PATH` 提供）
- 静态文档体检需要本机可用的 `edm` 0.4+（可通过 `--edm-bin`、`EDM_BIN` 或 `PATH` 提供）

## 安装与开发

```bash
pnpm install
pnpm run dev          # 仅前端浏览器预览
pnpm run tauri -- dev # 桌面宿主（Tauri Dev，推荐）
```

`pnpm run tauri -- dev` 会读取用户本机的 `launch/launch.local.json`（不进 Git）；多实例与端口配置见 [launch/README.md](../launch/README.md)。

## 构建

```bash
pnpm run build                              # 仅前端产物
pnpm run host:build:msi -- --keep-version   # 宿主 Windows MSI 安装包（复用当前版本）
```

发布新版本前请先通过 `node scripts/bump-host-version.mjs --bump patch`（或 `minor` / `major` / `--version <x.y.z>`）同步升版并提交合入 `main`，再触发 [`.github/workflows/release-host.yml`](../.github/workflows/release-host.yml) 完成云端发布；直接执行底层 Tauri build 会被仓内发布构建策略拦截。

## 静态门禁

| 命令 | 覆盖范围 |
| --- | --- |
| `pnpm run typecheck` | TypeScript 类型检查（`tsc --noEmit`） |
| `pnpm run lint` | ESLint v9 Flat Config：推荐规则基线 + 类型感知 `@typescript-eslint/no-floating-promises` + `no-empty`（禁空 `catch`）+ `no-unused-vars` + `max-depth` + `complexity` + 三条治理规则 |
| `node .dev-tools/general-verification-tools/verify-app-lint/run.mjs` | 上述两项 + 双 Rust crate `cargo clippy --all-targets -- -D warnings`（激活 `[lints.clippy]`），4/4 PASS |
| `go -C .dev-tools run ./cmd/verify-static-lint --root ..` | `.dev-tools` 纯 Go 模块 `gofmt` / `go build` / `go vet` / `golangci-lint` v2 静态门禁 |

前端治理规则以 `src/contracts/governanceRatchet.json` 为唯一事实源：

- 禁止新增 `useEffect` 与原生命令式定时器；存量调用按精确文件清单登记，基线只降不升；
- 仅 `src/host/**`、`src/main.tsx` 与棘轮清单登记的文件可以直接导入 `@tauri-apps/*`；
- `src/contracts/governanceRatchet.contract.test.ts` 用 TypeScript AST 校验清单与基线，并用真实 ESLint 对临时构造的违规样本做红灯负向反证。

全仓已彻底退役旧版 V2 插件体系与内置 WebView 能力，所有现役前端源码与双 Rust crate 统一纳入严格静态与自动化测试门禁。

## 自动化验证

本地与云端共享同一套基于根目录 `eucli-run.json` 的只读检查与测试动作清单，既可以通过 `eucli-run` 调用，也可以直接通过纯 Go 跨平台动作执行器 `go -C .dev-tools run ./cmd/run-actions --root ..` 顺序或有界并行执行：

```bash
go -C .dev-tools run ./cmd/run-actions --root .. --list
go -C .dev-tools run ./cmd/run-actions --root .. verify-static
go -C .dev-tools run ./cmd/run-actions --root .. verify-unit
go -C .dev-tools run ./cmd/run-actions --root .. verify-fast
go -C .dev-tools run ./cmd/run-actions --root .. verify-ui-fast
go -C .dev-tools run ./cmd/run-actions --root .. verify-e2e
go -C .dev-tools run ./cmd/run-actions --root .. verify-instances
go -C .dev-tools run ./cmd/run-actions --root .. verify-instances-local
go -C .dev-tools run ./cmd/run-actions --root .. verify-all
go -C .dev-tools run ./cmd/run-actions --root .. verify-all-local
go -C .dev-tools run ./cmd/run-actions --root .. ci-status
go -C .dev-tools run ./cmd/run-actions --root .. ci-watch
go -C .dev-tools run ./cmd/run-actions --root .. ci-logs-sync
```

| 封装 | 内容 |
| --- | --- |
| `verify-static` | Go 静态门禁 → 前端与双 Rust crate 静态检查 → 静态密钥扫描（`dir` / `staged` / `git`）→ 静态文档体检（`edm`）→ 版本 SSOT 基线 → 多栈 Lint 配置基线 → 防硬编码超时基线 → 造数目录只读基线（`atom-verify-testdata-static`）→ 测试体系元自检（含 `SIZE-01`、`CI-01/02`、`ISO-02`、`TPL-01`）→ 宿主版本一致性校验 |
| `verify-unit` | Go 开发工具单测 → 构建脚本单测 → 前端单测与治理契约 → TS 属性测试（`fast-check`）→ 双 Rust crate 单测（含 `proptest`）→ Node 隔离底座/造数器/预览与实机插件单测 |
| `dev-preview` | 一键拉起本地隔离宿主预览实例（自动灌数、分配 CDP 与控制端口，详情见 [.dev-tools/dev-preview](../.dev-tools/dev-preview/README.md)） |
| `verify-ui-fast` | 轻量界面直连档（`atom-ui-light`）→ 固定种子 UI 状态机探索（`atom-ui-property`） |
| `verify-fast` | `verify-static` → `verify-unit`，用于提交前的本机快速闭环 |
| `verify-e2e` | 轻量界面直连档（`atom-ui-light`）→ 真实静默宿主实机档（`atom-host-silent`）→ 服务发现与直连模拟应用验收档（`atom-service-discovery`） |
| `verify-placeholders` | 运行 9 个按仓定制可运行占位入口并打印补全/清理指引 |
| `verify-instances` | 默认经 [.dev-tools/cmd/ci-route](../.dev-tools/cmd/ci-route/README.md) 路由到 GitHub Actions 云端 CI 执行真机实例全量验收（结束后自动归档当次日志） |
| `verify-instances-local` | 本机兜底与 Windows 云端 CI 实际执行的真机实例全量验收（Go 底座自隔离/造数/可复现构建/性能基准 + 占位入口 + 宿主隔离/界面/造数/静默宿主/服务发现实机验收） |
| `verify-all` | 默认经 [.dev-tools/cmd/ci-route](../.dev-tools/cmd/ci-route/README.md) 路由到云端 CI 执行全量闭环（结束后自动归档当次日志） |
| `verify-all-local` | 本机兜底：`verify-static` → `verify-unit` → `verify-instances-local` |
| `ci-status` | 查看最近 5 次云端 CI 运行状态（`gh run list --limit 5`） |
| `ci-watch` | 以 30 秒轮询间隔监听云端 CI 并透传退出码（`gh run watch --interval 30 --exit-status`） |
| `ci-logs-sync` | 经 [.dev-tools/cmd/ci-logs](../.dev-tools/cmd/ci-logs/README.md) 增量补拉最近 100 次云端测试与发版完整日志、作业耗时与汇总索引至本地滚动档案 |

底层原子可单独直调：

```bash
node .dev-tools/eucli-testdata/cli.mjs list
node .dev-tools/eucli-testdata/cli.mjs generate --out <源码树之外的目录> --preset showcase
node .dev-tools/general-verification-tools/verify-app-lint/run.mjs --rust-test
go -C .dev-tools run ./cmd/verify-secret-scan --root .. --mode dir
go -C .dev-tools run ./cmd/verify-doc-check --root ..
node .dev-tools/general-verification-tools/verify-host-isolation/run.mjs --skip-build
node .dev-tools/general-verification-tools/verify-ui-light/run.mjs
node .dev-tools/general-verification-tools/verify-ui-property/run.mjs --seed 20261212 --steps 30
node .dev-tools/general-verification-tools/verify-host-silent/run.mjs --skip-build
node .dev-tools/general-verification-tools/verify-service-discovery/run.mjs --skip-build
node .dev-tools/general-verification-tools/verify-host-testdata/run.mjs --skip-build
node scripts/bump-host-version.mjs --check
```

宿主测试数据由零依赖生成器 [.dev-tools/eucli-testdata](../.dev-tools/eucli-testdata/README.md) 统一产出：`minimal` / `showcase` / `stress` / `faults` 四个预设配合 `registered-apps`、`host-preferences`、`bulk-random`、`corrupt-config`、`corrupt-packages` 主题原子，支持固定种子确定性与 `--append` 批次追加；输出路径强制位于源码树之外，`--reset` 只清理带生成器标记的目录。端到端装载与负向注册验证见 [verify-host-testdata](../.dev-tools/general-verification-tools/verify-host-testdata/README.md)。

界面与宿主实机验证（含隔离自检与测试数据端到端）要求 Node.js 22+（CDP 驱动使用内置 WebSocket）且已执行 `pnpm install`，不依赖任何外部租约服务；真实宿主档首次运行会自动编译 `fast-window.exe` 与 `fwin.exe`。启动参数覆盖与多开隔离见 [launch/README.md](../launch/README.md)，共享支撑底座见 [.dev-tools/common/README.md](../.dev-tools/common/README.md)，本地一键隔离预览见 [.dev-tools/dev-preview/README.md](../.dev-tools/dev-preview/README.md)，应用验证插件说明见 [.dev-tools/general-verification-tools/README.md](../.dev-tools/general-verification-tools/README.md)。

`verify-unit` 中四类测试运行器的分工范围是固定的：`.dev-tools/**/*.go` 由 `go -C .dev-tools test -count=1 ./...` 执行，`scripts/tests/**` 与 `.dev-tools/**/*.test.mjs` 由 `node --test` 执行，`src/**/*.test.{ts,tsx}` 由 Vitest 执行（配置见 `vitest.config.ts`），`src/**/*.property.test.ts` 由独立属性配置 `vitest.property.config.ts` 执行（`pnpm run test:property`，固定种子 `20261212`），互不误抓。

Rust 侧属性测试使用 `proptest`（仅 `[dev-dependencies]`）。所有 `proptest!` 显式关闭 `failure_persistence`，`atom-test-rust` 跑完即止，不会在源码树生成 `proptest-regressions/`。

静态密钥扫描的配置与白名单原则见 [.dev-tools/cmd/verify-secret-scan/README.md](../.dev-tools/cmd/verify-secret-scan/README.md)；静态文档体检与一跳直达硬门禁见 [.dev-tools/cmd/verify-doc-check/README.md](../.dev-tools/cmd/verify-doc-check/README.md)。

## 版本一致性

宿主版本以 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 与 `src-tauri/Cargo.lock` 四处声明为准。发布前用下面的命令确认一致并升版，提交合入 `main` 后再触发 `.github/workflows/release-host.yml`：

```bash
node scripts/bump-host-version.mjs --check
node scripts/bump-host-version.mjs --bump patch --dry-run
node scripts/bump-host-version.mjs --bump patch
```

## Windows 云端 CI 与分支协作流

仓库通过 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) 在 GitHub Actions `windows-latest` 上运行薄外壳云端验证（统一经 `go -C .dev-tools run ./cmd/run-actions --root ..` 调度）：

- **云端自动执行**：拆分为 4 条并行的 `windows-latest` 作业同时开跑——① 非 Rust 静态检查、单测与无头浏览器界面实测（`verify-static-nonrust` → `verify-unit-nonrust` → 并行 `verify-base-instances` + `verify-ui-fast`）；② Rust Clippy 与双 crate 单测（`--rust-only` + `--rust-test`）；③ 宿主真机实例验证（`verify-host-instances`，单次预构建 debug 二进制后有界并发运行 4 项实机验收）；④ 宿主 Windows MSI 安装包与 `fwin` CLI 发布态构建（上传 14 天构建产物 `fast-window-host-msi-windows`）。同时由独立轻量工作流 [`.github/workflows/doc-check.yml`](../.github/workflows/doc-check.yml) 调用 `eucli-doc-manager` 共享可复用工作流在十余秒内完成严格文档体检（纯 `**/*.md` 文档变更自动跳过重型 `ci.yml`）。
- **本地交互式调试**：需要人工目测或 AI 交互式控制多实例时，可直接传 `--instance` / `--data-dir` / `--dev-console-port` / `--cdp-port`（或同名 `FAST_WINDOW_*` 环境变量）就地拉起隔离实例，与云端验证共用同一套参数化自隔离机制。

推荐日常协作流程：

```powershell
# 1. 从最新 main 开独立开发分支（main 保持干净，不直接提交）
git switch main
git pull --ff-only
git switch -c feat/your-feature

# 2. 本地改完后推分支并发起 PR，自动触发云端 Windows CI 全检与宿主 MSI 构建
git push -u origin feat/your-feature
gh pr create --base main --head feat/your-feature
gh run watch --interval 30 --exit-status
```

<!-- edm-dep: package.json @ 6331e0866230 -->
<!-- edm-dep: eucli-run.json @ 2ce2adc49609 -->
