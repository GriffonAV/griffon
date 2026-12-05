#[allow(dead_code)]
#[allow(unused_variables)]
use crate::scanner_engine::data_type::ScanReport;
use crate::scanner_engine::scanargs::{PrepArgs, ScanArgs, ThreadMode};

mod archive;
pub mod data_type;
pub mod hash_scanner;
pub mod load;
pub mod scan_dir;
pub mod scan_file;
pub mod scanargs;
pub mod yara_engine;

#[cfg(test)]
pub(crate) mod test_utils {
    use super::ScanEngine;
    use super::scanargs::PrepArgs;

    /// Offline ruleset committed with the tests, so no network access is needed.
    pub const TEST_RULES_DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/rules");

    pub fn setup_test_engine() -> ScanEngine {
        let mut engine = ScanEngine::new();
        let prep = PrepArgs {
            yara_rules: Some(TEST_RULES_DIR.to_string()),
            ..Default::default()
        };
        engine.prepare(&prep).expect("Engine prep failed in test");
        engine
    }
}

#[cfg(test)]
mod prepare_tests {
    use super::ScanEngine;
    use super::scanargs::PrepArgs;

    fn prepare_with(dir: &std::path::Path) -> Result<(i32, i32), String> {
        ScanEngine::new().prepare(&PrepArgs {
            yara_rules: Some(dir.to_string_lossy().into_owned()),
            ..Default::default()
        })
    }

    fn unique_temp_dir(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("griffon_prepare_{tag}_{}", std::process::id()))
    }

    #[test]
    fn missing_rules_dir_is_an_error_not_a_panic() {
        let dir = unique_temp_dir("missing");
        let _ = std::fs::remove_dir_all(&dir);
        let err = prepare_with(&dir).unwrap_err();
        assert!(err.contains("no YARA rules found"), "{err}");
    }

    #[test]
    fn empty_rules_dir_is_an_error() {
        let dir = unique_temp_dir("empty");
        std::fs::create_dir_all(&dir).unwrap();
        let result = prepare_with(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        let err = result.unwrap_err();
        assert!(err.contains("no YARA rules found"), "{err}");
    }

    #[test]
    fn committed_test_rules_load() {
        let (_, rules) =
            prepare_with(std::path::Path::new(super::test_utils::TEST_RULES_DIR)).unwrap();
        assert!(rules > 0);
    }
}

#[cfg(test)]
mod thread_tests {
    use super::scanargs::ScanArgs;
    use super::test_utils::setup_test_engine;
    use std::path::PathBuf;

    fn dir_scan(threads: &str) -> ScanArgs {
        ScanArgs {
            paths: vec![PathBuf::from("tests/fixtures/dummy_fs")],
            recursive: true,
            threads: threads.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn explicit_thread_count_is_used_and_can_change_between_scans() {
        let mut engine = setup_test_engine();

        let one = engine.scan(&dir_scan("1")).unwrap();
        assert_eq!(engine.last_scan_threads(), 1);

        let three = engine.scan(&dir_scan("3")).unwrap();
        assert_eq!(engine.last_scan_threads(), 3);

        engine.scan(&dir_scan("1")).unwrap();
        assert_eq!(engine.last_scan_threads(), 1);

        assert!(one.total_scanned > 0);
        assert_eq!(one.total_scanned, three.total_scanned);
        assert_eq!(one.total_threats, three.total_threats);
    }

    #[test]
    fn max_uses_every_available_core() {
        let mut engine = setup_test_engine();
        engine.scan(&dir_scan("max")).unwrap();
        let cores = std::thread::available_parallelism().unwrap().get();
        assert_eq!(engine.last_scan_threads(), cores);
    }

    #[test]
    fn off_scans_sequentially() {
        let mut engine = setup_test_engine();
        let report = engine.scan(&dir_scan("off")).unwrap();
        assert_eq!(engine.last_scan_threads(), 1);
        assert!(report.total_scanned > 0);
    }

    #[test]
    fn invalid_thread_setting_is_an_error_not_a_fallback() {
        let mut engine = setup_test_engine();
        for bad in ["0", "-2", "abc", "257", "custom"] {
            let err = engine.scan(&dir_scan(bad)).unwrap_err();
            assert!(err.contains("Invalid thread number"), "{bad}: {err}");
        }
    }
}

#[derive(Default)]
pub struct ScanEngine {
    pub hash_db: Option<hash_scanner::SignatureDb>,
    pub yara_rules: Option<yara_engine::YaraEngine>,
    prep_args: PrepArgs,
    scan_args: ScanArgs,
    last_scan_threads: usize,
}

impl ScanEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn prepare(&mut self, args: &PrepArgs) -> Result<(i32, i32), String> {
        self.prep_args = args.clone();

        // if !args.yara_only {
        //     self.load_hash_db(args)
        //         .expect("Failed to load signature DB");
        // }
        self.load_yara_rules(args)
            .map_err(|e| format!("Failed to load YARA rules: {e:#}"))?;

        Ok((
            self.hash_db.as_ref().map_or(0, |db| db.count() as i32),
            self.yara_rules
                .as_ref()
                .map_or(0, |r| r.rule_count() as i32),
        ))
    }

    pub fn scan(&mut self, args: &ScanArgs) -> Result<ScanReport, String> {
        let mode = args.thread_mode()?;
        let timer = std::time::Instant::now();
        self.scan_args = args.clone();

        let (mut report, threads_used) = match mode.pool_size() {
            Some(threads) => {
                let pool = rayon::ThreadPoolBuilder::new()
                    .num_threads(threads)
                    .thread_name(|i| format!("griffon-scan-{i}"))
                    .build()
                    .map_err(|e| format!("Failed to start {threads} scan threads: {e}"))?;
                pool.install(|| (self.scan_paths(&args.paths), rayon::current_num_threads()))
            }
            None if mode == ThreadMode::Off => (self.scan_paths(&args.paths), 1),
            None => (self.scan_paths(&args.paths), rayon::current_num_threads()),
        };

        self.last_scan_threads = threads_used;
        report.time_taken = timer.elapsed().as_secs_f64();
        log::info!(
            "Scan finished in {:.3}s with {threads_used} thread(s) ({mode:?})",
            report.time_taken
        );
        Ok(report)
    }

    pub fn last_scan_threads(&self) -> usize {
        self.last_scan_threads
    }

    fn scan_paths(&self, paths: &[std::path::PathBuf]) -> ScanReport {
        let mut report = ScanReport::default();
        for path in paths {
            if path.is_file() {
                report.add(self.scan_file(path));
            } else if path.is_dir() {
                report.add(self.scan_dir(path));
            }
        }
        report
    }
}
