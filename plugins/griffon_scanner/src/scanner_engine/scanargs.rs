use crate::scanner_engine::yara_engine::threat_category::ThreatCategory;
use clap::Parser;
use std::path::PathBuf;

#[derive(Parser, Debug, Clone)]
#[command(version, about, long_about = None)]
pub struct ScanArgs {
    // scan archive file: bool, default false
    #[arg(short, long, default_value_t = false)]
    pub archives: bool,

    // recursive scan: bool, default true
    #[arg(short, long, default_value_t = false)]
    pub recursive: bool,

    #[arg(value_name = "PATH", required = true)]
    pub paths: Vec<PathBuf>,

    // yara only
    #[arg(long, default_value_t = true)]
    pub yara_only: bool,

    #[arg(long, default_value = "auto")]
    pub threads: String,

    #[arg(short, long, value_delimiter = ',')]
    pub include: Vec<ThreatCategory>,

    /// Exclude these categories (comma separated).
    #[arg(short, long, value_delimiter = ',')]
    pub exclude: Vec<ThreatCategory>,
}

impl Default for ScanArgs {
    fn default() -> Self {
        ScanArgs {
            archives: true,
            recursive: true,
            paths: vec![],
            yara_only: false,
            threads: "auto".to_string(),
            include: vec![],
            exclude: vec![],
        }
    }
}

pub const MAX_SCAN_THREADS: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThreadMode {
    Auto,
    Max,
    Conservative,
    Off,
    Fixed(usize),
}

impl ThreadMode {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value.trim().to_ascii_lowercase().as_str() {
            "" | "auto" => Ok(Self::Auto),
            "max" => Ok(Self::Max),
            "conservative" => Ok(Self::Conservative),
            "off" => Ok(Self::Off),
            other => Self::fixed(other),
        }
    }

    pub fn fixed(value: &str) -> Result<Self, String> {
        let invalid = || {
            format!(
                "Invalid thread number '{}': enter a whole number between 1 and {MAX_SCAN_THREADS}",
                value.trim()
            )
        };
        let count: usize = value.trim().parse().map_err(|_| invalid())?;
        if count == 0 || count > MAX_SCAN_THREADS {
            return Err(invalid());
        }
        Ok(Self::Fixed(count))
    }

    pub fn pool_size(self) -> Option<usize> {
        let cores = || {
            std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(1)
        };
        match self {
            Self::Auto | Self::Off => None,
            Self::Max => Some(cores()),
            Self::Conservative => Some((cores() / 2).max(1)),
            Self::Fixed(n) => Some(n),
        }
    }
}

impl ScanArgs {
    pub fn thread_mode(&self) -> Result<ThreadMode, String> {
        ThreadMode::parse(&self.threads)
    }

    pub fn get_active_categories(&self) -> Vec<ThreatCategory> {
        let all = ThreatCategory::all();

        if self.include.contains(&ThreatCategory::All) {
            return all.to_vec();
        }

        if !self.include.is_empty() {
            return self.include.clone();
        }

        all.iter()
            .filter(|&cat| !self.exclude.contains(cat))
            .cloned()
            .collect()
    }
}

#[derive(Parser, Debug, Clone, Default)]
#[command(version, about, long_about = None)]
pub struct PrepArgs {
    // path to hash db: string, optional
    #[arg(short = 'H', long)]
    pub hash_db: Option<String>,
    // path to yara rules: string, optional
    #[arg(short, long)]
    pub yara_rules: Option<String>,

    // yara only
    #[arg(long)]
    pub yara_only: bool,

    // thread settings
    //--threads 4 — explicit count
    //--threads auto — let rayon decide (default, uses all cores)
    //--threads conservative — use max(1, cores / 2) to leave room for the rest of the system
    #[arg(long, default_value = "auto")]
    pub threads: String,
}

#[cfg(test)]
mod tests {
    use super::{MAX_SCAN_THREADS, ThreadMode};

    #[test]
    fn named_modes_parse() {
        assert_eq!(ThreadMode::parse("auto"), Ok(ThreadMode::Auto));
        assert_eq!(ThreadMode::parse(""), Ok(ThreadMode::Auto));
        assert_eq!(ThreadMode::parse(" MAX "), Ok(ThreadMode::Max));
        assert_eq!(
            ThreadMode::parse("conservative"),
            Ok(ThreadMode::Conservative)
        );
        assert_eq!(ThreadMode::parse("off"), Ok(ThreadMode::Off));
    }

    #[test]
    fn explicit_counts_are_bounded() {
        assert_eq!(ThreadMode::parse("1"), Ok(ThreadMode::Fixed(1)));
        assert_eq!(ThreadMode::parse(" 4 "), Ok(ThreadMode::Fixed(4)));
        assert_eq!(
            ThreadMode::parse(&MAX_SCAN_THREADS.to_string()),
            Ok(ThreadMode::Fixed(MAX_SCAN_THREADS))
        );
        for bad in ["0", "-1", "1.5", "abc", "257", "99999999999999999999"] {
            let err = ThreadMode::parse(bad).unwrap_err();
            assert!(err.contains("Invalid thread number"), "{bad}: {err}");
        }
    }

    #[test]
    fn fixed_rejects_named_modes() {
        assert!(ThreadMode::fixed("auto").is_err());
        assert!(ThreadMode::fixed("").is_err());
    }

    #[test]
    fn pool_sizes() {
        assert_eq!(ThreadMode::Auto.pool_size(), None);
        assert_eq!(ThreadMode::Off.pool_size(), None);
        assert_eq!(ThreadMode::Fixed(3).pool_size(), Some(3));
        let cores = std::thread::available_parallelism().unwrap().get();
        assert_eq!(ThreadMode::Max.pool_size(), Some(cores));
        assert_eq!(
            ThreadMode::Conservative.pool_size(),
            Some((cores / 2).max(1))
        );
    }
}
