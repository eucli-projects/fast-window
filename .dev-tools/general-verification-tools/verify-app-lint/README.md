> 归属：[通用验证原子总览](../README.md)

# verify-app-lint：前端与双 Rust crate 静态检查插槽

串行执行 TypeScript、类型感知 ESLint 与双 Rust crate 的 Clippy 检查；任一失败立即以非零退出码停止（`.dev-tools` 纯 Go 代码静态门禁由 `.dev-tools/cmd/verify-static-lint` 承担）。

## 用法

```text
node .dev-tools/general-verification-tools/verify-app-lint/run.mjs
node .dev-tools/general-verification-tools/verify-app-lint/run.mjs --frontend-only
node .dev-tools/general-verification-tools/verify-app-lint/run.mjs --rust-only
node .dev-tools/general-verification-tools/verify-app-lint/run.mjs --rust-test
```

默认模式依次执行 4 项：

1. `pnpm exec tsc --noEmit`
2. `pnpm exec eslint .`
3. `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`
4. `cargo clippy --manifest-path fastwindow-cli/Cargo.toml --all-targets -- -D warnings`

可用互斥模式按栈拆分执行（便于云端 CI 并行分流）：

- `--frontend-only`：仅执行 `tsc --noEmit` 与 `eslint .`；
- `--rust-only`：仅执行双 Rust crate 的 `cargo clippy --all-targets -- -D warnings`；
- `--rust-test`：跳过静态检查，仅执行 `cargo test --manifest-path src-tauri/Cargo.toml` 与 `cargo test --manifest-path fastwindow-cli/Cargo.toml`。

## 零工作区污染保护

Rust 构建会读写前端产物目录与 Tauri 生成的 schema，本原子在运行前后做精确保护：

- 仅在 `dist/index.html` 缺失时创建本次运行的最小占位，结束后删除自建占位与空目录；
- 运行前快照 `src-tauri/gen/schemas/*.json` 的原始字节，结束后按字节恢复并删除本次新增的 schema 文件；
- 工作树路径过深时把 `CARGO_TARGET_DIR` 指向系统临时目录，规避 Windows `MAX_PATH` 限制；外部已显式设置时一律尊重。

## 退出码

- `0`：全部检查通过；
- `1`：某一项检查失败（输出 `FAIL | <阶段>` 与失败原因）；
- `2`：参数错误或环境不满足（缺少 `package.json`、双 crate 清单等）。

## 前置条件

- 已执行 `pnpm install`；
- Rust stable 工具链（`cargo`、`clippy` 组件）；
- 静态检查不读取任何网络凭据或本机绝对路径。
