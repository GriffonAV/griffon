pub mod api;
pub mod backend;
pub mod cache;
pub mod session;
pub mod system;

use std::sync::{Arc, OnceLock};

use api::{SetBooleanArgs, SetValueArgs};
use backend::dbus::DbusAsusdBackend;
use plugin_sdk::{PluginRouter, export_plugin, params::NoParams};
use session::SystemClock;
use system::AsusControlService;

type ProductionService = AsusControlService<DbusAsusdBackend, SystemClock>;

fn service() -> &'static ProductionService {
    static SERVICE: OnceLock<ProductionService> = OnceLock::new();
    SERVICE.get_or_init(|| {
        AsusControlService::new(
            Arc::new(DbusAsusdBackend::new()),
            Arc::new(SystemClock::default()),
        )
    })
}

fn build_router() -> PluginRouter {
    PluginRouter::new()
        .method("bootstrap", |_: NoParams| service().bootstrap())
        .method("poll", |_: NoParams| service().poll())
        .method("deactivate", |_: NoParams| service().deactivate())
        .method("set_platform_profile", |args: SetValueArgs<String>| {
            service().set_platform_profile(args)
        })
        .method("set_charge_limit", |args: SetValueArgs<u8>| {
            service().set_charge_limit(args)
        })
        .method("set_boolean_attribute", |args: SetBooleanArgs| {
            service().set_boolean_attribute(args)
        })
}

export_plugin! {
    meta: PluginMeta {
        name: "ASUS Control",
        uuid: "662d90f3-a5f9-431a-ba14-925dd2149a4d",
        author: "Griffon",
        description: "Optional Griffon controls for an existing asusd service",
    },
    router: build_router,
}
