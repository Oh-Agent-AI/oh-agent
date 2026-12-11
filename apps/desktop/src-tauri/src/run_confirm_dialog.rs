//! 正式 Run 的原生确认框（RUN-01 SPEC §5.2 步 3；F17 / F18，Linux 真机验收）。
//!
//! macOS / Windows 继续用 rfd（原生 NSAlert / TaskDialog，set_parent 生效）。
//! Linux 上 rfd 0.15 的 xdg-portal 后端把消息框交给外部 `zenity` 进程：
//! - F17：没装 zenity 时 rfd 只记一条 error 并返回 Cancel，调用方把它当成 No，
//!   用户看到的是「点了启动什么都没发生」；
//! - F18：zenity 进程忽略 set_parent，对话框可能落在最大化工作台后面，30 s
//!   启动期限悄悄过期。
//!
//! 因此 Linux 改用进程内 GTK `MessageDialog`：transient-for City 所在窗口、
//! modal、present 到前台，不依赖任何外部程序；期限到时由宿主关闭对话框并报
//! `game_launch_expired`，宿主拿不到 GTK 窗口时报 `game_confirm_unavailable`，
//! 绝不把“没弹出来”当成用户拒绝。

/// 确认框的结果。只有 `Yes` 能继续启动。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RunConfirmOutcome {
    Yes,
    No,
    /// 期限内没有作答，宿主已关闭对话框。
    TimedOut,
    /// 无法显示确认框（后端缺失或窗口不可用）——不是用户拒绝。
    Unavailable,
    /// 用户没作答就把对话框关掉（窗口 × / Esc → GTK DeleteEvent），或对话框随父窗口
    /// 销毁、通道断开。与 No 一样不启动，但日志里区分「拒绝」与「关掉」。
    Closed,
}

impl RunConfirmOutcome {
    /// F25：写入 app.log 的决策标签（authorized/declined/expired/unavailable/closed）。
    pub(crate) fn decision_label(self) -> &'static str {
        match self {
            Self::Yes => "authorized",
            Self::No => "declined",
            Self::TimedOut => "expired",
            Self::Unavailable => "unavailable",
            Self::Closed => "closed",
        }
    }

    /// 映射到 launch 的原因码；Yes 返回 Ok。
    pub(crate) fn into_result(self) -> Result<(), &'static str> {
        match self {
            Self::Yes => Ok(()),
            Self::No | Self::Closed => Err("game_run_authorization_required"),
            Self::TimedOut => Err("game_launch_expired"),
            Self::Unavailable => Err("game_confirm_unavailable"),
        }
    }
}

/// 显示确认框并等待作答，最长等到 `remaining_ms`（之后视为过期）。
#[cfg(target_os = "linux")]
pub(crate) async fn confirm(window: &tauri::Window, title: &str, description: &str, remaining_ms: u64) -> RunConfirmOutcome {
    use std::cell::RefCell;
    use std::rc::Rc;
    let (sender, receiver) = tokio::sync::oneshot::channel::<RunConfirmOutcome>();
    let target = window.clone();
    let title = title.to_owned();
    let description = description.to_owned();
    let scheduled = window.run_on_main_thread(move || {
        use gtk::prelude::*;
        let sender = Rc::new(RefCell::new(Some(sender)));
        let reply = {
            let sender = Rc::clone(&sender);
            move |outcome: RunConfirmOutcome| { if let Some(sender) = sender.borrow_mut().take() { let _ = sender.send(outcome); } }
        };
        let Ok(parent) = target.gtk_window() else { reply(RunConfirmOutcome::Unavailable); return; };
        let dialog = gtk::MessageDialog::new(Some(&parent), gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT,
            gtk::MessageType::Question, gtk::ButtonsType::YesNo, &title);
        dialog.set_title(&title);
        dialog.set_secondary_text(Some(&description));
        dialog.set_default_response(gtk::ResponseType::No);
        dialog.set_position(gtk::WindowPosition::CenterOnParent);
        dialog.set_keep_above(true);
        {
            let reply = reply.clone();
            dialog.connect_response(move |dialog, response| {
                reply(outcome_for_response(response));
                dialog.close();
            });
        }
        {
            // 对话框被销毁而尚未作答（父窗口销毁等）：Closed。已作答/已过期时 reply 已取走，no-op。
            let reply = reply.clone();
            dialog.connect_destroy(move |_| reply(RunConfirmOutcome::Closed));
        }
        {
            let dialog = dialog.clone();
            let reply = reply.clone();
            gtk::glib::timeout_add_local_once(std::time::Duration::from_millis(remaining_ms), move || {
                reply(RunConfirmOutcome::TimedOut);
                dialog.close();
            });
        }
        dialog.show_all();
        dialog.present();
    });
    if scheduled.is_err() { return RunConfirmOutcome::Unavailable; }
    // 对话框随父窗口销毁而未作答：按 No 处理（用户关掉了 City）。
    receiver.await.unwrap_or(RunConfirmOutcome::Closed)
}

/// GTK 响应 → 结果：Yes 才启动；No 是明确拒绝；窗口 × / Esc（DeleteEvent）及其他
/// 非按钮响应是「没作答就关掉」= Closed（同样不启动）。
#[cfg(target_os = "linux")]
pub(crate) fn outcome_for_response(response: gtk::ResponseType) -> RunConfirmOutcome {
    match response {
        gtk::ResponseType::Yes => RunConfirmOutcome::Yes,
        gtk::ResponseType::No => RunConfirmOutcome::No,
        _ => RunConfirmOutcome::Closed,
    }
}

/// 非 Linux：rfd 原生消息框（set_parent 生效）。行为保持 1122e4ba 以来的
/// 原样：不在这里强关对话框，作答后由调用方复查期限。
#[cfg(not(target_os = "linux"))]
pub(crate) async fn confirm(window: &tauri::Window, title: &str, description: &str, _remaining_ms: u64) -> RunConfirmOutcome {
    let decision = rfd::AsyncMessageDialog::new()
        .set_parent(window)
        .set_title(title)
        .set_description(description)
        .set_buttons(rfd::MessageButtons::YesNo)
        .show().await;
    if decision == rfd::MessageDialogResult::Yes { RunConfirmOutcome::Yes } else { RunConfirmOutcome::No }
}

/// 确认框里每条权限的人话说明（只描述 Runner 实际提供的能力）。
pub(crate) fn permission_line(permission: &str) -> String {
    let label = match permission {
        "world.read" => "read this City's layout snapshot",
        "roads.read" => "read this City's road graph",
        "input.read" => "read keyboard input while the game window is focused",
        "ui.hud" => "show a HUD inside the game window",
        "entities.write.owned" => "create, move and remove the game's own objects in its run window (not City buildings or saved data)",
        "camera.control" => "move the game window's camera to follow the game's own objects",
        "terrain.sample" => "read the terrain height at a position in the City",
        "navigation.query" => "read which road surfaces in this City a vehicle may drive on",
        _ => return permission.to_owned(),
    };
    format!("{permission} — {label}")
}

#[cfg(test)]
mod tests {
    use super::RunConfirmOutcome;

    #[cfg(target_os = "linux")]
    #[test]
    fn gtk_dismissal_is_closed_not_declined() {
        use super::outcome_for_response;
        assert_eq!(outcome_for_response(gtk::ResponseType::Yes), RunConfirmOutcome::Yes);
        assert_eq!(outcome_for_response(gtk::ResponseType::No), RunConfirmOutcome::No);
        assert_eq!(outcome_for_response(gtk::ResponseType::DeleteEvent), RunConfirmOutcome::Closed);
        assert_eq!(outcome_for_response(gtk::ResponseType::Cancel), RunConfirmOutcome::Closed);
        assert_eq!(RunConfirmOutcome::Closed.decision_label(), "closed");
    }

    #[test]
    fn only_yes_launches_and_a_missing_dialog_is_not_a_refusal() {
        assert_eq!(RunConfirmOutcome::Yes.into_result(), Ok(()));
        assert_eq!(RunConfirmOutcome::No.into_result(), Err("game_run_authorization_required"));
        assert_eq!(RunConfirmOutcome::Closed.into_result(), Err("game_run_authorization_required"));
        assert_eq!(RunConfirmOutcome::TimedOut.into_result(), Err("game_launch_expired"));
        assert_eq!(RunConfirmOutcome::Unavailable.into_result(), Err("game_confirm_unavailable"));
    }

    #[test]
    fn decision_labels_cover_every_confirm_outcome() {
        assert_eq!(RunConfirmOutcome::Yes.decision_label(), "authorized");
        assert_eq!(RunConfirmOutcome::No.decision_label(), "declined");
        assert_eq!(RunConfirmOutcome::TimedOut.decision_label(), "expired");
        assert_eq!(RunConfirmOutcome::Unavailable.decision_label(), "unavailable");
        assert_eq!(RunConfirmOutcome::Closed.decision_label(), "closed");
    }

    #[test]
    fn permission_lines_explain_the_owned_entity_scope() {
        assert!(super::permission_line("entities.write.owned").contains("own objects"));
        assert!(super::permission_line("entities.write.owned").contains("not City buildings"));
        assert_eq!(super::permission_line("storage.game"), "storage.game");
    }

    /// RUN-03 W3-C：navigation.query 放行后必须有人话说明（§5.6）；terrain.sample
    /// 的文案必须是通用表述——Flight 专属的 "under the flight path" 已改（F3-37）。
    #[test]
    fn navigation_permission_has_a_plain_language_line() {
        let line = super::permission_line("navigation.query");
        assert!(line.starts_with("navigation.query — "), "{line}");
        assert!(line.contains("road surface"), "{line}");
        let terrain = super::permission_line("terrain.sample");
        assert!(terrain.contains("terrain height"), "{terrain}");
        assert!(!terrain.contains("flight path"), "{terrain}");
    }

    /// F17 回归：Linux 不得再走 rfd → zenity（缺 zenity 时会被静默当成 No）。
    #[test]
    fn linux_confirm_does_not_shell_out_to_zenity() {
        let source = include_str!("run_confirm_dialog.rs");
        let linux = source.split("#[cfg(not(target_os = \"linux\"))]").next().unwrap();
        let body = linux.split("pub(crate) async fn confirm").nth(1).unwrap();
        assert!(body.contains("gtk::MessageDialog::new(Some(&parent)"), "Linux dialog must be transient for the City window");
        assert!(!body.contains("rfd::"), "Linux must not use the rfd zenity backend");
    }
}
