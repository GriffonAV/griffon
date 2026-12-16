use plugin_sdk::{PluginError, PluginRouter, params::NoParams};

fn permission_denied(_args: NoParams) -> Result<String, PluginError> {
    Err(PluginError::new(1102, "permission denied".to_string()))
}

#[test]
fn custom_error_code_is_public_and_preserved_on_the_wire() {
    let router = PluginRouter::new().method("protected", permission_denied);

    let error = router
        .call_json("protected", serde_json::json!({}))
        .expect_err("the custom error should be returned");
    assert_eq!(error.code, 1102);

    let raw = router.handle_raw("protected {}");
    let value: serde_json::Value = serde_json::from_str(raw.as_str()).unwrap();
    assert_eq!(
        value,
        serde_json::json!({
            "ok": false,
            "code": 1102,
            "message": "permission denied"
        })
    );
}
