use plugin_sdk::{PluginRouter, export_plugin};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
struct GreetRequest {
    name: String,
}

#[derive(Serialize)]
struct Greeting {
    message: String,
}

fn build_router() -> PluginRouter {
    PluginRouter::new().method("greet", greet)
}

export_plugin! {
    meta: PluginMeta {
        name: "Plugin Template",
        uuid: "d0c90f71-b15c-4b7d-afb0-033316c871f9",
        author: "Griffon",
        description: "A minimal plugin: type a name and the plugin answers.",
    },
    router: build_router,
}

fn greet(request: GreetRequest) -> Result<Greeting, String> {
    let name = request.name.trim();
    if name.is_empty() {
        return Err("Type a name first.".to_string());
    }

    Ok(Greeting {
        message: format!("Hello, {name}!"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn greets_by_name() {
        let greeting = greet(GreetRequest {
            name: " Ada ".to_string(),
        })
        .unwrap();
        assert_eq!(greeting.message, "Hello, Ada!");
    }

    #[test]
    fn rejects_an_empty_name() {
        let error = greet(GreetRequest {
            name: "  ".to_string(),
        })
        .err()
        .unwrap();
        assert_eq!(error, "Type a name first.");
    }
}
