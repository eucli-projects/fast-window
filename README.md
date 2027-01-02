# Fast Window

一个基于 **Tauri v2 + React + Vite** 的桌面宿主平台：管理并联动多个 v5 应用（桌面类 / 服务类）；开发治理与自动化测试底座对齐 `eucli-repo-base` 与 `eucli-test-base`（模板版本印记以仓根 `eucli-templates.json` 为准）。

面向使用者安装：请直接从 [Releases](https://github.com/eucli-projects/fast-window/releases) 下载并运行安装包/可执行文件。

## 场景速查（先用现成工具，不另起炉灶）

- **本地看宿主效果 / 联调**：用 [dev-preview](.dev-tools/dev-preview/README.md) 一键拉起隔离桌面宿主实例（自动灌数、分配 CDP 与控制端口、支持静默模式），不散装起进程。
- **造宿主测试数据**：优先用 [宿主测试数据生成器 (`eucli-testdata`)](.dev-tools/eucli-testdata/README.md) 生成最小基底、展示集、压力集或故障样本，缺场景往生成器里补，不手拼假配置。
- **命令行控制宿主与应用**：用独立 Rust CLI [FastWindow CLI (`fwin`)](fastwindow-cli/README.md) 管理已注册应用、快捷命令、商店与宿主设置。
- **改动验收**：统一经 [run-actions](.dev-tools/cmd/run-actions/README.md) 驱动 `eucli-run.json` 动作（轻检跑本机 `verify-static` / `verify-unit` / `verify-fast`，重型真机 `verify-instances` / `verify-all` 默认经 [ci-route](.dev-tools/cmd/ci-route/README.md) 走云端 CI 并在结束后自动归档运行日志；按需执行 `ci-logs-sync` 经 [ci-logs](.dev-tools/cmd/ci-logs/README.md) 增量补拉最近 100 次云端测试与发版日志）。

## 完整总目录

### 一、平台架构、开发、配置与 CLI（[架构与专题文档](docs/README.md)）

| 章节 | 干嘛的 | 什么时候翻阅 |
| --- | --- | --- |
| [开发、构建与自动化验证](docs/development.md) | 环境要求、本地启动、MSI 构建、静态门禁、全量验证矩阵与云端 CI 协作流 | 初次接手、本地开发、跑验证或提 PR 时 |
| [平台架构与运行语义](docs/platform-architecture.md) | v5 三层侧车架构、双模式运行、窗口快捷键「先找回再收起」与升级约定 | 开发或接入 v5 App、修改宿主窗口/进程控制时 |
| [应用服务发现与直连接入](docs/service-discovery.md) | `fw-capabilities.json` 静态声明、`FW_HOST_SERVICE_*` 注入、发现/连接接口与错误码 | 接入服务提供方/消费方或修改平台发现协议时 |
| [FastWindow CLI (`fwin`)](fastwindow-cli/README.md) | 官方独立 Rust 命令行控制客户端的五大控制域、退出码、便携配置与构建 | 通过命令行或 AI 代理管理宿主与应用时 |
| [启动配置 (`launch/`)](launch/README.md) | 同机多实例隔离标识、数据目录、控制端口与 CF 分支启动配置 | 本机多开宿主、配置端口或隔离数据目录时 |

### 二、纯 Go 治理底座、本地预览与宿主造数工具（[开发工具区](.dev-tools/README.md)）

| 工具 | 干嘛的 | 什么时候翻阅 |
| --- | --- | --- |
| [共享支撑底座 (`common/`)](.dev-tools/common/README.md) | 纯标准库 Go 公共底座（`toolutil`/`localinst`/`testdatagen`/`ciroute`/`cilogs`/`actionrunner`/`preview`）与原生 CDP / 宿主驱动支撑（`node-cdp/`、`host-harness/`） | 维护或新增隔离验证与界面自动化原子时 |
| [跨平台动作执行器 (`run-actions`)](.dev-tools/cmd/run-actions/README.md) | 读取 `eucli-run.json` 顺序或有界并行编排薄封装动作，防循环调用并透传退出码 | 本地或云端 CI 触发组合验证动作时 |
| [云端 CI 路由器 (`ci-route`)](.dev-tools/cmd/ci-route/README.md) | 重型验证默认云端 CI 路由器（自动接管/触发云端并在结束后自动归档日志，保留 `*-local` 本机兜底） | 理解或排查 `verify-all` / `verify-instances` 路由行为时 |
| [云端日志滚动档案 (`ci-logs`)](.dev-tools/cmd/ci-logs/README.md) | 增量拉取最近 100 次云端测试与发版完整日志、作业耗时与汇总索引，自适应单仓/多分支空间落点并自带局部忽略 | 定期复盘云端耗时瓶颈、偶发抖动与历史失败根因时 |
| [底座造数生成器 (`cmd/eucli-testdata`)](.dev-tools/cmd/eucli-testdata/README.md) | **推荐日常开发与排障使用**：纯标准库 Go 确定性造数引擎命令行入口 | 核验底座造数契约或扩展纯 Go 造数主题时 |
| [宿主造数生成器 (`eucli-testdata`)](.dev-tools/eucli-testdata/README.md) | 零依赖宿主测试数据生成器：最小基底、应用与偏好展示集、批量压力集与故障样本 | 需要铺设可复现宿主配置与注册样本时 |
| [本地隔离预览启动器 (`dev-preview`)](.dev-tools/dev-preview/README.md) | 本地隔离宿主预览启动器：自动灌数、分配 CDP 与控制端口、支持静默启动与退出回收 | 一键拉起本地隔离宿主预览或联调时 |

### 三、基础底座验证原子（`eucli-test-base` 纯标准库 Go，版本见 `eucli-templates.json`）

| 验证原子 | 干嘛的 | 覆盖边界 |
| --- | --- | --- |
| [verify-static-lint](.dev-tools/cmd/verify-static-lint/README.md) | Go 静态门禁原子 | `.dev-tools` Go 模块的 `gofmt`、`go build`、`go vet`、`golangci-lint`（14 项 v2 基线 + `depguard` + `forbidigo`） |
| [verify-secret-scan](.dev-tools/cmd/verify-secret-scan/README.md) | 静态密钥扫描原子 | 工作区、暂存区与全量历史 `gitleaks` 脱敏扫描及运行时陷阱负向反证 |
| [verify-doc-check](.dev-tools/cmd/verify-doc-check/README.md) | 静态文档体检原子 | `edm` 严格模式死链、野文档、根 `README.md` 一跳硬门禁与双项负向反证 |
| [verify-ssot](.dev-tools/cmd/verify-ssot/README.md) | 单一事实源通用基线与定制引导原子 | 自动校验根清单版本一致性并输出单一事实源按仓核查方向 |
| [verify-lint-baseline](.dev-tools/cmd/verify-lint-baseline/README.md) | 多栈严格 Lint 配置基线与定制引导原子 | 递归校验全仓 Rust（`src-tauri`/`fastwindow-cli`）、TypeScript（`tsconfig.json`/`eslint.config.mjs`）严格 Lint 基线（`LINT-09/10`） |
| [verify-timeout-baseline](.dev-tools/cmd/verify-timeout-baseline/README.md) | 防硬编码超时反模式基线与定制引导原子 | 全仓扫描非测试 Go 与 JS/TS 裸写硬编码超时字面量（`AP-01`） |
| [verify-test-system](.dev-tools/cmd/verify-test-system/README.md) | 测试体系合规元自检原子 | 技术栈无关硬规范（`SIZE-01`、`ISO-01/02/03`、`TPL-01`、`CI-01/02`、`DOC-*`、`SEC-*`、`GIT-*`、`ACT-01`） |
| [verify-isolation](.dev-tools/cmd/verify-isolation/README.md) | 底座自隔离与进程树自检原子 | 并发隔离、目录锁与端口冲突拒绝、参数优先级、孙进程树清零与工作区零污染 |
| [verify-testdata](.dev-tools/cmd/verify-testdata/README.md) | 底座造数基线与端到端验收原子 | 通用基线 + 模板提示：`--static` 目录核验接入 `verify-static-readonly`，全套确定性字节指纹、`--append` 防重保旧、受保护路径守卫与 `clean` 安全回收接入 `verify-instances-local` |
| [verify-repro-build](.dev-tools/cmd/verify-repro-build/README.md) | 可复现构建验收原子 | 双独立缓存 SHA-256 逐字节一致核验，支持 `--build-cmd` 通用归档逐项差异定位 |
| [verify-benchmark](.dev-tools/cmd/verify-benchmark/README.md) | 性能基准与基线回归原子 | 预热 + 多轮采样中位数/P95 绝对耗时阈值与基线 JSON 回归退化双重门禁 |

### 四、按仓定制可运行占位入口（`verify-placeholders`）

下列入口由 `eucli-test-base` 承接并接入 `verify-instances-local`，默认运行打印适用条件与补全/删除指引（前端与客户端治理及状态刷新已由 `eslint.config.mjs`、`src/contracts/governanceRatchet.contract.test.ts`、`verify-ui-light` 与 `verify-ui-property` 实装覆盖，故不设重复占位）：

| 占位入口 | 对应主题 | 什么时候翻阅 |
| --- | --- | --- |
| [verify-functional](.dev-tools/cmd/verify-functional/README.md) | 功能正确性验证 | 补全宿主跨模块核心契约与回归门禁时 |
| [verify-service-auth](.dev-tools/cmd/verify-service-auth/README.md) | 服务启动与鉴权访问隔离 | 扩展本地控制面与平台服务鉴权隔离验收时 |
| [verify-data-migration](.dev-tools/cmd/verify-data-migration/README.md) | 数据迁移与故障恢复安全 | 落地多步跨版本存储演进与备份回滚验收时 |
| [verify-extension-install](.dev-tools/cmd/verify-extension-install/README.md) | 扩展安装、更新与破包拦截 | 补齐本地模拟源安装升级与破包拒装专项验收时 |
| [verify-subprocess-safety](.dev-tools/cmd/verify-subprocess-safety/README.md) | 子进程限流与进程树安全终止 | 补齐受管子应用输出限流防洪与进程树清扫压测时 |
| [verify-security-policy](.dev-tools/cmd/verify-security-policy/README.md) | 安全策略判定验证 | 补齐路径守卫与安装边界绕过/误杀测试时 |
| [verify-build-cache](.dev-tools/cmd/verify-build-cache/README.md) | 云端构建缓存配置与同仓互通 | 固化日常 CI 与发版流跨工作流缓存一致性门禁时 |
| [verify-path-centralization](.dev-tools/cmd/verify-path-centralization/README.md) | 路径与文件名函数化归口（去硬拼接） | 统一收敛宿主配置/数据/缓存路径构造并加门禁时 |
| [verify-visual-tokens](.dev-tools/cmd/verify-visual-tokens/README.md) | 视觉色号与间距设计令牌化（去硬编码） | 补齐前端色号与间距设计令牌化静态门禁时 |

### 五、宿主应用栈与原生 CDP 实机验证插件（[应用验证插件](.dev-tools/general-verification-tools/README.md)）

| 验证原子 | 干嘛的 | 覆盖边界 |
| --- | --- | --- |
| [verify-app-lint](.dev-tools/general-verification-tools/verify-app-lint/README.md) | 前端与双 Rust crate 静态检查插槽 | `tsc`、类型感知 ESLint、`src-tauri` 与 `fastwindow-cli` 双 crate `clippy` 与 `--rust-test` |
| [verify-host-isolation](.dev-tools/general-verification-tools/verify-host-isolation/README.md) | 宿主完整自隔离自检器（真机） | 双宿主并发隔离、目录锁、控制端口冲突、参数优先级与停机清零 |
| [verify-host-testdata](.dev-tools/general-verification-tools/verify-host-testdata/README.md) | 宿主造数器真机端到端验收（真机） | 生成器契约自检、真实宿主装载展示与故障样本负向拒收 |
| [verify-ui-light](.dev-tools/general-verification-tools/verify-ui-light/README.md) | 轻量界面直连档（真机） | 隔离 Vite + 无头浏览器原生 CDP 验证主页搜索、设置、商店与注册视图 |
| [verify-ui-property](.dev-tools/general-verification-tools/verify-ui-property/README.md) | 固定种子 UI 状态机探索（真机） | 固定种子随机界面切换探索、根容器非空与零控制台/页面报错核验 |
| [verify-host-silent](.dev-tools/general-verification-tools/verify-host-silent/README.md) | 真实静默桌面宿主实机档（真机） | 真实 `fast-window.exe` 零可见窗口、WebView2 CDP 与 `fwin` 注册闭环 |
| [verify-service-discovery](.dev-tools/general-verification-tools/verify-service-discovery/README.md) | 服务发现与直连端到端验收（真机） | 真实宿主 + 模拟提供方/消费方覆盖发现、隔离、精确连接、3 秒超时与快捷命令 |

## 发布（Release）

- **桌面宿主 MSI（默认云端发布）**：发布前先执行 `node scripts/bump-host-version.mjs --bump patch`（或 `--bump minor` / `--bump major` / `--version <x.y.z>`）升版并提交合入 `main`，再手动触发 [`.github/workflows/release-host.yml`](.github/workflows/release-host.yml)（底层调用 `eucli-projects/fast-window-release-workflows/.github/workflows/release-fw-host.yml@main`），自动构建校验 MSI、发布至本仓 GitHub Releases 并更新 `eucli-projects/fast-window-plugins-download` 的 `catalog.json`：

  ```bash
  gh workflow run release-host.yml -f dry_run=true   # 预演构建、校验与模拟发布（不上传、不改索引）
  gh workflow run release-host.yml                   # 正式发布
  ```

  可选本地发布：先用 `pnpm run host:build:msi -- --keep-version` 构建 MSI，再执行：

  ```bash
  node <fast-window-release-workflows>/bin/fw-release.mjs host --core <release-workflows> --repo . --msi .tmp/dist-host/fast-window-<ver>-windows-x64.msi --dry-run
  ```

  正式本地发布去掉 `--dry-run`，需同时配置 `GITHUB_TOKEN`（写入本仓 Release 与 MSI 资产）和 `INDEX_REPO_TOKEN`（更新索引仓 `eucli-projects/fast-window-plugins-download` 的 `catalog.json`）。

- **`fwin` CLI（默认云端发布）**：按 `fastwindow-cli/Cargo.toml` 版本独立发布，手动触发 [`.github/workflows/release-cli.yml`](.github/workflows/release-cli.yml)（底层调用 `eucli-projects/eucli-cli-release-workflows/.github/workflows/release-cli.yml@main`），成品发布至本仓 GitHub Releases 并自动更新 `eucli-projects/eucli-cli-release` 的 `catalog.json`：

  ```bash
  gh workflow run release-cli.yml -f dry_run=true   # 预演构建、打包与离线校验（不上传、不改索引）
  gh workflow run release-cli.yml                   # 正式发布
  ```

  可选本地发布：先用 `cargo build --release --manifest-path fastwindow-cli/Cargo.toml` 编译二进制，再执行：

  ```bash
  node <eucli-cli-release-workflows>/bin/cli-release.mjs --core <release-workflows> --repo . --platform windows-x86_64=fastwindow-cli/target/release/fwin.exe --dry-run
  ```

  正式本地发布去掉 `--dry-run`，需同时配置 `GITHUB_TOKEN`（写入本仓 Release 与资产）和 `INDEX_REPO_TOKEN`（更新索引仓 `eucli-projects/eucli-cli-release` 的 `catalog.json`）。

- **商店应用**：各独立应用仓通过各自 `.github/workflows/release*.yml`（调用 `eucli-projects/fast-window-release-workflows`）完成商店化封装、离线校验与发布。

<!-- edm-dep: package.json @ 6331e0866230 -->
<!-- edm-dep: src-tauri/Cargo.toml @ 6331e0866230 -->
<!-- edm-dep: eucli-run.json @ 2ce2adc49609 -->
