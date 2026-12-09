//! 仅验收用的开关（RUN-02A (a) 对照）：环境变量 `OH_AGENT_ACCEPTANCE=1` 打开，默认关闭。
//! 打开时 Host 在 City 插件窗口与 Runner 窗口的 initialization script 里写入
//! `window.__OH_AGENT_ACCEPTANCE__ = true`；City 插件窗口额外带上最近更新的未归档
//! City 的已提交 Scene Overlay 与 seed/profile，供主 City（非 playtest）渲染同一份
//! overlay 并与 Runner 对照。关闭时不写任何东西，页面行为与之前完全一致。
//! 只读，不落盘，不新增 IPC 方法。

use serde_json::{json, Value};

const ACCEPTANCE_ENV: &str = "OH_AGENT_ACCEPTANCE";

pub(crate) fn parse_acceptance_flag(raw: Option<&str>) -> bool {
    matches!(raw.map(str::trim), Some("1"))
}

pub(crate) fn acceptance_enabled() -> bool {
    static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ENABLED.get_or_init(|| {
        let enabled = parse_acceptance_flag(std::env::var(ACCEPTANCE_ENV).ok().as_deref());
        if enabled {
            agent_vitals_runtime::logging::log_warn("acceptance", "acceptance hook enabled: OH_AGENT_ACCEPTANCE=1 (overlay compare view)");
        }
        enabled
    })
}

/// 最近更新的未归档 City 的已提交 overlay（当前 revision）。
fn latest_city_scene(home: &std::path::Path) -> Result<Value, &'static str> {
    let list = crate::city_game_install::player_city_list(home, &json!({ "limit": 50 }))?;
    let city = list["cities"].as_array().into_iter().flatten()
        .find(|row| row["archived"] != true)
        .ok_or("creator_city_not_found")?;
    let city_id = city["cityId"].as_str().ok_or("creator_store_corrupt")?;
    let document = crate::creator_cities::read_city(home, city_id)?;
    let revision = document.get("revision").and_then(Value::as_u64).ok_or("creator_store_corrupt")?;
    let scene = crate::creator_city_scene_overlay::read_city_scene(home, city_id, Some(revision))?;
    Ok(json!({
        "cityId": city_id,
        "revision": revision,
        "seed": document.get("seed").cloned().unwrap_or(Value::Null),
        "profile": document.get("profile").cloned().unwrap_or(Value::Null),
        "sceneOverlay": scene.get("sceneOverlay").cloned().unwrap_or(Value::Null),
    }))
}

fn js_literal(value: &Value) -> String {
    // `<` 转义，防止内容里的 `</script>` 之类提前结束脚本。
    serde_json::to_string(value).unwrap_or_else(|_| "null".into()).replace('<', "\\u003c")
}

/// 追加到窗口 initialization script 的片段；开关关闭时为空串。
pub(crate) fn acceptance_init_script(include_city_scene: bool) -> String {
    if !acceptance_enabled() { return String::new(); }
    let mut script = String::from("window.__OH_AGENT_ACCEPTANCE__ = true;");
    if include_city_scene {
        let payload = latest_city_scene(&crate::overview::data_home()).unwrap_or(Value::Null);
        script.push_str(&format!("window.__OH_AGENT_ACCEPTANCE_CITY__ = {};", js_literal(&payload)));
    }
    script
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acceptance_flag_is_off_unless_exactly_one() {
        assert!(!parse_acceptance_flag(None));
        assert!(!parse_acceptance_flag(Some("")));
        assert!(!parse_acceptance_flag(Some("0")));
        assert!(!parse_acceptance_flag(Some("true")));
        assert!(!parse_acceptance_flag(Some("yes")));
        assert!(parse_acceptance_flag(Some("1")));
        assert!(parse_acceptance_flag(Some(" 1 ")));
    }

    #[test]
    fn js_literal_escapes_script_terminators() {
        let literal = js_literal(&json!({"x": "</script>"}));
        assert!(!literal.contains("</script>"));
        assert!(literal.contains("\\u003c/script>"));
    }
}
