//! Optional, read-only Linux telemetry. No paths come from the client or plugin manifest.
//! Each sample is independent so a disconnected sensor never retains its last value.
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::api::{AsusResponse, Availability};

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct Telemetry {
    pub battery_percent: Option<u8>,
    pub battery_status: Option<String>,
    pub battery_health_percent: Option<u8>,
    pub battery_minutes: Option<u32>,
    pub cpu_temp_c: Option<i32>,
    pub gpu_temp_c: Option<i32>,
    pub fans: Vec<Fan>,
    pub gpu_name: Option<String>,
    pub gpu_usage_percent: Option<u8>,
    pub gpu_power_w: Option<u32>,
    pub gpu_mode: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Fan {
    pub label: String,
    pub rpm: u32,
}

pub(crate) fn attach(response: AsusResponse) -> AsusResponse {
    sample(response, Path::new("/sys"))
}

fn sample(mut response: AsusResponse, root: &Path) -> AsusResponse {
    if response.availability == Availability::Ready {
        let mut sensors = Telemetry::default();
        sensors.battery(root);
        sensors.cooling(root);
        sensors.graphics(root);
        response.telemetry = Some(sensors);
    }
    response
}

// Kernel class entries are symlinks into /sys/devices. Resolve them before
// sampling, and never follow a class or device link outside the sysfs tree.
fn directory(root: &Path, path: impl AsRef<Path>) -> Option<PathBuf> {
    let path = path.as_ref().canonicalize().ok()?;
    (path.starts_with(root) && path.is_dir()).then_some(path)
}

fn read(dir: &Path, attribute: &str) -> Option<String> {
    let path = dir.join(attribute);
    if !path.symlink_metadata().ok()?.is_file() {
        return None;
    }
    let mut value = String::new();
    File::open(path)
        .ok()?
        .take(129)
        .read_to_string(&mut value)
        .ok()?;
    let text = value.trim();
    (value.len() <= 128 && !text.is_empty() && !text.chars().any(char::is_control))
        .then(|| text.to_owned())
}

fn number(dir: &Path, attribute: &str) -> Option<u64> {
    read(dir, attribute)?.parse().ok()
}

fn percent(dir: &Path, attribute: &str) -> Option<u8> {
    number(dir, attribute)
        .filter(|v| *v <= 100)
        .map(|v| v as u8)
}

fn temperature(dir: &Path) -> Option<i32> {
    let raw = read(dir, "temp1_input")?.parse::<i32>().ok()?;
    (-50_000..=150_000).contains(&raw).then_some(raw / 1000)
}

fn ratio(dir: &Path, numerator: &str, denominator: &str, scale: u64) -> Option<u64> {
    number(dir, numerator)?
        .checked_mul(scale)?
        .checked_div(number(dir, denominator)?)
}

fn hwmon(root: &Path, dir: &Path) -> impl Iterator<Item = PathBuf> {
    let mut entries = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .take(64)
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let index = name.to_str()?.strip_prefix("hwmon")?.parse::<u16>().ok()?;
            Some((index, directory(root, entry.path())?))
        })
        .collect::<Vec<_>>();
    entries.sort_by_key(|(index, _)| *index);
    entries.into_iter().map(|(_, path)| path)
}

impl Telemetry {
    fn battery(&mut self, root: &Path) {
        let Some(dir) = (0..4)
            .filter_map(|i| directory(root, root.join(format!("class/power_supply/BAT{i}"))))
            .find(|dir| {
                read(dir, "type").as_deref() == Some("Battery")
                    && read(dir, "present").as_deref() != Some("0")
            })
        else {
            return;
        };
        self.battery_percent = percent(&dir, "capacity");
        self.battery_status = read(&dir, "status").filter(|s| {
            matches!(
                s.as_str(),
                "Charging" | "Discharging" | "Not charging" | "Full"
            )
        });
        self.battery_health_percent = ratio(&dir, "energy_full", "energy_full_design", 100)
            .or_else(|| ratio(&dir, "charge_full", "charge_full_design", 100))
            .filter(|v| *v <= 100)
            .map(|v| v as u8);
        if self.battery_status.as_deref() == Some("Discharging") {
            // Sysfs reports seconds, or paired µWh/µW or µAh/µA.
            self.battery_minutes = number(&dir, "time_to_empty_now")
                .map(|v| v / 60)
                .or_else(|| ratio(&dir, "energy_now", "power_now", 60))
                .or_else(|| ratio(&dir, "charge_now", "current_now", 60))
                .and_then(|v| u32::try_from(v).ok());
        }
    }

    fn cooling(&mut self, root: &Path) {
        for dir in hwmon(root, &root.join("class/hwmon")) {
            let Some(chip) = read(&dir, "name") else {
                continue;
            };
            match chip.as_str() {
                "coretemp" | "k10temp" | "zenpower" => {
                    self.cpu_temp_c = self.cpu_temp_c.max(temperature(&dir));
                }
                name if name.starts_with("asus") => self.read_fans(&dir, "Fan"),
                _ => {}
            }
        }
    }

    fn read_fans(&mut self, dir: &Path, prefix: &str) {
        for i in 1..=8 {
            if self.fans.len() >= 12 {
                break;
            }
            if let Some(rpm) = number(dir, &format!("fan{i}_input")).filter(|v| *v <= 100_000) {
                let label =
                    read(dir, &format!("fan{i}_label")).unwrap_or_else(|| format!("{prefix} {i}"));
                self.fans.push(Fan {
                    label,
                    rpm: rpm as u32,
                });
            }
        }
    }

    fn graphics(&mut self, root: &Path) {
        // Keep all readings tied to one DRM adapter, even on hybrid laptops.
        let Some((vendor, device)) = (0..8)
            .filter_map(|i| directory(root, root.join(format!("class/drm/card{i}/device"))))
            .filter_map(|dev| {
                let vendor = match read(&dev, "vendor")?.as_str() {
                    "0x10de" => "NVIDIA",
                    "0x1002" => "AMD",
                    "0x8086" => "Intel",
                    _ => return None,
                };
                Some((vendor, dev))
            })
            .min_by_key(|(vendor, _)| match *vendor {
                "NVIDIA" => 0,
                "AMD" => 1,
                _ => 2,
            })
        else {
            return;
        };
        self.gpu_name = Some(read(&device, "product_name").unwrap_or_else(|| {
            read(&device, "device")
                .map_or_else(|| vendor.to_string(), |id| format!("{vendor} {id}"))
        }));
        self.gpu_mode = directory(root, device.join("power"))
            .and_then(|power| read(&power, "runtime_status"))
            .and_then(|state| match state.as_str() {
                "active" => Some("Active"),
                "suspended" => Some("Suspended"),
                "suspending" => Some("Suspending"),
                "resuming" => Some("Resuming"),
                _ => None,
            })
            .map(str::to_owned);
        if matches!(
            self.gpu_mode.as_deref(),
            Some("Suspended" | "Suspending" | "Resuming")
        ) {
            return;
        }
        self.gpu_usage_percent = percent(&device, "gpu_busy_percent");
        let Some(sensors) = directory(root, device.join("hwmon")) else {
            return;
        };
        for dir in hwmon(root, &sensors) {
            self.gpu_temp_c = self.gpu_temp_c.or_else(|| temperature(&dir));
            self.gpu_power_w = self.gpu_power_w.or_else(|| {
                number(&dir, "power1_average")
                    .or_else(|| number(&dir, "power1_input"))
                    .and_then(|uw| u32::try_from(uw / 1_000_000).ok())
            });
            self.read_fans(&dir, "GPU fan");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{Modules, ServiceInfo};
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let dir = std::env::temp_dir().join(format!(
                "griffon-telemetry-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&dir).unwrap();
            Self(dir.canonicalize().unwrap())
        }
        fn put(&self, dir: &str, values: &[(&str, &str)]) {
            let path = self.0.join(dir);
            fs::create_dir_all(&path).unwrap();
            for (file, value) in values {
                fs::write(path.join(file), value).unwrap();
            }
        }
        fn sample(&self, state: Availability) -> AsusResponse {
            sample(
                AsusResponse::new(
                    state,
                    ServiceInfo {
                        detected_version: None,
                        supported_versions: String::new(),
                        status_message: String::new(),
                    },
                    Modules::default(),
                ),
                &self.0,
            )
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn battery_readings_are_independent_of_charge_limit_and_clear_on_unplug() {
        let f = Fixture::new();
        let bat = "class/power_supply/BAT0";
        f.put(
            bat,
            &[
                ("type", "Battery"),
                ("capacity", "62\n"),
                ("status", "Discharging"),
                ("energy_full", "90000"),
                ("energy_full_design", "100000"),
                ("energy_now", "56000"),
                ("power_now", "14000"),
            ],
        );
        let result = serde_json::to_value(f.sample(Availability::Ready)).unwrap();
        let metrics = &result["telemetry"];
        assert_eq!(metrics["battery_percent"], 62);
        assert_eq!(metrics["battery_health_percent"], 90);
        assert_eq!(metrics["battery_minutes"], 240);
        assert!(metrics["fans"].as_array().unwrap().is_empty());
        f.put(bat, &[("status", "Charging")]);
        assert_eq!(
            f.sample(Availability::Ready)
                .telemetry
                .unwrap()
                .battery_minutes,
            None
        );
        f.put(bat, &[("present", "0")]);
        assert_eq!(
            f.sample(Availability::Ready).telemetry.unwrap(),
            Telemetry::default()
        );
        assert!(f.sample(Availability::MissingService).telemetry.is_none());
    }

    #[test]
    fn malformed_or_oversized_data_never_fabricates_readings() {
        let f = Fixture::new();
        f.put(
            "class/power_supply/BAT1",
            &[
                ("type", "Battery"),
                ("capacity", "123"),
                ("status", "Discharging"),
                ("charge_full", "200"),
                ("charge_full_design", "0"),
                ("charge_now", "18446744073709551615"),
                ("current_now", "1"),
            ],
        );
        f.put(
            "class/hwmon/hwmon4",
            &[
                ("name", "asus"),
                ("fan1_input", "-1"),
                ("fan2_input", "0"),
                ("fan2_label", &"X".repeat(150)),
            ],
        );
        f.put(
            "class/hwmon/hwmon8",
            &[("name", "k10temp"), ("temp1_input", "52000")],
        );
        let data = f.sample(Availability::Ready).telemetry.unwrap();
        assert_eq!(data.battery_percent, None);
        assert_eq!(data.battery_health_percent, None);
        assert_eq!(data.battery_minutes, None);
        assert_eq!(data.cpu_temp_c, Some(52));
        assert_eq!(
            data.fans,
            vec![Fan {
                label: "Fan 2".into(),
                rpm: 0
            }]
        );
    }

    #[test]
    fn hybrid_laptops_never_mix_adapters_or_sample_suspended_gpu_sensors() {
        let f = Fixture::new();
        f.put(
            "class/drm/card0/device",
            &[("vendor", "0x8086"), ("gpu_busy_percent", "90")],
        );
        f.put(
            "class/drm/card1/device",
            &[("vendor", "0x10de"), ("product_name", "Test GPU")],
        );
        f.put(
            "class/drm/card1/device/power",
            &[("runtime_status", "suspended")],
        );
        f.put(
            "class/drm/card1/device/hwmon/hwmon3",
            &[("temp1_input", "67000"), ("power1_average", "48000000")],
        );
        let data = f.sample(Availability::Ready).telemetry.unwrap();
        assert_eq!(data.gpu_mode.as_deref(), Some("Suspended"));
        assert_eq!(data.gpu_name.as_deref(), Some("Test GPU"));
        assert_eq!(data.gpu_temp_c, None);
        assert_eq!(data.gpu_power_w, None);
        f.put(
            "class/drm/card1/device/power",
            &[("runtime_status", "active")],
        );
        let data = f.sample(Availability::Ready).telemetry.unwrap();
        assert_eq!(data.gpu_usage_percent, None);
        assert_eq!(data.gpu_temp_c, Some(67));
        assert_eq!(data.gpu_power_w, Some(48));
    }

    #[test]
    fn class_links_must_stay_inside_sysfs() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        let other = Fixture::new();
        other.put("battery", &[("type", "Battery"), ("capacity", "50")]);
        f.put("class/power_supply", &[]);
        symlink(other.0.join("battery"), f.0.join("class/power_supply/BAT0")).unwrap();
        assert_eq!(
            f.sample(Availability::Ready).telemetry.unwrap(),
            Telemetry::default()
        );
    }
}
