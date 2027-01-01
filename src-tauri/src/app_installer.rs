use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use crate::app_lifecycle::ServiceDeclaration;
use crate::download_transfer::TaskCancelToken;
use crate::{
    app_apps_dir, ensure_writable_dir, is_https_url, open_dir_in_file_manager,
    parse_sha256_hex_32,
};

mod archive;
mod install;
mod legacy;

pub(crate) use archive::{download_app_package, extract_app_package};
pub(crate) use install::{install_extracted_app_package, resolve_installed_app_icon_data_url, same_path};
use archive::{
    safe_relative_path_no_curdir, validate_extracted_app, validate_package_manifest,
    APP_ICON_DATA_URL_MAX_LEN,
};
use install::{is_short_icon_text, resolve_app_commands, resolve_installed_app_icon};

const FW_APP_MANIFEST: &str = "fw-app.json";
const APP_MANIFEST_MAX_BYTES: u64 = 256 * 1024;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppPackageManifest {
    #[serde(rename = "type")]
    app_type: AppType,
    id: String,
    name: String,
    version: String,
    package: AppPackageSection,
    #[serde(default)]
    service: Option<ServiceDeclaration>,
    #[serde(default)]
    commands: Vec<AppPackageCommand>,
    #[serde(default)]
    reserved_name_exemptions: Vec<ReservedNameExemption>,
}

/// 清单保留目录名豁免条目：当某个应用引擎/运行时本身必须随包携带与宿主保留名同名的
/// 只读程序目录时，由应用清单自身显式声明豁免名与理由；宿主绝不硬编码任何具体框架或应用。
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReservedNameExemption {
    pub(crate) name: String,
    pub(crate) reason: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum AppType {
    DesktopApp,
    ServiceApp,
}

impl AppType {
    fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim() {
            "desktop-app" => Ok(Self::DesktopApp),
            "service-app" => Ok(Self::ServiceApp),
            _ => Err("fw-app.type 必须为 desktop-app 或 service-app".to_string()),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::DesktopApp => "desktop-app",
            Self::ServiceApp => "service-app",
        }
    }

    fn is_service(self) -> bool {
        matches!(self, Self::ServiceApp)
    }
}

impl<'de> Deserialize<'de> for AppType {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let raw = String::deserialize(deserializer)?;
        Self::parse(&raw).map_err(D::Error::custom)
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppPackageSection {
    windows_executable: String,
    #[serde(default)]
    icon: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppPackageCommand {
    id: String,
    title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hotkey: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppStoreInstallRequest {
    pub(crate) url: String,
    pub(crate) expected_sha256: String,
    pub(crate) expected_id: String,
    pub(crate) expected_version: String,
    pub(crate) install_dir: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppStoreUpdateRequest {
    pub(crate) url: String,
    pub(crate) expected_sha256: String,
    pub(crate) expected_id: String,
    pub(crate) expected_version: String,
}

/// 应用包传输观察器：把「进度上报」与「取消信号」作为同一传输过程的伴生事实，
/// 统一提供给下载与解压原语，避免各步骤各自定义回调与取消检查。
#[derive(Clone)]
pub(crate) struct PackageTaskObserver {
    cancel: TaskCancelToken,
    on_progress: Arc<dyn Fn(u64, Option<u64>) + Send + Sync>,
}

impl PackageTaskObserver {
    pub(crate) fn new(
        cancel: TaskCancelToken,
        on_progress: Arc<dyn Fn(u64, Option<u64>) + Send + Sync>,
    ) -> Self {
        Self { cancel, on_progress }
    }

    pub(crate) fn canceled(&self) -> bool {
        self.cancel.is_canceled()
    }

    pub(crate) fn cancel_token(&self) -> &TaskCancelToken {
        &self.cancel
    }

    pub(super) fn progress(&self, done: u64, total: Option<u64>) {
        (self.on_progress)(done, total);
    }
}

pub(crate) const TASK_CANCELED_MESSAGE: &str = "已取消";

/// 安装目标准备结果：请求已归一化，扁平安装目标目录已通过占用校验。
/// 若命中的是失效记录，`existing_record`/`registry_id` 携带该记录，安装成功后据此覆盖修复。
pub(crate) struct PreparedInstall {
    pub(crate) req: AppStoreInstallRequest,
    pub(crate) target_dir: PathBuf,
    pub(crate) existing_record: Option<Value>,
    pub(crate) registry_id: Option<String>,
}

/// 更新目标准备结果：来自已注册应用的登记事实；`target_dir` 为当前应用真实清单目录
/// （扁平应用就地扁平更新，尚未拍平的历史服务应用保持原位更新，不擅自挪动其内部数据）。
pub(crate) struct PreparedUpdate {
    pub(crate) install_req: AppStoreInstallRequest,
    pub(crate) target_dir: PathBuf,
    pub(crate) registry_id: String,
    pub(crate) existing_record: Value,
}

/// 一次性启动前桌面迁移的识别结果：仅由 `app_installer` 唯一清单权威源判定。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LegacyDesktopPackageLocation {
    pub(crate) container_dir: PathBuf,
    pub(crate) legacy_package_dir: PathBuf,
    pub(crate) executable_relative: PathBuf,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppStoreInstallResult {
    app_id: String,
    version: String,
    path: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InstalledAppInfo {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) version: String,
    pub(crate) path: String,
    pub(crate) icon: String,
    pub(crate) app_kind: String,
    pub(crate) commands: Vec<AppPackageCommand>,
}

pub(crate) struct ExtractedAppPackage {
    tmp_dir: PathBuf,
    manifest: AppPackageManifest,
}

/// 已安装清单的读取结果。旧形态来源走兼容校验（一次性迁移通道，见 legacy 模块）。
struct InstalledManifest {
    manifest: AppPackageManifest,
    legacy: bool,
}

struct ResolvedInstalledApp {
    app_container: PathBuf,
    manifest_dir: PathBuf,
    executable_relative: PathBuf,
    exe_path: PathBuf,
    pub(super) manifest: AppPackageManifest,
    /// 旧形态来源（一次性迁移通道）：校验与图标解析走兼容降级。
    legacy: bool,
}

struct RegisteredInstalledApp {
    registry_id: String,
    record: Value,
    installed: ResolvedInstalledApp,
}

/// 商店应用三态判定结论：全系统唯一的「商店应用状态」来源。
enum StoreAppState {
    /// 无对应注册记录。
    NotInstalled,
    /// 有注册记录，但记录指向的应用当前不可用（如可执行文件已丢失）。
    Broken(Value),
    /// 已注册且可用。用 Box 避免三态枚举被大结构体整体撑大（其余分支无需承担该体积）。
    Installed(Box<RegisteredInstalledApp>),
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum StoreAppStateKind {
    NotInstalled,
    Installed,
    Broken,
}

/// 判定结果的前端视图：只暴露三态结论与已安装版本。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoreAppStateView {
    id: String,
    state: StoreAppStateKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
}

pub(crate) struct InstalledServiceApp {
    pub(crate) manifest_dir: PathBuf,
    pub(crate) executable_relative: PathBuf,
    pub(crate) executable_path: PathBuf,
    pub(crate) declaration: ServiceDeclaration,
}

impl Drop for ExtractedAppPackage {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.tmp_dir);
    }
}

#[tauri::command]
pub(crate) fn get_apps_dir(app: AppHandle) -> Result<String, String> {
    let dir = app_apps_dir(&app);
    ensure_writable_dir(&dir)?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
pub(crate) fn open_apps_dir(app: AppHandle) -> Result<(), String> {
    let dir = app_apps_dir(&app);
    ensure_writable_dir(&dir)?;
    open_dir_in_file_manager(&dir)
}

#[tauri::command]
pub(crate) fn pick_app_install_dir(app: AppHandle) -> Result<Option<String>, String> {
    let default_dir = app_apps_dir(&app);
    ensure_writable_dir(&default_dir)?;
    let Some(dir) =
        crate::host_dialog::pick_folder_with_default(&app, "选择 v5 应用安装目录", &default_dir)
    else {
        return Ok(None);
    };
    ensure_writable_dir(&dir)?;
    Ok(Some(dir.to_string_lossy().to_string()))
}

#[tauri::command]
pub(crate) fn inspect_installed_app(exe_path: String) -> Result<InstalledAppInfo, String> {
    let exe_path = PathBuf::from(exe_path.trim());
    resolve_installed_app_info(&exe_path)?
        .ok_or_else(|| "无法定位已安装应用的 fw-app.json，拒绝注册".to_string())
}

/// 按可执行文件定位已安装应用的 fw-app.json，返回清单视图。
/// 应用不在磁盘或清单不可用时返回 None。
pub(crate) fn resolve_installed_app_info(
    exe_path: &Path,
) -> Result<Option<InstalledAppInfo>, String> {
    let Some(installed) = resolve_installed_app_from_exe(exe_path)? else {
        return Ok(None);
    };
    installed_app_info(&installed).map(Some)
}

/// 商店应用状态判定入口：对给定商店条目 id 逐一给出三态结论。
#[tauri::command]
pub(crate) fn inspect_store_app_states(
    app: AppHandle,
    store_ids: Vec<String>,
) -> Result<Vec<StoreAppStateView>, String> {
    let records = crate::app_registry::load_registered_app_records(&app)?;
    store_ids
        .iter()
        .map(|raw_id| {
            let id = raw_id.trim();
            let view = match classify_store_app_state(&records, id)? {
                StoreAppState::Installed(installed) => {
                    let (_, version) = manifest_identity(&installed.installed.manifest)?;
                    StoreAppStateView {
                        id: id.to_string(),
                        state: StoreAppStateKind::Installed,
                        version: Some(version),
                    }
                }
                StoreAppState::Broken(_) => StoreAppStateView {
                    id: id.to_string(),
                    state: StoreAppStateKind::Broken,
                    version: None,
                },
                StoreAppState::NotInstalled => StoreAppStateView {
                    id: id.to_string(),
                    state: StoreAppStateKind::NotInstalled,
                    version: None,
                },
            };
            Ok(view)
        })
        .collect()
}

/// 安装前置准备：归一化请求、确认安装容器可用。
/// 已注册且可用时要求改用更新；失效记录按未安装放行，并携带该记录用于安装后覆盖修复。
pub(crate) fn prepare_install_target(
    app: &AppHandle,
    req: AppStoreInstallRequest,
) -> Result<PreparedInstall, String> {
    let req = normalize_install_request(req)?;
    let (existing_record, registry_id) = match resolve_store_app_state(app, &req.expected_id)? {
        StoreAppState::Installed(_) => {
            return Err("应用已注册，请使用更新操作".to_string());
        }
        StoreAppState::NotInstalled => (None, None),
        StoreAppState::Broken(record) => {
            let registry_id = registered_app_id(&record)?;
            (Some(record), Some(registry_id))
        }
    };

    let install_root = PathBuf::from(req.install_dir.trim());
    ensure_writable_dir(&install_root)?;

    let target_dir = crate::app_layout::app_install_dir(&install_root, &req.expected_id);
    // 失效记录的残留目录允许被本次安装覆盖，形成自愈。
    let replaceable = existing_record.as_ref().and_then(record_container_dir);
    validate_install_target_available(&target_dir, replaceable.as_deref())?;

    Ok(PreparedInstall {
        req,
        target_dir,
        existing_record,
        registry_id,
    })
}

/// 更新前置准备：归一化请求、定位已注册应用的实际清单目录与登记记录。
pub(crate) fn prepare_update_target(
    app: &AppHandle,
    req: AppStoreUpdateRequest,
) -> Result<PreparedUpdate, String> {
    let req = normalize_update_request(req)?;
    let existing = match resolve_store_app_state(app, &req.expected_id)? {
        StoreAppState::Installed(existing) => *existing,
        StoreAppState::NotInstalled => {
            return Err(format!("注册应用不存在: {}", req.expected_id));
        }
        StoreAppState::Broken(_) => {
            return Err(format!("已注册应用不可用，无法更新: {}", req.expected_id));
        }
    };
    let target_dir = existing.installed.manifest_dir.clone();
    if !target_dir.is_dir() {
        return Err("已注册应用安装目录不存在，拒绝更新".to_string());
    }

    let install_req = AppStoreInstallRequest {
        url: req.url,
        expected_sha256: req.expected_sha256,
        expected_id: req.expected_id,
        expected_version: req.expected_version,
        install_dir: target_dir
            .parent()
            .ok_or_else(|| "已注册应用安装目录没有父目录".to_string())?
            .to_string_lossy()
            .to_string(),
    };
    Ok(PreparedUpdate {
        install_req,
        target_dir,
        registry_id: existing.registry_id,
        existing_record: existing.record,
    })
}

fn normalize_install_request(
    req: AppStoreInstallRequest,
) -> Result<AppStoreInstallRequest, String> {
    let url = normalize_https_url(&req.url)?;
    let expected_sha256 = req.expected_sha256.trim().to_string();
    let _ = parse_sha256_hex_32(&expected_sha256)?;
    let expected_id = normalize_app_id(&req.expected_id, "expectedId")?;
    let expected_version = normalize_version(&req.expected_version, "expectedVersion")?;
    let install_dir = req.install_dir.trim().to_string();
    if install_dir.is_empty() {
        return Err("installDir 不能为空".to_string());
    }
    Ok(AppStoreInstallRequest {
        url,
        expected_sha256,
        expected_id,
        expected_version,
        install_dir,
    })
}

fn normalize_update_request(req: AppStoreUpdateRequest) -> Result<AppStoreUpdateRequest, String> {
    let url = normalize_https_url(&req.url)?;
    let expected_sha256 = req.expected_sha256.trim().to_string();
    let _ = parse_sha256_hex_32(&expected_sha256)?;
    let expected_id = normalize_app_id(&req.expected_id, "expectedId")?;
    let expected_version = normalize_version(&req.expected_version, "expectedVersion")?;
    Ok(AppStoreUpdateRequest {
        url,
        expected_sha256,
        expected_id,
        expected_version,
    })
}

fn normalize_https_url(raw: &str) -> Result<String, String> {
    let url = raw.trim().to_string();
    if url.is_empty() {
        return Err("url 不能为空".to_string());
    }
    if !is_https_url(&url) {
        return Err("url 必须以 https:// 开头".to_string());
    }
    Ok(url)
}

pub(super) fn normalize_app_id(raw: &str, field: &str) -> Result<String, String> {
    let id = raw.trim().to_string();
    if !crate::is_safe_id(&id) {
        return Err(format!("{field} 不合法（仅允许字母/数字/_/-）"));
    }
    Ok(id)
}

pub(super) fn normalize_version(raw: &str, field: &str) -> Result<String, String> {
    let version = raw.trim().to_string();
    if !is_strict_semver(&version) {
        return Err(format!("{field} 必须是 x.y.z 格式"));
    }
    Ok(version)
}

fn is_strict_semver(version: &str) -> bool {
    let mut parts = version.split('.');
    let Some(major) = parts.next() else {
        return false;
    };
    let Some(minor) = parts.next() else {
        return false;
    };
    let Some(patch) = parts.next() else {
        return false;
    };
    if parts.next().is_some() {
        return false;
    }
    [major, minor, patch]
        .iter()
        .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()))
}

/// 安装容器占用校验。`replaceable_dir` 是失效记录的残留目录：
/// 目标恰为该目录时允许覆盖，避免残留文件阻断自愈安装。
fn validate_install_target_available(
    dst_dir: &Path,
    replaceable_dir: Option<&Path>,
) -> Result<(), String> {
    if !dst_dir.exists() {
        return Ok(());
    }
    if !dst_dir.is_dir() {
        return Err("目标应用路径已存在但不是目录，拒绝覆盖".to_string());
    }
    if replaceable_dir.is_some_and(|dir| same_path(dir, dst_dir)) {
        return Ok(());
    }
    if dst_dir.join(FW_APP_MANIFEST).is_file()
        || crate::app_layout::legacy_app_package_dir(dst_dir)
            .join(FW_APP_MANIFEST)
            .is_file()
    {
        return Err("目标应用已存在，请使用更新操作".to_string());
    }
    Err("目标应用目录已存在但不是 Fast Window v5 应用，拒绝覆盖".to_string())
}

/// 从注册记录的可执行文件路径推导应用容器目录（用于识别失效记录的残留目录）。
fn record_container_dir(record: &Value) -> Option<PathBuf> {
    let path = record
        .get("path")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|path| !path.is_empty())?;
    let parent = Path::new(path).parent()?;
    if crate::app_layout::is_legacy_package_dir(parent) {
        parent.parent().map(Path::to_path_buf)
    } else {
        Some(parent.to_path_buf())
    }
}

fn registered_app_path(value: &Value) -> Result<PathBuf, String> {
    let path = value
        .get("path")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .ok_or_else(|| "已注册应用缺少 path".to_string())?;
    let p = PathBuf::from(path);
    if !p.is_file() {
        return Err("已注册应用可执行文件不存在，拒绝更新".to_string());
    }
    Ok(p)
}

pub(super) fn registered_app_id(value: &Value) -> Result<String, String> {
    let id = value
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| "已注册应用缺少 id".to_string())?;
    normalize_app_id(id, "appId")
}

fn manifest_identity(manifest: &AppPackageManifest) -> Result<(String, String), String> {
    let id = normalize_app_id(&manifest.id, "fw-app.id")?;
    let version = normalize_version(&manifest.version, "fw-app.version")?;
    Ok((id, version))
}

fn validate_manifest_against_self(
    manifest: &AppPackageManifest,
) -> Result<(String, String), String> {
    let (id, version) = manifest_identity(manifest)?;
    validate_package_manifest(manifest, &id, &version)?;
    Ok((id, version))
}

/// 已安装清单身份校验：当前形态走严格全量校验；旧形态只要求基础身份成立
/// （一次性迁移通道，见 legacy 模块）。
fn validate_installed_manifest_identity(
    manifest: &AppPackageManifest,
    legacy: bool,
) -> Result<(String, String), String> {
    if legacy {
        legacy::validate_legacy_manifest_identity(manifest)
    } else {
        validate_manifest_against_self(manifest)
    }
}

fn resolve_installed_app_from_exe(exe_path: &Path) -> Result<Option<ResolvedInstalledApp>, String> {
    if !exe_path.is_file() {
        return Err(format!("应用文件不存在: {}", exe_path.display()));
    }

    let mut dir = exe_path
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| "应用路径没有父目录".to_string())?;

    loop {
        let manifest_path = dir.join(FW_APP_MANIFEST);
        if manifest_path.is_file() {
            let InstalledManifest { manifest, legacy } =
                read_installed_manifest(&manifest_path)?;
            validate_installed_manifest_identity(&manifest, legacy)?;
            if legacy {
                legacy::validate_legacy_entry_file(&dir, &manifest)?;
            } else {
                validate_extracted_app(&dir, &manifest)?;
            }
            let executable_relative =
                safe_relative_path_no_curdir(&manifest.package.windows_executable)?;
            let declared_exe = dir.join(&executable_relative);
            if !same_path(&declared_exe, exe_path) {
                return Err(
                    "所选应用文件不是 fw-app.json 声明的 windowsExecutable，拒绝注册".to_string(),
                );
            }
            let app_container = crate::app_layout::app_container_dir_from_manifest_dir(&dir)?;
            return Ok(Some(ResolvedInstalledApp {
                app_container,
                manifest_dir: dir,
                executable_relative,
                exe_path: declared_exe,
                manifest,
                legacy,
            }));
        }
        if !dir.pop() {
            return Ok(None);
        }
    }
}

/// 判断一个已注册可执行文件是否属于「仍处于历史 `package/` 子目录中的桌面应用」。
///
/// 仅用于启动前一次性桌面应用拍平迁移：
/// - 服务应用（`service-app`）明确返回 `Ok(None)`，保持原位不搬动；
/// - 已经扁平的应用、或外层容器已存在 `fw-app.json` 的应用返回 `Ok(None)`；
/// - 仅命中真实 `desktop-app` 且清单位于 `package/` 子目录时返回待拍平坐标。
pub(crate) fn inspect_registered_desktop_app_for_flatten(
    exe_path: &Path,
) -> Result<Option<LegacyDesktopPackageLocation>, String> {
    if !exe_path.is_file() {
        return Ok(None);
    }
    let Some(installed) = resolve_installed_app_from_exe(exe_path)? else {
        return Ok(None);
    };
    if installed.manifest.app_type.is_service() {
        return Ok(None);
    }
    if !crate::app_layout::is_legacy_package_dir(&installed.manifest_dir) {
        return Ok(None);
    }
    if installed.app_container.join(FW_APP_MANIFEST).exists() {
        return Ok(None);
    }
    Ok(Some(LegacyDesktopPackageLocation {
        container_dir: installed.app_container,
        legacy_package_dir: installed.manifest_dir,
        executable_relative: installed.executable_relative,
    }))
}

/// 从已安装应用的可执行文件向上定位包清单，并取出包内内联的服务声明。
/// 桌面类应用（type=desktop-app）返回 None。
pub(crate) fn resolve_installed_service_app(
    exe_path: &Path,
) -> Result<Option<InstalledServiceApp>, String> {
    let Some(installed) = resolve_installed_app_from_exe(exe_path)? else {
        return Ok(None);
    };
    let Some(declaration) = installed.manifest.service.clone() else {
        return Ok(None);
    };
    Ok(Some(InstalledServiceApp {
        manifest_dir: installed.manifest_dir,
        executable_relative: installed.executable_relative,
        executable_path: installed.exe_path,
        declaration,
    }))
}

fn installed_app_info(installed: &ResolvedInstalledApp) -> Result<InstalledAppInfo, String> {
    let (id, version) =
        validate_installed_manifest_identity(&installed.manifest, installed.legacy)?;
    Ok(InstalledAppInfo {
        id,
        name: installed.manifest.name.trim().to_string(),
        version,
        path: installed.exe_path.to_string_lossy().to_string(),
        icon: resolve_installed_app_icon(installed)?,
        app_kind: installed.manifest.app_type.as_str().to_string(),
        commands: resolve_app_commands(&installed.manifest, &installed.manifest_dir)?,
    })
}

/// 注册记录与它对应的清单事实。
///
/// 记录本身是要落盘的注册内容；其余字段是调用方回传结果时要用的事实，
/// 直接给出比让调用方再从 JSON 里挖一遍更可靠。
pub(crate) struct AppRegistrationRecord {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) version: String,
    pub(crate) app_kind: String,
    pub(crate) record: Value,
}

/// 从一份已安装应用的可执行文件构建注册记录。
///
/// 这里刻意只吐出一份待落盘的记录，不直接写注册表：
/// 写盘仍由 `app_registry` 的 upsert 负责，注册表纪律只有一个出口。
/// 记录字段与前端注册面板一致——名称与图标取清单默认值，宿主快捷命令默认置空，
/// 宿主配置留空由注册表补齐。
pub(crate) fn build_registration_record_from_exe(
    exe_path: &Path,
) -> Result<AppRegistrationRecord, String> {
    let installed = resolve_installed_app_from_exe(exe_path)?
        .ok_or_else(|| "无法定位该应用的 fw-app.json，拒绝注册".to_string())?;
    let info = installed_app_info(&installed)?;

    let mut record = serde_json::Map::new();
    record.insert("id".to_string(), Value::String(info.id.clone()));
    record.insert("name".to_string(), Value::String(info.name.clone()));
    record.insert("icon".to_string(), Value::String(info.icon));
    record.insert("path".to_string(), Value::String(info.path.clone()));
    record.insert("commands".to_string(), Value::Array(Vec::new()));
    record.insert(
        "displayMode".to_string(),
        Value::String("default".to_string()),
    );
    record.insert("autoStart".to_string(), Value::Bool(false));

    Ok(AppRegistrationRecord {
        id: info.id,
        name: info.name,
        path: info.path,
        version: info.version,
        app_kind: info.app_kind,
        record: Value::Object(record),
    })
}

fn registered_record_as_installed_app(value: &Value) -> Result<RegisteredInstalledApp, String> {
    let registry_id = registered_app_id(value)?;
    let exe_path = registered_app_path(value)?;
    let installed = resolve_installed_app_from_exe(&exe_path)?
        .ok_or_else(|| "无法定位已安装应用的 fw-app.json，拒绝商店更新".to_string())?;
    Ok(RegisteredInstalledApp {
        registry_id,
        record: value.clone(),
        installed,
    })
}

/// 商店应用三态判定：全系统唯一的判定源。
/// 结论只取决于注册记录本身，以及记录指向的应用当前是否可用。
/// 记录 id 命中但记录不可解析、或记录 id 与清单 id 不一致时，结论均为「失效」。
fn classify_store_app_state(
    records: &[Value],
    expected_id: &str,
) -> Result<StoreAppState, String> {
    let mut matches = Vec::new();
    let mut broken_record: Option<Value> = None;
    for record in records {
        let registry_id = registered_app_id(record)?;
        let exact_registry_id = registry_id == expected_id;
        let installed = match registered_record_as_installed_app(record) {
            Ok(installed) => installed,
            Err(_) => {
                if exact_registry_id && broken_record.is_none() {
                    broken_record = Some(record.clone());
                }
                continue;
            }
        };

        let (app_id, _) = manifest_identity(&installed.installed.manifest)?;
        if app_id == expected_id {
            matches.push(installed);
        } else if exact_registry_id && broken_record.is_none() {
            broken_record = Some(record.clone());
        }
    }

    if matches.len() > 1 {
        return Err(format!("多个注册应用指向同一个商店应用: {expected_id}"));
    }
    if let Some(installed) = matches.pop() {
        return Ok(StoreAppState::Installed(Box::new(installed)));
    }
    Ok(match broken_record {
        Some(record) => StoreAppState::Broken(record),
        None => StoreAppState::NotInstalled,
    })
}

fn resolve_store_app_state(
    app: &AppHandle,
    expected_id: &str,
) -> Result<StoreAppState, String> {
    let records = crate::app_registry::load_registered_app_records(app)?;
    classify_store_app_state(&records, expected_id)
}

/// 读取已安装清单：先按当前形态解析，失败时经旧形态兼容归一化
/// （一次性迁移通道，见 legacy 模块）。
fn read_installed_manifest(path: &Path) -> Result<InstalledManifest, String> {
    let metadata =
        std::fs::metadata(path).map_err(|e| format!("读取已安装 fw-app.json 失败: {e}"))?;
    if metadata.len() > APP_MANIFEST_MAX_BYTES {
        return Err("已安装 fw-app.json 过大".to_string());
    }
    let text =
        std::fs::read_to_string(path).map_err(|e| format!("读取已安装 fw-app.json 失败: {e}"))?;
    match serde_json::from_str::<AppPackageManifest>(&text) {
        Ok(manifest) => Ok(InstalledManifest {
            manifest,
            legacy: false,
        }),
        Err(current_error) => {
            let manifest_dir = path
                .parent()
                .ok_or_else(|| "已安装 fw-app.json 没有父目录".to_string())?;
            match legacy::parse_legacy_installed_manifest(&text, manifest_dir) {
                legacy::LegacyParseOutcome::Manifest(manifest) => Ok(InstalledManifest {
                    manifest: *manifest,
                    legacy: true,
                }),
                legacy::LegacyParseOutcome::Broken(error) => {
                    Err(format!("已安装 fw-app.json 解析失败（旧形态）: {error}"))
                }
                legacy::LegacyParseOutcome::NotLegacy => {
                    Err(format!("已安装 fw-app.json 解析失败: {current_error}"))
                }
            }
        }
    }
}


#[cfg(test)]
mod cancel_tests;
#[cfg(test)]
mod flat_layout_tests;
#[cfg(test)]
mod tests_unit;
#[cfg(test)]
mod tests_property;
