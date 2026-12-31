use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, EventTarget};
use tokio::sync::watch;

pub(crate) const HOST_UPDATE_CHECK_TICK_EVENT: &str = "fast-window:host-update-check-tick";
pub(crate) const HOST_AUTO_UPDATE_CHECK_ENABLED_KEY: &str = "hostAutoUpdateCheckEnabled";
pub(crate) const HOST_AUTO_UPDATE_CHECK_INTERVAL_MINUTES_KEY: &str =
    "hostAutoUpdateCheckIntervalMinutes";
pub(crate) const DEFAULT_INTERVAL_MINUTES: u64 = 60;
pub(crate) const ALLOWED_INTERVAL_MINUTES: [u64; 3] = [30, 60, 360];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HostUpdateScheduleConfig {
    pub(crate) enabled: bool,
    pub(crate) interval_minutes: u64,
}

impl Default for HostUpdateScheduleConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            interval_minutes: DEFAULT_INTERVAL_MINUTES,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HostUpdateCheckTickPayload {
    interval_minutes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct SchedulerSignal {
    config: HostUpdateScheduleConfig,
    shutdown: bool,
}

pub(crate) struct HostUpdateSchedulerState {
    tx: watch::Sender<SchedulerSignal>,
}

impl HostUpdateSchedulerState {
    pub(crate) fn new(initial: HostUpdateScheduleConfig) -> Self {
        let normalized = HostUpdateScheduleConfig {
            enabled: initial.enabled,
            interval_minutes: normalize_interval_minutes(initial.interval_minutes),
        };
        let (tx, _rx) = watch::channel(SchedulerSignal {
            config: normalized,
            shutdown: false,
        });
        Self { tx }
    }

    pub(crate) fn configure(
        &self,
        enabled: bool,
        interval_minutes: u64,
    ) -> Result<HostUpdateScheduleConfig, String> {
        let validated = validate_interval_minutes(interval_minutes)?;
        let next = HostUpdateScheduleConfig {
            enabled,
            interval_minutes: validated,
        };
        let current = *self.tx.borrow();
        if !current.shutdown && current.config != next {
            let _ = self.tx.send(SchedulerSignal {
                config: next,
                shutdown: false,
            });
        }
        Ok(next)
    }

    pub(crate) fn shutdown(&self) {
        let current = *self.tx.borrow();
        if current.shutdown {
            return;
        }
        let _ = self.tx.send(SchedulerSignal {
            config: HostUpdateScheduleConfig {
                enabled: false,
                interval_minutes: current.config.interval_minutes,
            },
            shutdown: true,
        });
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<SchedulerSignal> {
        self.tx.subscribe()
    }

    pub(crate) fn spawn_on(&self, app: AppHandle) {
        let rx = self.subscribe();
        tauri::async_runtime::spawn(async move {
            run_scheduler_loop_with_waiter(rx, tokio::time::sleep, move |config| {
                emit_host_update_check_tick(&app, config);
            })
            .await;
        });
    }
}

pub(crate) fn normalize_interval_minutes(raw: u64) -> u64 {
    if ALLOWED_INTERVAL_MINUTES.contains(&raw) {
        raw
    } else {
        DEFAULT_INTERVAL_MINUTES
    }
}

pub(crate) fn validate_interval_minutes(raw: u64) -> Result<u64, String> {
    if ALLOWED_INTERVAL_MINUTES.contains(&raw) {
        Ok(raw)
    } else {
        Err(format!(
            "宿主更新检查间隔仅支持 30、60 或 360 分钟，收到：{raw}"
        ))
    }
}

pub(crate) fn load_initial_schedule_config(app: &AppHandle) -> HostUpdateScheduleConfig {
    let enabled = crate::storage_get(
        app.clone(),
        crate::APP_STORAGE_ID.to_string(),
        HOST_AUTO_UPDATE_CHECK_ENABLED_KEY.to_string(),
    )
    .ok()
    .flatten()
    .and_then(|value| value.as_bool())
    .unwrap_or(false);

    let interval_minutes = crate::storage_get(
        app.clone(),
        crate::APP_STORAGE_ID.to_string(),
        HOST_AUTO_UPDATE_CHECK_INTERVAL_MINUTES_KEY.to_string(),
    )
    .ok()
    .flatten()
    .and_then(|value| value.as_u64())
    .map(normalize_interval_minutes)
    .unwrap_or(DEFAULT_INTERVAL_MINUTES);

    HostUpdateScheduleConfig {
        enabled,
        interval_minutes,
    }
}

pub(crate) async fn run_scheduler_loop_with_waiter<W, Fut, F>(
    mut rx: watch::Receiver<SchedulerSignal>,
    mut wait_for: W,
    mut on_tick: F,
) where
    W: FnMut(Duration) -> Fut,
    Fut: Future<Output = ()>,
    F: FnMut(HostUpdateScheduleConfig),
{
    loop {
        let signal = *rx.borrow_and_update();
        if signal.shutdown {
            return;
        }
        if !signal.config.enabled {
            if rx.changed().await.is_err() {
                return;
            }
            continue;
        }

        let period = Duration::from_secs(
            normalize_interval_minutes(signal.config.interval_minutes).saturating_mul(60),
        );
        let wait = wait_for(period);
        tokio::pin!(wait);

        tokio::select! {
            biased;
            changed = rx.changed() => {
                if changed.is_err() {
                    return;
                }
            }
            _ = &mut wait => {
                on_tick(signal.config);
            }
        }
    }
}

fn emit_host_update_check_tick(app: &AppHandle, config: HostUpdateScheduleConfig) {
    let _ = app.emit_to(
        EventTarget::webview_window("main"),
        HOST_UPDATE_CHECK_TICK_EVENT,
        HostUpdateCheckTickPayload {
            interval_minutes: config.interval_minutes,
        },
    );
}

#[tauri::command]
pub(crate) fn host_update_schedule_configure(
    state: tauri::State<'_, Arc<HostUpdateSchedulerState>>,
    enabled: bool,
    interval_minutes: u64,
) -> Result<HostUpdateScheduleConfig, String> {
    state.configure(enabled, interval_minutes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;
    use tokio::sync::{mpsc, oneshot};

    struct PendingWait {
        duration: Duration,
        release: oneshot::Sender<()>,
    }

    fn spawn_test_scheduler(
        initial: HostUpdateScheduleConfig,
    ) -> (
        Arc<HostUpdateSchedulerState>,
        mpsc::UnboundedReceiver<PendingWait>,
        mpsc::UnboundedReceiver<HostUpdateScheduleConfig>,
        tauri::async_runtime::JoinHandle<()>,
    ) {
        let state = Arc::new(HostUpdateSchedulerState::new(initial));
        let rx = state.subscribe();
        let (wait_tx, wait_rx) = mpsc::unbounded_channel::<PendingWait>();
        let (tick_tx, tick_rx) = mpsc::unbounded_channel::<HostUpdateScheduleConfig>();

        let handle = tauri::async_runtime::spawn(async move {
            run_scheduler_loop_with_waiter(
                rx,
                move |duration| {
                    let (release_tx, release_rx) = oneshot::channel();
                    let _ = wait_tx.send(PendingWait {
                        duration,
                        release: release_tx,
                    });
                    async move {
                        let _ = release_rx.await;
                    }
                },
                move |config| {
                    let _ = tick_tx.send(config);
                },
            )
            .await;
        });

        (state, wait_rx, tick_rx, handle)
    }

    #[test]
    fn interval_validation_and_normalization_cover_presets_and_invalid_values() {
        for preset in ALLOWED_INTERVAL_MINUTES {
            assert_eq!(normalize_interval_minutes(preset), preset);
            assert_eq!(validate_interval_minutes(preset), Ok(preset));
        }
        for invalid in [0, 1, 15, 45, 59, 61, 120, 720, u64::MAX] {
            assert_eq!(normalize_interval_minutes(invalid), DEFAULT_INTERVAL_MINUTES);
            assert!(validate_interval_minutes(invalid).is_err());
        }
    }

    #[test]
    fn disabled_scheduler_never_waits_or_emits_until_enabled() {
        tauri::async_runtime::block_on(async {
            let (state, mut wait_rx, mut tick_rx, handle) =
                spawn_test_scheduler(HostUpdateScheduleConfig::default());

            tokio::task::yield_now().await;
            assert!(wait_rx.try_recv().is_err());
            assert!(tick_rx.try_recv().is_err());

            state.configure(true, 60).expect("enable 60m");
            let first = wait_rx.recv().await.expect("scheduled 60m wait");
            assert_eq!(first.duration, Duration::from_secs(60 * 60));
            assert!(tick_rx.try_recv().is_err());

            let _ = first.release.send(());
            let emitted = tick_rx.recv().await.expect("tick emitted");
            assert_eq!(
                emitted,
                HostUpdateScheduleConfig {
                    enabled: true,
                    interval_minutes: 60,
                }
            );

            let second = wait_rx.recv().await.expect("next 60m wait scheduled");
            assert_eq!(second.duration, Duration::from_secs(60 * 60));

            state.shutdown();
            handle.await.expect("scheduler task exited cleanly");
        });
    }

    #[test]
    fn reconfiguring_interval_cancels_active_wait_and_applies_new_schedule() {
        tauri::async_runtime::block_on(async {
            let (state, mut wait_rx, mut tick_rx, handle) = spawn_test_scheduler(
                HostUpdateScheduleConfig {
                    enabled: true,
                    interval_minutes: 60,
                },
            );

            let mut initial_wait = wait_rx.recv().await.expect("initial 60m wait");
            assert_eq!(initial_wait.duration, Duration::from_secs(60 * 60));

            // 重复传入相同配置是幂等的，不应取消当前等待中的计时器。
            state.configure(true, 60).expect("idempotent configure");
            assert!(!initial_wait.release.is_closed());
            assert!(wait_rx.try_recv().is_err());

            // 动态切换为 30 分钟后，旧的 60 分钟等待被取消，并立即按 30 分钟重新排程。
            state.configure(true, 30).expect("reconfigure to 30m");
            tokio::time::timeout(Duration::from_secs(2), initial_wait.release.closed())
                .await
                .expect("reconfiguring interval should cancel previous wait");
            let updated_wait = wait_rx.recv().await.expect("rescheduled 30m wait");
            assert_eq!(updated_wait.duration, Duration::from_secs(30 * 60));
            assert!(tick_rx.try_recv().is_err());

            let _ = updated_wait.release.send(());
            let emitted = tick_rx.recv().await.expect("30m tick emitted");
            assert_eq!(
                emitted,
                HostUpdateScheduleConfig {
                    enabled: true,
                    interval_minutes: 30,
                }
            );

            // 关闭后取消新一轮等待，不再触发任何 tick。
            let mut next_wait = wait_rx.recv().await.expect("next wait");
            state.configure(false, 30).expect("disable schedule");
            tokio::time::timeout(Duration::from_secs(2), next_wait.release.closed())
                .await
                .expect("disabling scheduler should cancel active wait");
            assert!(tick_rx.try_recv().is_err());
            assert!(wait_rx.try_recv().is_err());

            state.shutdown();
            handle.await.expect("scheduler exited cleanly");
        });
    }

    proptest! {
        #![proptest_config(ProptestConfig {
            // 绝不在源码树生成 proptest-regressions/：失败案例只在本条验证会话里复现。
            failure_persistence: None,
            ..ProptestConfig::default()
        })]

        #[test]
        fn prop_interval_normalization_and_validation_are_consistent(raw in any::<u64>()) {
            let normalized = normalize_interval_minutes(raw);
            prop_assert!(ALLOWED_INTERVAL_MINUTES.contains(&normalized));
            prop_assert_eq!(normalize_interval_minutes(normalized), normalized);
            prop_assert_eq!(
                validate_interval_minutes(raw).is_ok(),
                ALLOWED_INTERVAL_MINUTES.contains(&raw)
            );
        }
    }
}
