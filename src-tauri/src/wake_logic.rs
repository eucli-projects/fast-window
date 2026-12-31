#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UiMode {
    MainVisible,
    Hidden,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WakeEvent {
    WakeKey,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WakeAction {
    Show,
    Focus,
    Hide,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Snapshot {
    pub main_visible: bool,
    pub main_focused: bool,
}

pub fn decide(snapshot: Snapshot, event: WakeEvent) -> (UiMode, WakeAction) {
    match event {
        WakeEvent::WakeKey => decide_wake_key(snapshot),
    }
}

fn decide_wake_key(snapshot: Snapshot) -> (UiMode, WakeAction) {
    if snapshot.main_visible && snapshot.main_focused {
        return (UiMode::Hidden, WakeAction::Hide);
    }
    if snapshot.main_visible {
        return (UiMode::MainVisible, WakeAction::Focus);
    }
    (UiMode::MainVisible, WakeAction::Show)
}

#[cfg(test)]
mod tests {
    use super::{decide, Snapshot, UiMode, WakeAction, WakeEvent};

    #[test]
    fn main_visible_and_focused_hides_main() {
        let (mode, action) = decide(
            Snapshot {
                main_visible: true,
                main_focused: true,
            },
            WakeEvent::WakeKey,
        );
        assert_eq!(mode, UiMode::Hidden);
        assert_eq!(action, WakeAction::Hide);
    }

    #[test]
    fn main_visible_but_not_focused_focuses_main() {
        let (mode, action) = decide(
            Snapshot {
                main_visible: true,
                main_focused: false,
            },
            WakeEvent::WakeKey,
        );
        assert_eq!(mode, UiMode::MainVisible);
        assert_eq!(action, WakeAction::Focus);
    }

    #[test]
    fn main_hidden_shows_main() {
        let (mode, action) = decide(
            Snapshot {
                main_visible: false,
                main_focused: false,
            },
            WakeEvent::WakeKey,
        );
        assert_eq!(mode, UiMode::MainVisible);
        assert_eq!(action, WakeAction::Show);
    }
}

#[cfg(test)]
mod property_tests {
    use super::{decide, Snapshot, UiMode, WakeAction, WakeEvent};
    use proptest::prelude::*;

    fn snapshot_strategy() -> impl Strategy<Value = Snapshot> {
        (any::<bool>(), any::<bool>()).prop_map(|(main_visible, main_focused)| Snapshot {
            main_visible,
            main_focused,
        })
    }

    proptest! {
        #![proptest_config(ProptestConfig {
            failure_persistence: None,
            cases: 256,
            ..ProptestConfig::default()
        })]

        #[test]
        fn every_action_maps_to_a_consistent_mode(snapshot in snapshot_strategy()) {
            let (mode, action) = decide(snapshot, WakeEvent::WakeKey);
            match action {
                WakeAction::Show | WakeAction::Focus => prop_assert_eq!(mode, UiMode::MainVisible),
                WakeAction::Hide => prop_assert_eq!(mode, UiMode::Hidden),
            }
        }

        #[test]
        fn main_window_focuses_before_hiding(snapshot in snapshot_strategy()) {
            let (_, action) = decide(snapshot, WakeEvent::WakeKey);
            if snapshot.main_visible && snapshot.main_focused {
                prop_assert_eq!(action, WakeAction::Hide);
            } else if snapshot.main_visible {
                prop_assert_eq!(action, WakeAction::Focus);
            } else {
                prop_assert_eq!(action, WakeAction::Show);
            }
        }
    }
}
