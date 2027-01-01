use super::*;

#[cfg(test)]
mod property_tests {
    use super::{
        is_strict_semver, manifest_identity, normalize_app_id, normalize_https_url,
        normalize_version, safe_relative_path_no_curdir, validate_package_manifest,
        AppPackageCommand, AppPackageManifest, AppPackageSection, AppType,
    };
    use proptest::prelude::*;

    fn manifest_with(
        id: &str,
        version: &str,
        executable: &str,
        commands: Vec<AppPackageCommand>,
    ) -> AppPackageManifest {
        AppPackageManifest {
            app_type: AppType::DesktopApp,
            id: id.to_string(),
            name: "Demo App".to_string(),
            version: version.to_string(),
            package: AppPackageSection {
                windows_executable: executable.to_string(),
                icon: None,
            },
            service: None,
            commands,
            reserved_name_exemptions: Vec::new(),
        }
    }

    proptest! {
        #![proptest_config(ProptestConfig {
            // 绝不在源码树生成 proptest-regressions/：失败案例只在本条验证会话里复现。
            failure_persistence: None,
            cases: 256,
            ..ProptestConfig::default()
        })]

        #[test]
        fn app_id_normalization_accepts_exactly_trimmed_safe_ids(raw in ".{0,64}") {
            let trimmed = raw.trim();
            let expected = !trimmed.is_empty()
                && trimmed
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_');
            let normalized = normalize_app_id(&raw, "appId");
            prop_assert_eq!(normalized.is_ok(), expected);
            if let Ok(id) = normalized {
                prop_assert_eq!(id, trimmed);
            }
        }

        #[test]
        fn https_url_normalization_only_accepts_trimmed_https(raw in ".*") {
            let expected = raw.trim().to_ascii_lowercase().starts_with("https://");
            let normalized = normalize_https_url(&raw);
            prop_assert_eq!(normalized.is_ok(), expected);
            if let Ok(url) = normalized {
                prop_assert_eq!(url, raw.trim());
            }
        }

        #[test]
        fn strict_semver_accepts_exactly_three_non_empty_digit_segments(raw in ".{0,64}") {
            let trimmed = raw.trim();
            let segments: Vec<&str> = trimmed.split('.').collect();
            let expected = segments.len() == 3
                && segments
                    .iter()
                    .all(|part| !part.is_empty() && part.chars().all(|ch| ch.is_ascii_digit()));
            prop_assert_eq!(normalize_version(&raw, "version").is_ok(), expected);
            prop_assert_eq!(is_strict_semver(trimmed), expected);
        }

        #[test]
        fn manifest_identity_accepts_safe_ids_and_strict_versions(
            id in "[A-Za-z0-9_-]{1,16}",
            version in r"[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}",
        ) {
            let manifest = manifest_with(&id, &version, "demo.exe", Vec::new());
            let (normalized_id, normalized_version) =
                manifest_identity(&manifest).map_err(TestCaseError::fail)?;
            prop_assert_eq!(&normalized_id, &id);
            prop_assert_eq!(&normalized_version, &version);
            prop_assert!(
                validate_package_manifest(&manifest, &normalized_id, &normalized_version).is_ok()
            );
        }

        #[test]
        fn executable_path_must_be_relative_and_end_with_exe(executable in ".*") {
            let manifest = manifest_with("demo-app", "1.2.3", &executable, Vec::new());
            let result = validate_package_manifest(&manifest, "demo-app", "1.2.3");
            let path = std::path::Path::new(executable.as_str());
            let expected = !path.as_os_str().is_empty()
                && !path.is_absolute()
                && path
                    .components()
                    .all(|component| matches!(component, std::path::Component::Normal(_)))
                && path
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"));
            prop_assert_eq!(result.is_ok(), expected);
            // 路径安全层只拒绝绝对路径与 `..`；空路径留给清单校验按「缺 exe」拒绝。
            prop_assert_eq!(safe_relative_path_no_curdir(&executable).is_ok(), {
                !path.is_absolute()
                    && path
                        .components()
                        .all(|component| matches!(component, std::path::Component::Normal(_)))
            });
        }

        #[test]
        fn command_title_must_be_trimmed_non_empty_and_bounded(
            command_id in "[A-Za-z0-9_-]{1,16}",
            title in ".{0,100}",
        ) {
            let trimmed = title.trim();
            let title_ok = !trimmed.is_empty() && trimmed.len() <= 80;
            let manifest = manifest_with(
                "demo-app",
                "1.2.3",
                "demo.exe",
                vec![AppPackageCommand {
                    id: command_id,
                    title,
                    icon: None,
                    hotkey: None,
                }],
            );
            let result = validate_package_manifest(&manifest, "demo-app", "1.2.3");
            prop_assert_eq!(result.is_ok(), title_ok);
        }
    }

    #[test]
    fn duplicate_command_ids_and_unsafe_executables_are_rejected() {
        let manifest = manifest_with(
            "demo-app",
            "1.2.3",
            "demo.exe",
            vec![
                AppPackageCommand {
                    id: "open".to_string(),
                    title: "Open".to_string(),
                    icon: None,
                    hotkey: None,
                },
                AppPackageCommand {
                    id: "open".to_string(),
                    title: "Open again".to_string(),
                    icon: None,
                    hotkey: None,
                },
            ],
        );
        assert!(validate_package_manifest(&manifest, "demo-app", "1.2.3").is_err());

        for executable in [
            "../demo.exe",
            r"..\demo.exe",
            "/demo.exe",
            r"C:\demo.exe",
            "folder/../demo.exe",
            r".\demo.exe",
            "demo",
            "demo.txt",
            " ",
        ] {
            let manifest = manifest_with("demo-app", "1.2.3", executable, Vec::new());
            assert!(
                validate_package_manifest(&manifest, "demo-app", "1.2.3").is_err(),
                "executable={executable:?}"
            );
        }
    }
}

