use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;
use crate::creator_store::{database, digest, new_id, now_ms};
use crate::story_store::{commit_story, legacy_story_scope, story_state, StoryClockAuthorityV1, StoryCommitCommandV1, StoryForkScopeV1, StoryStateScopeV1};

pub(crate) const RUN_TTL_MS: u64 = 30 * 60 * 1_000;

pub(crate) fn migrate(db: &Connection) -> Result<(), &'static str> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS city_clocks (
        city_id TEXT PRIMARY KEY, clock_id TEXT NOT NULL UNIQUE,
        simulation_utc_ms INTEGER NOT NULL, observed_utc_ms INTEGER NOT NULL,
        tick INTEGER NOT NULL, clock_revision TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS city_preview_clocks (
        preview_id TEXT PRIMARY KEY, city_id TEXT NOT NULL, clock_id TEXT NOT NULL UNIQUE,
        simulation_utc_ms INTEGER NOT NULL, observed_utc_ms INTEGER NOT NULL,
        tick INTEGER NOT NULL, clock_revision TEXT NOT NULL, base_clock_revision TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS city_players (
        profile_key TEXT PRIMARY KEY, player_id TEXT NOT NULL UNIQUE, created_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS city_game_runs (
        run_id TEXT PRIMARY KEY, city_instance_id TEXT NOT NULL, city_id TEXT NOT NULL,
        game_id TEXT NOT NULL, player_id TEXT NOT NULL, build_id TEXT, installation_id TEXT,
        status TEXT NOT NULL, active_slot TEXT UNIQUE, created_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL, finished_at_ms INTEGER, city_revision INTEGER,
        content_digest TEXT, stop_reason TEXT
    );
    CREATE TABLE IF NOT EXISTS city_game_story_bindings (
        run_id TEXT PRIMARY KEY, story_id TEXT NOT NULL, story_run_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS city_story_playtest_completions (
        run_id TEXT PRIMARY KEY, action TEXT NOT NULL, result_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS city_game_run_outcomes (
        run_id TEXT PRIMARY KEY, outcome TEXT NOT NULL, result TEXT NOT NULL,
        reason TEXT NOT NULL, recorded_at_ms INTEGER NOT NULL, terminal TEXT
    );").map_err(|_| "creator_store_unavailable")?;
    if !has_run_column(db, "installation_id")? || !has_run_column(db, "city_revision")? || !has_run_column(db, "scene_digest")?
        || !has_run_column(db, "content_digest")? || !has_run_column(db, "stop_reason")? {
        let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
            .map_err(|_| "creator_store_unavailable")?;
        if !has_run_column(&tx, "installation_id")? {
            tx.execute("ALTER TABLE city_game_runs ADD COLUMN installation_id TEXT", []).map_err(|_| "creator_store_unavailable")?;
        }
        if !has_run_column(&tx, "city_revision")? {
            tx.execute("ALTER TABLE city_game_runs ADD COLUMN city_revision INTEGER", []).map_err(|_| "creator_store_unavailable")?;
        }
        if !has_run_column(&tx, "scene_digest")? {
            tx.execute("ALTER TABLE city_game_runs ADD COLUMN scene_digest TEXT", []).map_err(|_| "creator_store_unavailable")?;
        }
        if !has_run_column(&tx, "content_digest")? {
            tx.execute("ALTER TABLE city_game_runs ADD COLUMN content_digest TEXT", []).map_err(|_| "creator_store_unavailable")?;
        }
        if !has_run_column(&tx, "stop_reason")? {
            tx.execute("ALTER TABLE city_game_runs ADD COLUMN stop_reason TEXT", []).map_err(|_| "creator_store_unavailable")?;
        }
        tx.commit().map_err(|_| "creator_store_unavailable")?;
    }
    // 终态列（RUN-02 Closeout P0-3）：四个互斥终态落库到 terminal。既有历史行
    // 的 terminal 保持 NULL——不改写既有行的 outcome / result 语义。
    if !has_outcome_column(db, "terminal")? {
        let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
            .map_err(|_| "creator_store_unavailable")?;
        if !has_outcome_column(&tx, "terminal")? {
            tx.execute("ALTER TABLE city_game_run_outcomes ADD COLUMN terminal TEXT", []).map_err(|_| "creator_store_unavailable")?;
        }
        tx.commit().map_err(|_| "creator_store_unavailable")?;
    }
    // Story Fork 表（RFC §13.1）：与 city_preview_clocks 对称的 Story 侧私有命名空间。
    crate::story_store::migrate_story_forks(db)
}

fn has_run_column(db: &Connection, column: &str) -> Result<bool, &'static str> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('city_game_runs') WHERE name=?1)",
        [column], |row| row.get(0)).map_err(|_| "creator_store_unavailable")
}

fn has_outcome_column(db: &Connection, column: &str) -> Result<bool, &'static str> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('city_game_run_outcomes') WHERE name=?1)",
        [column], |row| row.get(0)).map_err(|_| "creator_store_unavailable")
}

pub(crate) fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 128 && value.starts_with(|c: char| c.is_ascii_alphanumeric())
        && value.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '.' | '_' | '-'))
}

fn required<'a>(payload: &'a Value, key: &str) -> Result<&'a str, &'static str> {
    payload.get(key).and_then(Value::as_str).filter(|value| valid_id(value)).ok_or("game_argument_invalid")
}

fn expire_runs(db: &Connection, now: u64) -> Result<(), &'static str> {
    db.execute("UPDATE city_game_runs SET status='expired',active_slot=NULL,finished_at_ms=?1 WHERE active_slot IS NOT NULL AND expires_at_ms<=?1", [now])
        .map_err(|_| "creator_store_unavailable")?;
    Ok(())
}

pub(crate) fn read_clock_at(home: &Path, city_id: &str, now: u64) -> Result<Value, &'static str> {
    if !valid_id(city_id) { return Err("game_argument_invalid"); }
    let db = database(home)?;
    migrate(&db)?;
    let row = db.query_row("SELECT clock_id,simulation_utc_ms,observed_utc_ms,tick,clock_revision FROM city_clocks WHERE city_id=?1", [city_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, u64>(1)?, row.get::<_, u64>(2)?, row.get::<_, u64>(3)?, row.get::<_, String>(4)?)))
        .optional().map_err(|_| "creator_store_unavailable")?;
    let (clock_id, mut simulation, observed, mut tick, revision) = match row {
        Some(row) => row,
        None => {
            let clock_id = new_id("city-clock")?;
            let revision = digest(&format!("{clock_id}:realtime:1"));
            let tick = 1 + now / 250;
            db.execute("INSERT INTO city_clocks(city_id,clock_id,simulation_utc_ms,observed_utc_ms,tick,clock_revision) VALUES (?1,?2,?3,?3,?4,?5)",
                params![city_id,clock_id,now,tick,revision]).map_err(|_| "creator_store_unavailable")?;
            (clock_id, now, now, tick, revision)
        }
    };
    let uncertain = now < observed;
    if !uncertain {
        simulation = simulation.saturating_add(now - observed);
        tick = tick.max(1 + simulation / 250);
        db.execute("UPDATE city_clocks SET simulation_utc_ms=?2,observed_utc_ms=?3,tick=?4 WHERE city_id=?1",
            params![city_id,simulation,now,tick]).map_err(|_| "creator_store_unavailable")?;
    }
    let mut snapshot = json!({"schemaVersion":1,"cityId":city_id,"clockId":clock_id,"simulationUtcMs":simulation,
        "timeZoneId":"UTC","mode":"realtime","timeScale":1,"tick":tick,"clockRevision":revision});
    if uncertain { snapshot["uncertainty"] = json!("clock_uncertain"); }
    Ok(snapshot)
}

pub(crate) fn read_clock(home: &Path, payload: &Value) -> Result<Value, &'static str> {
    read_clock_at(home, required(payload, "cityId")?, now_ms())
}

fn clock_snapshot(city_id: &str, clock_id: &str, simulation: u64, tick: u64, revision: &str, uncertain: bool) -> Value {
    let mut snapshot = json!({"schemaVersion":1,"cityId":city_id,"clockId":clock_id,"simulationUtcMs":simulation,
        "timeZoneId":"UTC","mode":"realtime","timeScale":1,"tick":tick,"clockRevision":revision});
    if uncertain { snapshot["uncertainty"] = json!("clock_uncertain"); }
    snapshot
}

/// Preview Clock Fork（隔离 Spec §7.3）：每个 Preview 从源 Clock 派生一份私有时间。
/// 派生只读取正式 Clock 的当前值，不推进它；之后的每次推进只写
/// `city_preview_clocks`，正式 `city_clocks` 不被任何 Preview 读路径触碰。
pub(crate) fn read_preview_clock_at(home: &Path, preview_id: &str, city_id: &str, now: u64) -> Result<Value, &'static str> {
    if !crate::creator_code_game::valid_preview_id(preview_id) || !valid_id(city_id) { return Err("game_argument_invalid"); }
    let db = database(home)?;
    migrate(&db)?;
    let row = db.query_row("SELECT clock_id,simulation_utc_ms,observed_utc_ms,tick,clock_revision FROM city_preview_clocks WHERE preview_id=?1", [preview_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, u64>(1)?, row.get::<_, u64>(2)?, row.get::<_, u64>(3)?, row.get::<_, String>(4)?)))
        .optional().map_err(|_| "creator_store_unavailable")?;
    let (clock_id, simulation, tick, revision) = match row {
        Some(row) => {
            if now < row.2 { return Ok(clock_snapshot(city_id, &row.0, row.1, row.3, &row.4, true)); }
            let simulation = row.1.saturating_add(now - row.2);
            let tick = row.3.max(1 + simulation / 250);
            db.execute("UPDATE city_preview_clocks SET simulation_utc_ms=?2,observed_utc_ms=?3,tick=?4 WHERE preview_id=?1",
                params![preview_id,simulation,now,tick]).map_err(|_| "creator_store_unavailable")?;
            (row.0, simulation, tick, row.4)
        }
        None => {
            let formal = db.query_row("SELECT simulation_utc_ms,tick,clock_revision FROM city_clocks WHERE city_id=?1", [city_id],
                |row| Ok((row.get::<_, u64>(0)?, row.get::<_, u64>(1)?, row.get::<_, String>(2)?))).optional().map_err(|_| "creator_store_unavailable")?;
            let clock_id = new_id("preview-clock")?;
            let (simulation, tick) = match formal { Some((base, base_tick, _)) => (base, base_tick), None => (now, 1 + now / 250) };
            let revision = digest(&format!("{clock_id}:preview:1"));
            db.execute("INSERT INTO city_preview_clocks(preview_id,city_id,clock_id,simulation_utc_ms,observed_utc_ms,tick,clock_revision,base_clock_revision)
                VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                params![preview_id,city_id,clock_id,simulation,now,tick,revision,
                    formal.as_ref().map(|(_,_,revision)| revision.as_str()).unwrap_or("none")])
                .map_err(|error| if matches!(error, rusqlite::Error::SqliteFailure(_, _)) { "game_activity_busy" } else { "creator_store_unavailable" })?;
            (clock_id, simulation, tick, revision)
        }
    };
    Ok(clock_snapshot(city_id, &clock_id, simulation, tick, &revision, false))
}

pub(crate) fn read_preview_clock(home: &Path, preview_id: &str, payload: &Value) -> Result<Value, &'static str> {
    read_preview_clock_at(home, preview_id, required(payload, "cityId")?, now_ms())
}

/// Preview 终态（finished/error）与目录回收时调用；失败静默——幂等清理，
/// 残留行只占主键空间，不影响正式 Clock。
pub(crate) fn forget_preview_clock(home: &Path, preview_id: &str) {
    if !crate::creator_code_game::valid_preview_id(preview_id) { return; }
    if let Ok(db) = database(home) {
        let _ = db.execute("DELETE FROM city_preview_clocks WHERE preview_id=?1", [preview_id]);
    }
}

/// Story Preview Fork（RFC §13.1 / 隔离 Spec §7.3）：与 Clock Fork 对称的 Story
/// 侧私有命名空间，forkId = previewId。首次读以 scope 的正式 story_states 行派生
/// 基线快照（copy-on-read），之后只读 Fork 行——正式侧推进不进入 Fork，Fork 也
/// 永不回写正式行。预览请求的 source 现阶段不带 Story 上下文，scope 由 Run 自身
/// 的 preview 玩家 + 合成 Story 身份构成，基线因此恒为 "0" 空基线；Story 上下文
/// 注入是 PR 后续（RFC §13 第 3 条：PR-4 前保持失败关闭）。
pub(crate) fn read_story_fork(home: &Path, preview_id: &str, scope: &StoryForkScopeV1) -> Result<Value, &'static str> {
    if !crate::creator_code_game::valid_preview_id(preview_id) { return Err("game_argument_invalid"); }
    for id in [&scope.player_id, &scope.city_id, &scope.story_id, &scope.story_run_id] {
        if !valid_id(id) { return Err("game_argument_invalid"); }
    }
    match crate::story_store::story_fork(home, preview_id)? {
        // 已有 Fork 行：绑定 scope 一致才可读；崩溃残留的旧 Run Fork 失败关闭，
        // 不把旧快照泄漏给新 Run，也不静默替换重派生。
        Some(row) if row.0 == scope.player_id && row.1 == scope.city_id
            && row.2 == scope.story_id && row.3 == scope.story_run_id => Ok(row.4),
        Some(_) => Err("game_run_mismatch"),
        None => crate::story_store::seed_story_fork(home, preview_id, scope),
    }
}

/// Preview 域 `city.story.read` 的入口：payload.runId 必须绑定本 Preview 窗口的
/// 活跃 Run（防串窗），且必须是 Preview Run——正式 Run 的玩家 scope 不进入 Fork。
pub(crate) fn read_preview_story(home: &Path, preview_id: &str, payload: &Value) -> Result<Value, &'static str> {
    if !crate::creator_code_game::valid_preview_id(preview_id) { return Err("game_argument_invalid"); }
    let run_id = required(payload, "runId")?;
    let db = database(home)?;
    migrate(&db)?;
    let (city_id, game_id, player_id) = active_run(&db, preview_id, run_id, now_ms())?;
    // 只有 start_preview_run 生成 preview-player- 前缀；正式 Run 绑到 preview
    // 实例名属异常路径，失败关闭（基线不得来自正式玩家 scope）。
    if !player_id.starts_with("preview-player-") { return Err("game_run_mismatch"); }
    let (story_id, story_run_id) = legacy_story_scope(&game_id);
    read_story_fork(home, preview_id, &StoryForkScopeV1 { player_id, city_id, story_id, story_run_id })
}

/// Preview 终态（finished/error）、Run 停止与目录回收时调用；失败静默——幂等
/// 清理，残留行只占主键空间，不参与任何正式读路径（与 forget_preview_clock 同型）。
pub(crate) fn forget_story_fork(home: &Path, preview_id: &str) {
    if !crate::creator_code_game::valid_preview_id(preview_id) { return; }
    if let Ok(db) = database(home) {
        let _ = db.execute("DELETE FROM story_preview_forks WHERE preview_id=?1", [preview_id]);
    }
}

fn local_player(db: &Connection, now: u64) -> Result<String, &'static str> {
    // N3（主体统一）：City Runtime 的本地玩家收敛到 Story Registry 的稳定本地
    // 主体（LOCAL_CREATOR_OWNER）——story run（owner 钉定）与 city game run 必须
    // 共享同一 player 身份，提交边界的显式 Story Run 绑定才能成立（HB-08）。
    // 既有行迁移到稳定主体：历史 run 行保留行内 player_id，寻址不受影响。
    let player_id = crate::creator_projects::LOCAL_CREATOR_OWNER.to_string();
    db.execute("INSERT INTO city_players(profile_key,player_id,created_at_ms) VALUES ('local',?1,?2)
        ON CONFLICT(profile_key) DO UPDATE SET player_id=excluded.player_id",
        params![player_id,now as i64])
        .map_err(|_| "creator_store_unavailable")?;
    Ok(player_id)
}

pub(crate) fn start_run(home: &Path, city_instance: &str, payload: &Value) -> Result<Value, &'static str> {
    start_run_at(home, city_instance, payload, now_ms())
}

fn start_run_at(home: &Path, city_instance: &str, payload: &Value, now: u64) -> Result<Value, &'static str> {
    start_scoped_run_at(home, city_instance, payload, now, None, None)
}

pub(crate) fn start_preview_run(home: &Path, preview_id: &str, payload: &Value) -> Result<Value, &'static str> {
    let player_id = new_id("preview-player-")?;
    start_scoped_run_at(home, preview_id, payload, now_ms(), Some(player_id), None)
}

const INSTALLED_RUN_PREPARE_TTL_MS: u64 = 30_000;

struct InstalledRunBinding {
    installation_id: String,
    city_id: String,
    game_id: String,
    build_id: String,
    city_revision: u64,
    installation_updated_at_ms: u64,
    entry: InstalledRunEntry,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct InstalledRunEntry {
    pub(crate) id: String,
    pub(crate) export: String,
    pub(crate) presentation: String,
}

pub(crate) fn installed_run_entry(manifest: &Value, id: &str, presentation: &str) -> Result<InstalledRunEntry, &'static str> {
    if manifest["schemaVersion"].as_u64() != Some(2) || id.len() > 64 || !valid_id(id)
        || id.bytes().any(|byte| byte.is_ascii_uppercase() || byte == b':') { return Err("game_entry_invalid"); }
    let entries = manifest["entries"].as_array().ok_or("game_manifest_invalid")?;
    let mut matched = entries.iter().filter(|entry| entry["id"].as_str() == Some(id));
    let entry = matched.next().ok_or("game_entry_invalid")?;
    if matched.next().is_some() { return Err("game_manifest_invalid"); }
    let export = entry["export"].as_str().filter(|name| {
        let mut bytes = name.bytes();
        bytes.next().is_some_and(|first| first.is_ascii_alphabetic() || matches!(first, b'_' | b'$'))
            && bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'$'))
    }).ok_or("game_manifest_invalid")?;
    let preview_id = |id: &str| id.rsplit(['-', '_', '.']).next().is_some_and(|segment| segment.eq_ignore_ascii_case("preview"));
    if preview_id(id) || entries.iter().any(|candidate| candidate["export"].as_str() == Some(export)
        && candidate["id"].as_str().is_some_and(preview_id)) { return Err("game_entry_preview_only"); }
    let supports_mode = |modes: &Value| modes.as_array().is_some_and(|values| values.iter().any(|value| value.as_str() == Some(presentation)));
    if !supports_mode(&entry["presentation"]) || !supports_mode(&manifest["presentation"]["supported"]) {
        return Err("game_presentation_unsupported");
    }
    Ok(InstalledRunEntry { id: id.to_owned(), export: export.to_owned(), presentation: presentation.to_owned() })
}

/// Held by the Host while it prepares a runner. The manifest, bundle and
/// assets are the exact bytes checked against the installation's build ID.
pub(crate) struct PreparedInstalledRun {
    binding: InstalledRunBinding,
    home: std::path::PathBuf,
    city_instance: String,
    deadline_ms: u64,
    sealed: crate::creator_code_game::SealedBuild,
}

/// Owns the one-shot preparation and the exact permissions approved for it.
pub(crate) struct ApprovedInstalledRun {
    prepared: PreparedInstalledRun,
    permissions: Vec<String>,
}

/// The activated run retains the exact verified bytes; a runner must consume
/// this snapshot rather than reopening the mutable build directory.
pub(crate) struct ActivatedInstalledRun {
    run: Value,
    grant: Option<Value>,
    sealed: crate::creator_code_game::SealedBuild,
    home: std::path::PathBuf,
    city_instance: String,
    closed: bool,
}

impl std::fmt::Debug for ActivatedInstalledRun {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ActivatedInstalledRun").field("content_digest", &self.sealed.content_digest).finish_non_exhaustive()
    }
}

impl ActivatedInstalledRun {
    pub(crate) fn run(&self) -> &Value { &self.run }
    /// 只读 manifest：Runner 窗口 claim 时需要原始清单。字节仍只能经 read_chunk。
    pub(crate) fn manifest(&self) -> &Value { &self.sealed.manifest }
    /// Run 绑定的 City 实例（发起启动的 webview label）。
    pub(crate) fn city_instance(&self) -> &str { &self.city_instance }
    /// One-shot handoff to a runner authenticated by the caller.
    pub(crate) fn take_grant(&mut self, city_instance: &str, run_id: &str, now: u64) -> Result<Value, &'static str> {
        let mut db = database(&self.home)?;
        let tx = db.transaction().map_err(|_| "creator_store_unavailable")?;
        self.check_active_binding(&tx, city_instance, run_id, now)?;
        tx.commit().map_err(|_| "creator_store_unavailable")?;
        self.grant.take().ok_or("game_run_authorization_required")
    }

    /// Internal reader for the Host that owns this handle. The caller must
    /// authenticate the isolated runner before handing it any returned bytes.
    pub(crate) fn read_chunk(&self, city_instance: &str, run_id: &str, path: &str, offset: u64, now: u64) -> Result<Value, &'static str> {
        let mut db = database(&self.home)?;
        let tx = db.transaction().map_err(|_| "creator_store_unavailable")?;
        self.check_active_binding(&tx, city_instance, run_id, now)?;
        let chunk = crate::creator_code_game::read_snapshot_chunk(&self.sealed.bundle, &self.sealed.assets, path, offset)?;
        tx.commit().map_err(|_| "creator_store_unavailable")?;
        Ok(chunk)
    }

    fn check_active_binding(&self, db: &Connection, city_instance: &str, run_id: &str, now: u64) -> Result<(), &'static str> {
        if self.city_instance != city_instance || self.run["runId"].as_str() != Some(run_id) {
            return Err("game_run_mismatch");
        }
        if self.closed { return Err("game_run_cancelled"); }
        let identity = active_installed_run(db, city_instance, run_id, now)?;
        if self.run["installationId"].as_str() != Some(identity.installation_id.as_str())
            || self.run["cityId"].as_str() != Some(identity.city_id.as_str())
            || self.run["cityRevision"].as_u64() != Some(identity.city_revision)
            || self.run["gameId"].as_str() != Some(identity.game_id.as_str())
            || self.run["buildId"].as_str() != Some(identity.build_id.as_str())
            || self.run["playerScope"]["playerId"].as_str() != Some(identity.player_id.as_str()) {
            return Err("game_run_mismatch");
        }
        Ok(())
    }

    /// Explicit stop reports durable errors and may be retried.
    ///
    /// Runner 自己请求的停止（city.game.run.stop）不是取消：它的终态由随后交出的
    /// 结算行决定，所以按 RunnerStop 走——不写 cancelled 终态。
    pub(crate) fn stop(&mut self) -> Result<Value, &'static str> {
        self.stop_with(RunStopReason::RunnerStop)
    }

    fn stop_with(&mut self, reason: RunStopReason) -> Result<Value, &'static str> {
        let run_id = self.run["runId"].as_str().ok_or("game_run_mismatch")?;
        let result = stop_run_with(&self.home, &self.city_instance, &json!({"runId":run_id}), reason)?;
        self.closed = true;
        Ok(result)
    }
}

impl Drop for ActivatedInstalledRun {
    fn drop(&mut self) {
        // 宿主终止（窗口关闭 / 城市回收 / 清扫）→ 终态记 cancelled（授权撤销则 revoked），
        // 绝不记成 win/loss。
        if !self.closed { let _ = self.stop_with(RunStopReason::HostStop); }
    }
}

/// P1-a：两类日志分开。`decision launch` 只记用户在原生确认框里的选择
/// （authorized / declined / expired / closed / unavailable，每次弹框恰好一条）；
/// `result launch` 记这次启动的最终结果（started / rejected + 原因码）。所以
/// 「用户点了 Yes、但窗口已关或已过期」表现为 decision=authorized +
/// result=rejected reason=...，不会再出现同一授权既 authorized 又 expired 的
/// 两条 decision。
pub(crate) fn launch_decision_line(installation: &str, game: &str, city: &str, decision: &str) -> String {
    format!("decision launch installation={installation} game={game} city={city} decision={decision}")
}

pub(crate) fn launch_result_line(installation: &str, game: &str, city: &str, result: &str, reason: &str, run: Option<&str>) -> String {
    let run = run.map(|run| format!(" run={run}")).unwrap_or_default();
    format!("result launch installation={installation} game={game} city={city} result={result} reason={reason}{run}")
}

fn log_launch_decision(binding: &InstalledRunBinding, decision: &str) {
    log_city_run(launch_decision_line(&binding.installation_id, &binding.game_id, &binding.city_id, decision));
}

fn log_launch_rejected(binding: &InstalledRunBinding, reason: &str) {
    log_city_run(launch_result_line(&binding.installation_id, &binding.game_id, &binding.city_id, "rejected", reason, None));
}

pub(crate) fn log_city_run(line: String) {
    #[cfg(not(test))]
    agent_vitals_runtime::logging::log_info("city_run", &line);
    #[cfg(test)]
    let _ = line;
}

impl PreparedInstalledRun {
    fn requested_permissions(&self) -> Result<Vec<String>, &'static str> {
        crate::city_game_install::requested_permissions(&self.sealed.manifest)
    }

    /// (installation, game, city)：日志用，确认框之后的启动结果行需要。
    pub(crate) fn log_ids(&self) -> (String, String, String) {
        (self.binding.installation_id.clone(), self.binding.game_id.clone(), self.binding.city_id.clone())
    }

    /// 校验过的 manifest（launch 的权限支持检查在确认框之前读取）。
    pub(crate) fn manifest(&self) -> &Value { &self.sealed.manifest }

    /// Use an OS dialog parented to the authenticated City webview's window.
    /// No runtime request supplies the approval decision or the dialog text.
    pub(crate) async fn confirm_in_city(self, webview: &tauri::Webview) -> Result<ApprovedInstalledRun, &'static str> {
        use tauri::Manager;
        if webview.label() != self.city_instance { return Err("game_run_mismatch"); }
        if now_ms() >= self.deadline_ms {
            log_launch_rejected(&self.binding, "game_launch_expired");
            return Err("game_launch_expired");
        }
        let permissions = self.requested_permissions()?;
        let permission_text = if permissions.is_empty() { "No game permissions requested.".to_owned() }
            else { permissions.iter().map(|permission| crate::run_confirm_dialog::permission_line(permission)).collect::<Vec<_>>().join("\n") };
        let binding = &self.binding;
        let description = format!("Game: {}\nEntry: {} ({})\nCity: {}\nCity revision: {}\nBuild: {}\n\nAllow these permissions for this launch?\n{}",
            binding.game_id, binding.entry.id, binding.entry.presentation, binding.city_id, binding.city_revision, binding.build_id, permission_text);
        let remaining_ms = self.deadline_ms.saturating_sub(now_ms());
        let outcome = crate::run_confirm_dialog::confirm(&webview.window(), "Run installed City game", &description, remaining_ms).await;
        // F25：每轮启动确认只记一条 INFO，便于 A2 用日志证明 Yes/No/过期/关闭。
        log_launch_decision(binding, outcome.decision_label());
        if let Err(code) = outcome.into_result() {
            log_launch_rejected(binding, code);
            return Err(code);
        }
        if webview.app_handle().get_webview(&self.city_instance).is_none() {
            log_launch_rejected(binding, "game_run_mismatch");
            return Err("game_run_mismatch");
        }
        if now_ms() >= self.deadline_ms {
            log_launch_rejected(binding, "game_launch_expired");
            return Err("game_launch_expired");
        }
        Ok(ApprovedInstalledRun { prepared: self, permissions })
    }

    #[cfg(test)]
    pub(crate) fn approve_for_test(self, approved: Option<&[&str]>) -> Result<ApprovedInstalledRun, &'static str> {
        let approved = approved.ok_or("game_run_authorization_required")?;
        let requested = self.requested_permissions()?;
        if approved.len() != requested.len() || requested.iter().any(|permission| !approved.contains(&permission.as_str())) {
            return Err("game_run_authorization_required");
        }
        Ok(ApprovedInstalledRun { prepared: self, permissions: requested })
    }
}

impl ApprovedInstalledRun {
    pub(crate) fn snapshot(&self) -> (&crate::creator_code_game::SealedBuild, &InstalledRunEntry) {
        (&self.prepared.sealed, &self.prepared.binding.entry)
    }

    /// The trusted runner calls this after setup. Dropping a preparation on
    /// cancellation or setup failure leaves no run row or active slot.
    pub(crate) fn activate(self, city_instance: &str, now: u64) -> Result<ActivatedInstalledRun, &'static str> {
        let Self { prepared, permissions } = self;
        if prepared.city_instance != city_instance { return Err("game_run_mismatch"); }
        if now >= prepared.deadline_ms { return Err("game_launch_expired"); }
        let binding = prepared.binding;
        let request = json!({"cityId":binding.city_id,"gameId":binding.game_id,"buildId":binding.build_id});
        let activation = InstalledActivation { binding: &binding, manifest: &prepared.sealed.manifest, content_digest: &prepared.sealed.content_digest };
        let mut run = start_scoped_run_at(&prepared.home, city_instance, &request, now, None, Some(&activation))?;
        run["cityRevision"] = json!(binding.city_revision);
        run["contentDigest"] = json!(prepared.sealed.content_digest);
        run["entry"] = json!(binding.entry.id);
        run["entryExport"] = json!(binding.entry.export);
        run["presentation"] = json!(binding.entry.presentation);
        let grant = json!({"installationId":binding.installation_id,"runId":run["runId"],"playerScope":run["playerScope"],
            "grantedPermissions":permissions,"status":"active"});
        Ok(ActivatedInstalledRun { run, grant: Some(grant), sealed: prepared.sealed, home: prepared.home, city_instance: prepared.city_instance, closed: false })
    }
}

/// Recheck an installed run's binding before reporting it active. Persist
/// revocation in the same transaction so restoring the old binding cannot
/// reactivate the run or leave its activity slot occupied.
pub(crate) fn read_run(home: &Path, city_instance: &str, payload: &Value) -> Result<Value, &'static str> {
    let run_id = required(payload, "runId")?;
    let mut db = database(home)?;
    migrate(&db)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| "creator_store_unavailable")?;
    let now = now_ms();
    expire_runs(&tx, now)?;
    let (mut status, expires_at, installation_id, mut stop_reason): (String, u64, Option<String>, Option<String>) = tx.query_row(
        "SELECT status,expires_at_ms,installation_id,stop_reason FROM city_game_runs WHERE run_id=?1 AND city_instance_id=?2",
        params![run_id,city_instance], |row| Ok((row.get(0)?,row.get::<_,u64>(1)?,row.get(2)?,row.get(3)?)),
    ).optional().map_err(|_| "creator_store_unavailable")?.ok_or("game_run_not_found")?;
    if status == "active" && installation_id.is_some() {
        match active_installed_run(&tx, city_instance, run_id, now) {
            Ok(_) => {}
            Err("game_run_cancelled" | "creator_city_revision_conflict" | "creator_city_not_found" | "creator_city_already_archived") => {
                tx.execute("UPDATE city_game_runs SET status='stopped',active_slot=NULL,stop_reason='revoked',finished_at_ms=?2 WHERE run_id=?1",
                    params![run_id,now]).map_err(|_| "creator_store_unavailable")?;
                status = "stopped".to_owned();
                stop_reason = Some("revoked".to_owned());
                // 授权撤销 → 终态记 revoked（不是 win/loss）。
                let _ = write_host_terminal_state(&tx, &run_id, true, now);
            }
            Err(error) => return Err(error),
        }
    }
    // 授权撤销（安装被停用 / 卸载）→ 终态记 revoked：撤销不是 win/loss。
    if installation_id.is_some() && installation_revoked(&tx, &run_id)? {
        let _ = write_host_terminal_state(&tx, &run_id, true, now);
    }
    // 终态与终止原因一并回给轮询方（RUN-02 最终审核 P0-03）：前端必须能区分「授权被
    // 撤销」与「Run 已结束」，否则正常通关会被状态轮询误判成撤销。terminal 取自
    // city_game_run_outcomes（首个终态为准）；历史行与尚未结算的 Run 为 null。
    let terminal: Option<String> = tx.query_row("SELECT terminal FROM city_game_run_outcomes WHERE run_id=?1", [run_id],
        |row| row.get::<_, Option<String>>(0)).optional().map_err(|_| "creator_store_unavailable")?.flatten();
    tx.commit().map_err(|_| "creator_store_unavailable")?;
    Ok(json!({"runId":run_id,"status":status,"expiresAtMs":expires_at,
        "installationId":installation_id,"terminal":terminal,"stopReason":stop_reason}))
}

/// No client-readable byte channel until an approved run grant and a
/// run-bound immutable snapshot broker exist. Reopening a build path here
/// would not serve the bytes frozen during preparation.
pub(crate) fn read_run_bytes(_home: &Path, _city_instance: &str, _payload: &Value) -> Result<Value, &'static str> {
    Err("game_run_authorization_required")
}

/// 已安装 Run 的冻结字节只存在于发起进程的内存里（RUN-01 SPEC §5.2 步 3）：
/// 绑定到本 City 实例、状态 active、但不在本进程注册表内的已安装 Run 不可能
/// 再有人服务。崩溃残留会占住 `active_slot` 并与重启后的同名实例撞车，因此在
/// 每次新的准备之前把它们落为 stopped。自由 Run 的残留是既有行为，不动（D-9）。
pub(crate) fn reconcile_orphan_installed_runs(home: &Path, city_instance: &str, live_run_ids: &[String]) -> Result<u64, &'static str> {
    if !valid_id(city_instance) { return Err("game_argument_invalid"); }
    let mut db = database(home)?;
    migrate(&db)?;
    let now = now_ms();
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| "creator_store_unavailable")?;
    let mut sql = "UPDATE city_game_runs SET status='stopped',active_slot=NULL,finished_at_ms=?1
        WHERE city_instance_id=?2 AND status='active' AND installation_id IS NOT NULL".to_owned();
    if !live_run_ids.is_empty() {
        sql.push_str(&format!(" AND run_id NOT IN ({})", vec!["?"; live_run_ids.len()].join(",")));
    }
    let mut bindings: Vec<&dyn rusqlite::ToSql> = vec![&now, &city_instance];
    for run_id in live_run_ids { bindings.push(run_id); }
    let retired = tx.execute(&sql, bindings.as_slice()).map_err(|_| "creator_store_unavailable")?;
    tx.commit().map_err(|_| "creator_store_unavailable")?;
    Ok(retired as u64)
}

/// This internal preparation does not issue a game capability grant. IPC
/// wiring must supply an authorized, isolated runner before calling it.
pub(crate) fn prepare_installed_run(home: &Path, city_instance: &str, payload: &Value, now: u64) -> Result<PreparedInstalledRun, &'static str> {
    let installation_id = required(payload, "installationId")?;
    let city_id = required(payload, "cityId")?;
    let city_revision = payload.get("expectedCityRevision").and_then(Value::as_u64).ok_or("game_argument_invalid")?;
    let entry_id = required(payload, "entry")?;
    let presentation = required(payload, "presentation")?;
    if !matches!(presentation, "overlay" | "exclusive") { return Err("game_presentation_unsupported"); }
    let db = database(home)?;
    let (game_id, build_id, updated_at): (String, String, u64) = db.query_row(
        "SELECT game_id,build_id,updated_at_ms FROM city_game_installations WHERE installation_id=?1 AND city_id=?2 AND status='installed'",
        params![installation_id,city_id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
    ).optional().map_err(|_| "creator_store_unavailable")?.ok_or("city_game_installation_not_found")?;
    if crate::city_game_install::current_city_revision(&db, city_id)? != city_revision { return Err("creator_city_revision_conflict"); }
    if !valid_id(&game_id) { return Err("game_manifest_invalid"); }
    let sealed = crate::creator_code_game::load_sealed_build(home, &build_id).map_err(|_| "game_package_integrity_failed")?;
    if sealed.manifest.get("gameId").and_then(Value::as_str) != Some(game_id.as_str()) { return Err("game_package_integrity_failed"); }
    let entry = installed_run_entry(&sealed.manifest, entry_id, presentation)?;
    let (compatible, _) = crate::city_game_install::compatibility(&db, &sealed.manifest, city_id, city_revision)?;
    if !compatible { return Err("city_game_incompatible"); }
    Ok(PreparedInstalledRun {
        binding: InstalledRunBinding { installation_id: installation_id.to_owned(), city_id: city_id.to_owned(),
            game_id, build_id, city_revision, installation_updated_at_ms: updated_at, entry },
        home: home.to_path_buf(),
        city_instance: city_instance.to_owned(),
        deadline_ms: now.saturating_add(INSTALLED_RUN_PREPARE_TTL_MS),
        sealed,
    })
}

/// 已安装 Run 激活时宿主侧的事实：绑定 + 清单 + 封存内容摘要。内容摘要在 Run 行
/// 创建的同一事务里落库——它是**宿主冻结值**（启动时封存的构建内容摘要），不是
/// 客户端上报值；结算核验拿它当基准。
struct InstalledActivation<'a> {
    binding: &'a InstalledRunBinding,
    manifest: &'a Value,
    content_digest: &'a str,
}

fn start_scoped_run_at(home: &Path, city_instance: &str, payload: &Value, now: u64, preview_player: Option<String>, installed: Option<&InstalledActivation<'_>>) -> Result<Value, &'static str> {
    let city_id = required(payload, "cityId")?;
    let game_id = required(payload, "gameId")?;
    let build_id = payload.get("buildId").and_then(Value::as_str).filter(|value| valid_id(value));
    if payload.get("buildId").is_some_and(|value| value.as_str().is_none_or(|id| !valid_id(id))) { return Err("game_argument_invalid"); }
    // 自由入口声明的构建身份必须能闭合到封存产物：Run 记录不得携带伪造的
    // build_id。安装绑定路径在 prepare 阶段已核验同一构建，这里跳过。
    if installed.is_none() {
        if let Some(build) = &build_id {
            let sealed = crate::creator_code_game::load_sealed_build(home, build).map_err(|error| {
                if error == "game_argument_invalid" { "game_argument_invalid" } else { "game_package_integrity_failed" }
            })?;
            if sealed.manifest.get("gameId").and_then(Value::as_str) != Some(game_id) { return Err("game_package_integrity_failed"); }
        }
    }
    let story_run_id = payload.get("storyRunId").map(|_| required(payload, "storyRunId")).transpose()?;
    let mut db = database(home)?;
    migrate(&db)?;
    if story_run_id.is_some() { crate::story_registry::migrate(&db)?; }
    expire_runs(&db, now)?;
    let is_preview = preview_player.is_some();
    let player_kind = if is_preview { "preview" } else { "local-profile" };
    let run_id = new_id("game-run")?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| "creator_store_unavailable")?;
    if let Some(activation) = installed {
        let binding = activation.binding;
        if crate::city_game_install::current_city_revision(&tx, &binding.city_id)? != binding.city_revision { return Err("creator_city_revision_conflict"); }
        let current = tx.query_row("SELECT 1 FROM city_game_installations WHERE installation_id=?1 AND city_id=?2 AND game_id=?3 AND build_id=?4 AND status='installed' AND updated_at_ms=?5",
            params![binding.installation_id,binding.city_id,binding.game_id,binding.build_id,binding.installation_updated_at_ms], |_| Ok(())).optional().map_err(|_| "creator_store_unavailable")?;
        if current.is_none() { return Err("city_game_installation_not_found"); }
        let (compatible, _) = crate::city_game_install::compatibility(&tx, activation.manifest, &binding.city_id, binding.city_revision)?;
        if !compatible { return Err("city_game_incompatible"); }
    }
    let player_id = match preview_player { Some(player) => player, None => local_player(&tx, now)? };
    let story_binding = if let Some(story_run_id) = story_run_id {
        let story_id: String = tx.query_row(
            "SELECT story_id FROM story_runs WHERE story_run_id=?1 AND player_id=?2 AND city_id=?3 AND status='active'",
            params![story_run_id,player_id,city_id], |row| row.get(0),
        ).optional().map_err(|_| "creator_store_unavailable")?.ok_or("story_run_not_active")?;
        Some((story_id, story_run_id))
    } else { None };
    tx.execute("INSERT INTO city_game_runs(run_id,city_instance_id,city_id,game_id,player_id,build_id,status,active_slot,created_at_ms,expires_at_ms,installation_id,city_revision,content_digest)
        VALUES (?1,?2,?3,?4,?5,?6,'active',?2,?7,?8,?9,?10,?11)",
        params![run_id,city_instance,city_id,game_id,player_id,build_id,now,now + RUN_TTL_MS,
            installed.map(|activation| activation.binding.installation_id.as_str()),
            installed.map(|activation| activation.binding.city_revision),
            installed.map(|activation| activation.content_digest)])
        .map_err(|error| if matches!(error, rusqlite::Error::SqliteFailure(_, _)) { "game_activity_busy" } else { "creator_store_unavailable" })?;
    if let Some((story_id, story_run_id)) = &story_binding {
        tx.execute("INSERT INTO city_game_story_bindings(run_id,story_id,story_run_id) VALUES (?1,?2,?3)",
            params![run_id,story_id,story_run_id]).map_err(|_| "creator_store_unavailable")?;
    }
    tx.commit().map_err(|_| "creator_store_unavailable")?;
    // Preview 的 Run 起始时钟走 Preview Fork，正式 Clock 不被 Preview 启停推进。
    if is_preview { read_preview_clock_at(home, city_instance, city_id, now)?; }
    else if installed.is_none() { read_clock_at(home, city_id, now)?; }
    let mut result = json!({"runId":run_id,"cityId":city_id,"gameId":game_id,"playerScope":{"playerId":player_id,"kind":player_kind},
        "status":"active","expiresAtMs":now + RUN_TTL_MS});
    if let Some(activation) = installed {
        result["installationId"] = json!(activation.binding.installation_id);
        result["buildId"] = json!(activation.binding.build_id);
    }
    if let Some((story_id, story_run_id)) = story_binding {
        result["storyId"] = json!(story_id);
        result["storyRunId"] = json!(story_run_id);
    }
    Ok(result)
}

/// 谁终止了这个 Run。两种终止必须可区分（RUN-02 Closeout P0-3）：
/// - `RunnerStop`：Runner 自己请求停止（它的正常结束路径）。终态由它随后
///   交出的结算行决定，所以这里**不**写终态，也不把 Run 判成取消。
/// - `HostStop`：宿主终止（用户取消 / 窗口回收 / 清扫）。终态记 cancelled——
///   除非授权已被撤销（记 revoked）。两者都不是 win/loss。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RunStopReason {
    RunnerStop,
    HostStop,
}

/// 停止一个 Run（按宿主终止处理：写 cancelled / revoked 终态）。
pub(crate) fn stop_run(home: &Path, city_instance: &str, payload: &Value) -> Result<Value, &'static str> {
    stop_run_with(home, city_instance, payload, RunStopReason::HostStop)
}

/// 停止一个 Run 并记录终止原因。终态写入是尽力而为：停止本身失败照常报错，
/// 但终态写不进去不能让停止失败（只记日志）。
pub(crate) fn stop_run_with(home: &Path, city_instance: &str, payload: &Value, reason: RunStopReason) -> Result<Value, &'static str> {
    let run_id = required(payload, "runId")?;
    let db = database(home)?;
    migrate(&db)?;
    let now = now_ms();
    expire_runs(&db, now)?;
    let row = db.query_row("SELECT city_instance_id,status FROM city_game_runs WHERE run_id=?1", [run_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).optional().map_err(|_| "creator_store_unavailable")?
        .ok_or("game_run_not_found")?;
    if row.0 != city_instance { return Err("game_run_mismatch"); }
    if row.1 != "active" { return Ok(json!({"runId":run_id,"status":row.1})); }
    let stop_reason = match reason { RunStopReason::RunnerStop => "runner_stop", RunStopReason::HostStop => "host_stop" };
    db.execute("UPDATE city_game_runs SET status='stopped',active_slot=NULL,stop_reason=?2,finished_at_ms=?3 WHERE run_id=?1 AND status='active'",
        params![run_id,stop_reason,now]).map_err(|_| "creator_store_unavailable")?;
    if reason == RunStopReason::HostStop {
        // 宿主终止 → 可区分的终态（撤销 revoked / 取消 cancelled），绝不记成 win/loss。
        match installation_revoked(&db, run_id) {
            Ok(revoked) => {
                if let Err(code) = write_host_terminal_state(&db, run_id, revoked, now) {
                    log_city_run(format!("terminal-state-failed run={run_id} code={code}"));
                }
            }
            Err(code) => log_city_run(format!("terminal-state-failed run={run_id} code={code}")),
        }
    }
    Ok(json!({"runId":run_id,"status":"stopped"}))
}

/// 安装行是否已撤销（不再是 installed）。自由 Run 没有安装行 → 不算撤销。
fn installation_revoked(db: &Connection, run_id: &str) -> Result<bool, &'static str> {
    let installation_id: Option<String> = db.query_row("SELECT installation_id FROM city_game_runs WHERE run_id=?1", [run_id],
        |row| row.get(0)).optional().map_err(|_| "creator_store_unavailable")?;
    let Some(installation_id) = installation_id else { return Ok(false) };
    let status: Option<String> = db.query_row("SELECT status FROM city_game_installations WHERE installation_id=?1", [&installation_id],
        |row| row.get(0)).optional().map_err(|_| "creator_store_unavailable")?;
    Ok(status.as_deref() != Some("installed"))
}

/// 宿主终止的终态：授权撤销记 revoked，用户取消记 cancelled——都不是 win/loss。
/// 首个终态为准（INSERT OR IGNORE）。
fn write_host_terminal_state(db: &Connection, run_id: &str, revoked: bool, now: u64) -> Result<bool, &'static str> {
    let (outcome, reason) = if revoked { ("revoked", "authorization_revoked") } else { ("cancelled", "host_stopped") };
    let terminal = if revoked { TERMINAL_REVOKED } else { TERMINAL_CANCELLED };
    insert_run_outcome(db, run_id, outcome, outcome, reason, terminal, now)
}

/// F37：正式 Run 的胜负判定（win / loss / timeout）。与 Runner 结束面板
/// （run/runOutcome.ts）同一规则：success → win；failure 且 reason 带 timeout
/// 词元 → timeout；其余 failure → loss。
pub(crate) fn classify_run_result(outcome: &str, reason: &str) -> Option<&'static str> {
    // 按非字母数字边界切词：reason 里的关键词可能用下划线、点、连字符、冒号或空格
    // 分隔（`flight_trial_timeout`、`degraded: no camera`、`timeout: exceeded`）。
    // 只认下划线包裹的旧写法会漏判——降级成功会落成 win、超时会落成 loss。
    let lowered = reason.to_ascii_lowercase();
    let words: Vec<&str> = lowered
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .collect();
    let has = |phrase: &[&str]| words.windows(phrase.len()).any(|window| window == phrase);
    let timeout = has(&["timeout"]) || has(&["timed", "out"]) || has(&["time", "up"]) || has(&["out", "of", "time"]);
    // 降级 / 未验证 / 预览的成功**不是**可信通关：Preview 壳（flight_preview_shell）、
    // 碰撞面缺失的「未验证」完成（flight_trial_complete_unverified）与显式降级
    // （degraded）都不得落成 win（RUN-02 Closeout P1-9）。
    let degraded = has(&["unverified"]) || has(&["degraded"]) || has(&["preview"]);
    match outcome {
        "success" if degraded => Some("unverified"),
        "success" => Some("win"),
        "failure" if timeout => Some("timeout"),
        "failure" => Some("loss"),
        _ => None,
    }
}


/// RUN-02A：把启动时冻结的 sceneDigest 记到 city_game_runs（可空 = 无 overlay）。
pub(crate) fn record_run_scene_digest(home: &Path, run_id: &str, scene_digest: Option<&str>) -> Result<(), &'static str> {
    if !valid_id(run_id) { return Err("game_argument_invalid"); }
    if let Some(digest) = scene_digest {
        if digest.is_empty() || digest.len() > 128 { return Err("game_argument_invalid"); }
    }
    let db = database(home)?;
    migrate(&db)?;
    let updated = db.execute("UPDATE city_game_runs SET scene_digest=?2 WHERE run_id=?1",
        params![run_id, scene_digest]).map_err(|_| "creator_store_unavailable")?;
    if updated == 0 { return Err("game_run_not_found"); }
    Ok(())
}

/// F37：记录一条正式 Run 的结局（首个判定为准，幂等）。只接受已存在的 Run 与
/// success / failure；reason 归一为有界 id 字符。返回是否新写入。
///
/// 这是**未经宿主核验**的落库入口：写进去的是客户端交出的胜负。生产路径已被
/// finalize_run_outcome（核验身份与授权 → 落库 → 终止 Run，一个事务）取代，所以本
/// 入口只留给测试钉住落库语义——生产代码里不存在「不核验就写结局」的路。
#[cfg(test)]
pub(crate) fn record_run_outcome(home: &Path, run_id: &str, outcome: &str, reason: &str) -> Result<bool, &'static str> {
    if !valid_id(run_id) { return Err("game_argument_invalid"); }
    let reason = normalize_reason(reason);
    let result = classify_run_result(outcome, &reason).ok_or("game_argument_invalid")?;
    let db = database(home)?;
    migrate(&db)?;
    insert_run_outcome(&db, run_id, outcome, result, &reason, TERMINAL_COMPLETED, now_ms())
}

/// reason 归一为有界 id 字符（F37 既有口径）。
fn normalize_reason(reason: &str) -> String {
    reason.chars().take(120)
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, ':' | '.' | '_' | '-') { c } else { '_' }).collect()
}

/// 写一条终态（首个终态为准：INSERT OR IGNORE）。Run 不存在则不写。
/// terminal 记终态种类（completed / cancelled / revoked / expired），既有历史行为 NULL。
fn insert_run_outcome(db: &Connection, run_id: &str, outcome: &str, result: &str, reason: &str,
    terminal: &str, now: u64) -> Result<bool, &'static str> {
    let written = db.execute("INSERT OR IGNORE INTO city_game_run_outcomes (run_id,outcome,result,reason,recorded_at_ms,terminal)
        SELECT ?1,?2,?3,?4,?5,?6 WHERE EXISTS (SELECT 1 FROM city_game_runs WHERE run_id=?1)",
        params![run_id,outcome,result,reason,now,terminal]).map_err(|_| "creator_store_unavailable")?;
    Ok(written > 0)
}

/// 客户端上报的 Run 身份——**待核验的声明**，不是宿主已验证的事实。
///
/// 结算时宿主拿它与冻结记录逐项比对（RUN-02 最终审核 P1-01 / P1-03）：宿主冻结过
/// 哪一项，客户端就**必须**声明哪一项——缺项是「缺失」，取值不吻合是「非法」，两者
/// 是可区分的两个码。宿主没冻结过的身份不许被声明（无从核验）。
///
/// `scene_digest` 是 RUN-02A 启动时冻结的 Scene Overlay 身份（无 overlay 时宿主
/// 没冻结过，客户端也不许声明）。`snapshotDigest` / `collisionRevision` 仍然只是
/// code-game.state 里的**上报遥测**，不参与结算核验——它们没有宿主冻结值可比对。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct ReportedRunIdentity {
    pub(crate) build_id: Option<String>,
    pub(crate) content_digest: Option<String>,
    pub(crate) city_id: Option<String>,
    pub(crate) city_revision: Option<u64>,
    pub(crate) scene_digest: Option<String>,
}

/// Run 的四个互斥终态（RUN-02 Closeout P0-3）：落库到 city_game_run_outcomes.terminal。
/// - completed：正常完成（result 取 classify_run_result 的 win/loss/timeout/unverified）
/// - cancelled：用户取消，或无胜负的停止
/// - revoked：授权撤销（安装停用 / 卸载）
/// - expired：TTL 过期
///
/// 首个终态为准：后到的结算不得覆盖已存在的终态。
pub(crate) const TERMINAL_COMPLETED: &str = "completed";
pub(crate) const TERMINAL_CANCELLED: &str = "cancelled";
pub(crate) const TERMINAL_REVOKED: &str = "revoked";
pub(crate) const TERMINAL_EXPIRED: &str = "expired";

/// 回执的四级证据（RUN-02 最终审核 P1-02）。
///
/// 旧的单个 `verified` 同时承担「身份核验通过 / 结算已落库 / 世界身份吻合 / 规则判定」
/// 四种语义，消费方会把「宿主接受了客户端声明」误读成「宿主复算出了通关事实」。四个
/// 布尔量各自只回答一个问题；没有任何一个等于「玩家真的完成了全部检查点」——宿主不
/// 复算玩法，只核验身份、落库终态并按规则判定客户端交出的声明。
#[derive(Debug, Clone, Copy)]
struct RunVerification {
    /// 上报身份与宿主冻结记录逐项吻合（buildId / contentDigest / cityId / cityRevision / sceneDigest）。
    identity_verified: bool,
    /// 库里确实存在这条 Run 的终态行（本次写入或此前已写入）。
    settlement_recorded: bool,
    /// 宿主冻结过 sceneDigest 且上报值与之吻合。宿主没冻结世界身份（无 overlay）时为
    /// false——「未验证」必须显式标记，不得冒充已验证。
    world_verified: bool,
    /// 终态的 result 由宿主按 classify_run_result 规则判定得出（不是宿主复算出的通关事实）。
    rules_verified: bool,
}

/// 结算回执的内部表示：宿主核验结论 + 已落库的终态。
struct RunSettlement {
    terminal: String,
    result: Option<String>,
    outcome: Option<String>,
    reason: String,
    recorded: bool,
    verification: RunVerification,
    code: &'static str,
}

impl RunSettlement {
    /// 回执形状固定（前端按这个契约消费）：runId / terminal / result / outcome /
    /// reason / recorded / verification{identityVerified,settlementRecorded,worldVerified,
    /// rulesVerified} / code。**没有** `verified` 字段——它已被拆成四级证据。
    fn receipt(&self, run_id: &str) -> Value {
        json!({"runId":run_id,"terminal":self.terminal,"result":self.result,"outcome":self.outcome,
            "reason":self.reason,"recorded":self.recorded,
            "verification":{"identityVerified":self.verification.identity_verified,
                "settlementRecorded":self.verification.settlement_recorded,
                "worldVerified":self.verification.world_verified,
                "rulesVerified":self.verification.rules_verified},
            "code":self.code})
    }
}

/// 结算要读的 Run 行——宿主冻结的那份，不是客户端上报值。
struct SettlementRunRow {
    city_instance_id: String,
    city_id: String,
    game_id: String,
    build_id: Option<String>,
    content_digest: Option<String>,
    city_revision: Option<u64>,
    status: String,
    expires_at_ms: u64,
    installation_id: Option<String>,
    stop_reason: Option<String>,
    /// RUN-02A 启动时冻结的 Scene Overlay 身份（无 overlay / 记录失败为 None）。
    scene_digest: Option<String>,
}

fn settlement_run_row(db: &Connection, run_id: &str) -> Result<SettlementRunRow, &'static str> {
    db.query_row("SELECT city_instance_id,city_id,game_id,build_id,content_digest,city_revision,status,expires_at_ms,installation_id,stop_reason,scene_digest
        FROM city_game_runs WHERE run_id=?1", [run_id], |row| Ok(SettlementRunRow {
            city_instance_id: row.get(0)?, city_id: row.get(1)?, game_id: row.get(2)?,
            build_id: row.get(3)?, content_digest: row.get(4)?, city_revision: row.get(5)?,
            status: row.get(6)?, expires_at_ms: row.get(7)?, installation_id: row.get(8)?, stop_reason: row.get(9)?,
            scene_digest: row.get(10)?,
        })).optional().map_err(|_| "creator_store_unavailable")?.ok_or("game_run_not_found")
}

/// 上报身份核验（RUN-02 最终审核 P1-01 / P1-03）。
///
/// 正式结算要求**完整**身份：宿主冻结过哪一项，客户端就必须声明哪一项。缺项与非法值
/// 是两个可区分的码——缺失 `game_run_identity_incomplete`，取值不吻合 / 声明宿主没冻结
/// 过的身份 `game_run_mismatch`。
///
/// 返回值 = 世界身份（sceneDigest）是否**真的**被核验过：宿主冻结过且上报吻合才为 true；
/// 宿主没有冻结世界身份（无 Scene Overlay）时为 false——未验证必须显式标记。
fn verify_reported_identity(run: &SettlementRunRow, reported: &ReportedRunIdentity) -> Result<bool, &'static str> {
    let Some(reported_city) = reported.city_id.as_deref() else { return Err("game_run_identity_incomplete"); };
    if run.city_id != reported_city { return Err("game_run_mismatch"); }
    match (run.build_id.as_deref(), reported.build_id.as_deref()) {
        (Some(frozen), Some(claimed)) => { if frozen != claimed { return Err("game_run_mismatch"); } }
        (Some(_), None) => return Err("game_run_identity_incomplete"),
        (None, Some(_)) => return Err("game_run_mismatch"),
        (None, None) => {}
    }
    match (run.content_digest.as_deref(), reported.content_digest.as_deref()) {
        (Some(frozen), Some(claimed)) => { if frozen != claimed { return Err("game_run_mismatch"); } }
        (Some(_), None) => return Err("game_run_identity_incomplete"),
        (None, Some(_)) => return Err("game_run_mismatch"),
        (None, None) => {}
    }
    match (run.city_revision, reported.city_revision) {
        (Some(frozen), Some(claimed)) => { if frozen != claimed { return Err("game_run_mismatch"); } }
        (Some(_), None) => return Err("game_run_identity_incomplete"),
        (None, Some(_)) => return Err("game_run_mismatch"),
        (None, None) => {}
    }
    Ok(match (run.scene_digest.as_deref(), reported.scene_digest.as_deref()) {
        (Some(frozen), Some(claimed)) => { if frozen != claimed { return Err("game_run_mismatch"); } true }
        (Some(_), None) => return Err("game_run_identity_incomplete"),
        (None, Some(_)) => return Err("game_run_mismatch"),
        (None, None) => false,
    })
}

/// 已落库的终态行：outcome / result / reason / terminal（terminal 为 NULL 是历史行）。
type SettlementRow = (String, String, String, Option<String>);

/// 已落库的终态行（outcome, result, reason, terminal）。terminal 为 NULL 是历史行。
fn existing_settlement_row(db: &Connection, run_id: &str) -> Result<Option<SettlementRow>, &'static str> {
    db.query_row("SELECT outcome,result,reason,terminal FROM city_game_run_outcomes WHERE run_id=?1", [run_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .optional().map_err(|_| "creator_store_unavailable")
}

/// 历史行没有 terminal 时按 result 推导（fail closed：未知一律 cancelled）。
fn derive_terminal(result: &str) -> &'static str {
    match result {
        "win" | "loss" | "timeout" | "unverified" => TERMINAL_COMPLETED,
        "revoked" => TERMINAL_REVOKED,
        "expired" => TERMINAL_EXPIRED,
        _ => TERMINAL_CANCELLED,
    }
}

/// 回执的 result 只承载胜负判定；cancelled / revoked / expired 一律 null。
fn receipt_result(result: &str) -> Option<String> {
    match result { "win" | "loss" | "timeout" | "unverified" => Some(result.to_owned()), _ => None }
}

/// 回执的 outcome 只承载客户端上报的 success / failure。
fn receipt_outcome(outcome: &str) -> Option<String> {
    match outcome { "success" | "failure" => Some(outcome.to_owned()), _ => None }
}

/// 判定日志里的布尔措辞（避免在 format! 里散落 if）。
fn flag(value: bool) -> &'static str { if value { "yes" } else { "no" } }

/// 核验失败：不写结局，回执带错误码。terminal 报告已存在的终态（没有则按 fail
/// closed 记 cancelled——recorded=false 表示本次没有落库）。
fn rejected_settlement(code: &'static str, reason: &str, existing: Option<&SettlementRow>,
    identity_verified: bool, world_verified: bool) -> RunSettlement {
    let terminal = match existing {
        Some((_, result, _, terminal)) => terminal.clone().unwrap_or_else(|| derive_terminal(result).to_owned()),
        None => TERMINAL_CANCELLED.to_owned(),
    };
    RunSettlement { terminal, result: None, outcome: None, reason: reason.to_owned(),
        recorded: false,
        verification: RunVerification { identity_verified, settlement_recorded: existing.is_some(),
            world_verified, rules_verified: false },
        code }
}

/// 终止 Run：status / finished_at_ms / stop_reason 与活动槽释放（active_slot=NULL）
/// 一起落。已终态的 Run（expired）不被改写。
fn terminate_run(db: &Connection, run_id: &str, terminal: &str, now: u64) -> Result<(), &'static str> {
    let (status, stop_reason) = match terminal {
        TERMINAL_COMPLETED => ("finished", "finalized"),
        TERMINAL_CANCELLED => ("stopped", "host_stop"),
        TERMINAL_REVOKED => ("stopped", "revoked"),
        _ => ("expired", "expired"),
    };
    db.execute("UPDATE city_game_runs SET status=?2,active_slot=NULL,stop_reason=?3,finished_at_ms=?4
        WHERE run_id=?1 AND status IN ('active','stopped')", params![run_id,status,stop_reason,now])
        .map_err(|_| "creator_store_unavailable")?;
    Ok(())
}

/// 宿主判定的终态（撤销 / 过期 / 宿主关闭）：宿主说的，不是客户端上报的胜负。
fn host_terminal_settlement(db: &Connection, run_id: &str, terminal: &str, reason: &str,
    now: u64, identity_verified: bool, world_verified: bool) -> Result<RunSettlement, &'static str> {
    let recorded = insert_run_outcome(db, run_id, terminal, terminal, reason, terminal, now)?;
    terminate_run(db, run_id, terminal, now)?;
    Ok(RunSettlement { terminal: terminal.to_owned(), result: None, outcome: None, reason: reason.to_owned(),
        recorded,
        verification: RunVerification { identity_verified, settlement_recorded: true,
            world_verified, rules_verified: false },
        code: "game_run_cancelled" })
}

/// 结算声明：客户端上报的值 + 宿主按规则算出的结果（落库前的全部输入）。
struct SettlementClaim<'a> {
    /// 客户端上报的胜负（success / failure / null）。
    outcome: Option<&'a str>,
    /// classify_run_result 的规则判定（success → win/loss/timeout/unverified）。
    result: Option<&'static str>,
    /// 归一化后的 reason（≤120 字）。
    reason: &'a str,
    /// 客户端上报的身份（待核验的声明）。
    reported: &'a ReportedRunIdentity,
}

/// 宿主原子结算（RUN-02 Closeout P0-3 收口）：**一个事务内**完成
/// 授权与身份核验 → 首个终态判定 → 结果持久化 → Run 终止（status / finished_at_ms /
/// active_slot=NULL / stop_reason）→ 活动槽释放。任一步失败整笔不落库。
///
/// 这是**唯一的结算入口**（city.game.run.finalize）：code-game.state 只是有界遥测，
/// 不再写 city_game_run_outcomes。
pub(crate) fn finalize_run_outcome(home: &Path, city_instance: &str, run_id: &str,
    outcome: Option<&str>, reason: &str, reported: &ReportedRunIdentity) -> Result<Value, &'static str> {
    if !valid_id(run_id) { return Err("game_argument_invalid"); }
    let reason = normalize_reason(reason);
    let claimed = match outcome {
        Some(value) => Some(classify_run_result(value, &reason).ok_or("game_argument_invalid")?),
        None => None,
    };
    let mut db = database(home)?;
    migrate(&db)?;
    let now = now_ms();
    expire_runs(&db, now)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|_| "creator_store_unavailable")?;
    let claim = SettlementClaim { outcome, result: claimed, reason: &reason, reported };
    let settlement = settle_in_transaction(&tx, city_instance, run_id, &claim, now)?;
    tx.commit().map_err(|_| "creator_store_unavailable")?;
    log_city_run(format!("decision run={run_id} terminal={} result={} outcome={} recorded={} identity={} settlement={} world={} rules={} code={}",
        settlement.terminal, settlement.result.as_deref().unwrap_or("none"),
        settlement.outcome.as_deref().unwrap_or("none"), settlement.recorded,
        flag(settlement.verification.identity_verified), flag(settlement.verification.settlement_recorded),
        flag(settlement.verification.world_verified), flag(settlement.verification.rules_verified), settlement.code));
    Ok(settlement.receipt(run_id))
}

/// 事务内的结算判定：核验 → 首个终态 → 落终态行 → 终止 Run。
fn settle_in_transaction(tx: &Connection, city_instance: &str, run_id: &str,
    claim: &SettlementClaim<'_>, now: u64) -> Result<RunSettlement, &'static str> {
    let run = settlement_run_row(tx, run_id)?;
    if run.city_instance_id != city_instance { return Err("game_run_mismatch"); }
    let existing = existing_settlement_row(tx, run_id)?;
    // 1) 身份核验：宿主冻结过哪一项，客户端就必须声明哪一项（缺项 / 非法值分码）。
    let world_verified = match verify_reported_identity(&run, claim.reported) {
        Ok(value) => value,
        Err(code) => return Ok(rejected_settlement(code, claim.reason, existing.as_ref(), false, false)),
    };
    // 2) 首个终态为准：已有终态不覆盖，回执报告已存在的那个终态。
    if let Some((row_outcome, row_result, row_reason, row_terminal)) = existing {
        let terminal = row_terminal.clone().unwrap_or_else(|| derive_terminal(&row_result).to_owned());
        if terminal == TERMINAL_COMPLETED {
            return Ok(RunSettlement { terminal, result: receipt_result(&row_result), outcome: receipt_outcome(&row_outcome),
                reason: row_reason, recorded: false,
                verification: RunVerification { identity_verified: true, settlement_recorded: true,
                    world_verified, rules_verified: true },
                code: "ok" });
        }
        return Ok(RunSettlement { terminal, result: None, outcome: None, reason: row_reason,
            recorded: false,
            verification: RunVerification { identity_verified: true, settlement_recorded: true,
                world_verified, rules_verified: false },
            code: "game_run_cancelled" });
    }
    // 3) 授权仍然有效：安装未撤销（停用 / 卸载 / 绑定不吻合），城市 revision 未漂移。
    if let Some(installation_id) = run.installation_id.as_deref() {
        let installation: Option<(String, String, String, String)> = tx.query_row(
            "SELECT status,city_id,game_id,build_id FROM city_game_installations WHERE installation_id=?1", [installation_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))).optional().map_err(|_| "creator_store_unavailable")?;
        let revoked = match installation {
            None => true,
            Some((status, city, game, build)) => status != "installed" || city != run.city_id
                || game != run.game_id || Some(build.as_str()) != run.build_id.as_deref(),
        };
        // 授权先失效（撤销 / 绑定不吻合）→ 终态 revoked：授权没了，胜负无从谈起。
        if revoked || run.city_revision.is_none() {
            return host_terminal_settlement(tx, run_id, TERMINAL_REVOKED, "authorization_revoked", now, true, world_verified);
        }
        // 城市 revision 必须仍是冻结时那一版，否则冻结的世界已失效。
        let city_revision = run.city_revision.unwrap_or_default();
        if crate::city_game_install::current_city_revision(tx, &run.city_id)? != city_revision {
            return Ok(rejected_settlement("creator_city_revision_conflict", claim.reason, None, true, world_verified));
        }
    }
    // 4) TTL 过期：宿主判定的终态，不是 win/loss。
    if run.expires_at_ms <= now || run.status == "expired" {
        return host_terminal_settlement(tx, run_id, TERMINAL_EXPIRED, "ttl_expired", now, true, world_verified);
    }
    // 5) 还可结算？活跃，或 Runner 自己停的（stop_reason=runner_stop——它的终态由
    //    随后的结算行决定）。宿主停的（host_stop / revoked / expired）不可结算。
    let settleable = run.status == "active"
        || (run.status == "stopped" && run.stop_reason.as_deref() == Some("runner_stop"));
    if !settleable {
        return host_terminal_settlement(tx, run_id, TERMINAL_CANCELLED, "host_stopped", now, true, world_verified);
    }
    // 6) 落终态：outcome 为空 = 无胜负的停止 → cancelled；否则 completed（result 取
    //    classify_run_result 的规则判定）。
    let (terminal, result, reported_outcome) = match (claim.outcome, claim.result) {
        (Some(value), Some(result)) => (TERMINAL_COMPLETED, Some(result.to_owned()), Some(value.to_owned())),
        _ => (TERMINAL_CANCELLED, None, None),
    };
    let outcome_text = reported_outcome.as_deref().unwrap_or(TERMINAL_CANCELLED);
    let result_text = result.as_deref().unwrap_or(TERMINAL_CANCELLED);
    let recorded = insert_run_outcome(tx, run_id, outcome_text, result_text, claim.reason, terminal, now)?;
    terminate_run(tx, run_id, terminal, now)?;
    Ok(RunSettlement { terminal: terminal.to_owned(), result, outcome: reported_outcome, reason: claim.reason.to_owned(),
        recorded,
        verification: RunVerification { identity_verified: true, settlement_recorded: true,
            world_verified, rules_verified: claim.result.is_some() },
        code: "ok" })
}

pub(crate) fn stop_preview_runs(home: &Path, preview_id: &str) -> Result<u64, &'static str> {
    if !crate::creator_code_game::valid_preview_id(preview_id) { return Err("game_argument_invalid"); }
    let db = database(home)?;
    migrate(&db)?;
    let now = now_ms();
    expire_runs(&db, now)?;
    let stopped = db.execute("UPDATE city_game_runs SET status='stopped',active_slot=NULL,finished_at_ms=?2
        WHERE city_instance_id=?1 AND status='active'", params![preview_id,now]).map_err(|_| "creator_store_unavailable")?;
    forget_preview_clock(home, preview_id);
    forget_story_fork(home, preview_id);
    Ok(stopped as u64)
}

/// Retire only the destroyed City instance's runs. Hiding a retained
/// WebView leaves its run alive, and other City/Preview instances are untouched.
pub(crate) fn finalize_retired_city_runs(home: &Path, city_instance: &str) -> Result<u64, &'static str> {
    if !valid_id(city_instance) { return Err("game_argument_invalid"); }
    let db = database(home)?;
    migrate(&db)?;
    let now = now_ms();
    let count = db.execute("UPDATE city_game_runs
        SET status=CASE WHEN expires_at_ms<=?2 THEN 'expired' ELSE 'stopped' END,active_slot=NULL,finished_at_ms=?2
        WHERE city_instance_id=?1 AND status='active'", params![city_instance,now])
        .map_err(|_| "creator_store_unavailable")?;
    Ok(count as u64)
}

pub(crate) fn active_run(db: &Connection, city_instance: &str, run_id: &str, now: u64) -> Result<(String, String, String), &'static str> {
    expire_runs(db, now)?;
    let row = db.query_row("SELECT city_instance_id,city_id,game_id,player_id,status FROM city_game_runs WHERE run_id=?1 AND installation_id IS NULL", [run_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?, row.get::<_, String>(4)?)))
        .optional().map_err(|_| "creator_store_unavailable")?.ok_or("game_run_not_found")?;
    if row.0 != city_instance { return Err("game_run_mismatch"); }
    if row.4 != "active" { return Err("game_run_cancelled"); }
    Ok((row.1, row.2, row.3))
}

/// Host-owned installed-run identity. This is an authorization prerequisite,
/// not a capability grant: the caller must still check the requested permission
/// and perform any mutation in the same transaction as this lookup.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct InstalledRunIdentity {
    pub(crate) installation_id: String,
    pub(crate) city_id: String,
    pub(crate) game_id: String,
    pub(crate) build_id: String,
    pub(crate) player_id: String,
    pub(crate) city_revision: u64,
}

pub(crate) fn active_installed_run(db: &Connection, city_instance: &str, run_id: &str, now: u64) -> Result<InstalledRunIdentity, &'static str> {
    let row = db.query_row("SELECT r.city_instance_id,r.city_id,r.game_id,r.player_id,r.build_id,r.installation_id,
        r.status,r.expires_at_ms,i.status,i.city_id,i.game_id,i.build_id,r.city_revision
        FROM city_game_runs r LEFT JOIN city_game_installations i ON i.installation_id=r.installation_id
        WHERE r.run_id=?1 AND r.installation_id IS NOT NULL", [run_id], |row| Ok((
            row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?,row.get::<_,String>(3)?,
            row.get::<_,Option<String>>(4)?,row.get::<_,String>(5)?,row.get::<_,String>(6)?,row.get::<_,u64>(7)?,
            row.get::<_,Option<String>>(8)?,row.get::<_,Option<String>>(9)?,row.get::<_,Option<String>>(10)?,row.get::<_,Option<String>>(11)?,row.get::<_,Option<u64>>(12)?)))
        .optional().map_err(|_| "creator_store_unavailable")?.ok_or("game_run_not_found")?;
    if row.0 != city_instance { return Err("game_run_mismatch"); }
    if row.6 != "active" || row.7 <= now { return Err("game_run_cancelled"); }
    let build_id = row.4.ok_or("game_run_cancelled")?;
    if row.8.as_deref() != Some("installed") || row.9.as_deref() != Some(row.1.as_str())
        || row.10.as_deref() != Some(row.2.as_str()) || row.11.as_deref() != Some(build_id.as_str()) {
        return Err("game_run_cancelled");
    }
    let city_revision = row.12.ok_or("game_run_cancelled")?;
    if crate::city_game_install::current_city_revision(db, &row.1)? != city_revision { return Err("creator_city_revision_conflict"); }
    Ok(InstalledRunIdentity { installation_id: row.5, city_id: row.1, game_id: row.2, build_id, player_id: row.3, city_revision })
}

pub(crate) fn read_story(home: &Path, city_instance: &str, payload: &Value) -> Result<Value, &'static str> {
    let run_id = required(payload, "runId")?;
    let db = database(home)?;
    migrate(&db)?;
    let (city_id, game_id, player_id) = active_run(&db, city_instance, run_id, now_ms())?;
    story_state(home, &player_id, &city_id, &game_id)
}

/// 显式 Story Run 读取（N2 G-READ，OH_AGENT_NARRATIVE_ENGINE_SPEC §4/N2 验收）：
/// 给定 runId 一次拿到该 Run 的状态 + 对白事件（含 Actor 已提交回复）。
/// 读取走显式四元组（player/city/story/run），不经 legacy gameId 合成映射——
/// 这是「玩家在原 Run 看到回复」的读取面（HB-08）。
pub(crate) fn read_story_run(home: &Path, city_instance: &str, payload: &Value) -> Result<Value, &'static str> {
    let run_id = required(payload, "runId")?;
    let dialogue_limit = payload.get("dialogueLimit").and_then(Value::as_u64).unwrap_or(50).clamp(1, 100) as u32;
    let db = database(home)?;
    migrate(&db)?;
    // 读取是非破坏性操作：不调 active_run/expire_runs（写过期 + TTL 判定用墙钟
    // 会在时钟域不同的调用里误杀活跃 Run——测试与离线读取的真实边界场景）。
    // 只校验 run 存在且绑定本实例；已过期 Run 仍可读（事实不因 TTL 消失）。
    let row: (String, String, String) = db.query_row(
        "SELECT city_id,game_id,player_id FROM city_game_runs WHERE run_id=?1 AND city_instance_id=?2 AND installation_id IS NULL",
        params![run_id,city_instance], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?)))
        .optional().map_err(|_| "creator_store_unavailable")?.ok_or("game_run_not_found")?;
    let (city_id, game_id, player_id) = row;
    let (story_id, story_run_id) = active_story_scope(&db, &player_id, &city_id, run_id)?;
    let state = crate::story_store::story_state_scoped(home, &player_id, &city_id, &story_id, &story_run_id)?;
    let dialogue = crate::story_store::story_dialogue_scoped(home, &player_id, &city_id, &story_id, &story_run_id, dialogue_limit)?;
    let mut result = json!({"runId":run_id,"storyId":story_id,"storyRunId":story_run_id,"playerId":player_id,
        "cityId":city_id,"gameId":game_id,"storyRevision":state["storyRevision"],"state":state["state"],
        "dialogue":dialogue});
    if pinned_story_scope(&db, run_id)?.is_some() {
        result["presentation"] = crate::story_registry::player_story_presentation(&db, &city_id, &story_id, &story_run_id, state["state"]["cursor"].as_str())?;
    }
    Ok(result)
}

/// 活跃 Run 的显式 story 作用域派生（G-READ）：返回 (story_id, story_run_id)。
/// 优先读 story_runs 表的显式注册（N2）；fallback 到 legacy 合成映射——commit
/// 写入侧同样走 legacy（story_scope: None），两侧必须派生一致才能读到已提交事实。
pub(crate) fn pinned_story_scope(db: &Connection, run_id: &str) -> Result<Option<(String, String)>, &'static str> {
    db.query_row("SELECT story_id,story_run_id FROM city_game_story_bindings WHERE run_id=?1", [run_id],
        |row| Ok((row.get(0)?,row.get(1)?))).optional().map_err(|_| "creator_store_unavailable")
}

pub(crate) fn active_story_scope(db: &rusqlite::Connection, player_id: &str, city_id: &str, run_id: &str) -> Result<(String, String), &'static str> {
    let has_bindings: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='city_game_story_bindings')",
        [], |row| row.get(0)).map_err(|_| "creator_store_unavailable")?;
    if has_bindings {
        if let Some(scope) = pinned_story_scope(db, run_id)? { return Ok(scope); }
    }
    // N3：显式 Story Run 按 player×city 解析——story run 生命周期独立于 city
    // game run（ViewSession 关闭后 Run 仍继续，spec §4），读取用 city run id
    // 定位会话，用玩家当前 Story Run 定位进度。表未迁移（纯 game 流程）→ 跳过。
    let explicit: Option<(String, String)> = {
        let present: i64 = db.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='story_runs'",
            [], |row| row.get(0)).map_err(|_| "creator_store_unavailable")?;
        if present == 0 { None } else {
            db.query_row("SELECT story_id,story_run_id FROM story_runs WHERE player_id=?1 AND city_id=?2 AND status IN ('active','paused') ORDER BY updated_at_ms DESC LIMIT 1",
                params![player_id,city_id], |row| Ok((row.get(0)?,row.get(1)?)))
                .optional().map_err(|_| "creator_store_unavailable")?
        }
    };
    if let Some(scope) = explicit { return Ok(scope); }
    let game_id: String = db.query_row(
        "SELECT game_id FROM city_game_runs WHERE run_id=?1 AND player_id=?2 AND city_id=?3",
        params![run_id,player_id,city_id], |row| row.get(0))
        .optional().map_err(|_| "creator_store_unavailable")?
        .ok_or("game_run_not_found")?;
    Ok(crate::story_store::legacy_story_scope(&game_id))
}

pub(crate) fn commit(home: &Path, city_instance: &str, payload: &Value) -> Result<Value, &'static str> {
    commit_at(home, city_instance, payload, now_ms())
}

fn commit_at(home: &Path, city_instance: &str, payload: &Value, now: u64) -> Result<Value, &'static str> {
    let run_id = required(payload, "runId")?;
    let db = database(home)?;
    migrate(&db)?;
    let (city_id, game_id, player_id) = active_run(&db, city_instance, run_id, now)?;
    let clock = read_clock_at(home, &city_id, now)?;
    if clock.get("uncertainty").is_some() { return Err("city_time_uncertain"); }
    // D-2 投递上下文在 command 被移动前捕获（投递发生在 commit 成功之后）。
    let turn_player = player_id.clone(); let turn_city = city_id.clone(); let turn_game = game_id.clone();
    let turn_resident = payload.get("residentId").and_then(Value::as_str).map(str::to_string);
    let turn_event = payload.get("eventId").and_then(Value::as_str).map(str::to_string).unwrap_or_default();
    let turn_operation = payload.get("operationId").and_then(Value::as_str).map(str::to_string).unwrap_or_default();
    // N3（显式 Story Run 绑定，OH_AGENT_NARRATIVE_ENGINE_SPEC §4）：玩家在该 City
    // 的活跃 Story Run 存在时，玩家提交绑定其显式作用域——玩家命令与 Actor 回复
    // 落同一 Run（HB-08 的读写对齐前提）。无注册行（纯 game 流程）或 registry
    // 未迁移 → 维持 legacy 合成映射，既有 Runtime 语义零变化。
    let bound_story: Option<(String, String)> = if let Some(scope) = pinned_story_scope(&db, run_id)? {
        Some(scope)
    } else {
        let present: i64 = db.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='story_runs'",
            [], |row| row.get(0)).map_err(|_| "creator_store_unavailable")?;
        if present == 0 { None } else {
            db.query_row("SELECT story_id,story_run_id FROM story_runs WHERE player_id=?1 AND city_id=?2 AND status IN ('active','paused') ORDER BY updated_at_ms DESC LIMIT 1",
                params![turn_player,turn_city], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
                .optional().map_err(|_| "creator_store_unavailable")?
        }
    };
    let command = StoryCommitCommandV1 {
        operation_id: required(payload, "operationId")?.to_string(), event_id: required(payload, "eventId")?.to_string(),
        player_id, city_id, game_id,
        // Runtime 的 commit/read 仍走 legacy 合成映射（每 gameId 一个合成 storyId），
        // S-1 只改存储键；显式绑定仅在活跃 Story Run 存在时生效（N3，与投递、
        // G-READ 共用同一解析）。
        story_scope: bound_story.as_ref().map(|(story_id, story_run_id)|
            StoryStateScopeV1 { story_id: story_id.clone(), story_run_id: story_run_id.clone() }),
        resident_id: payload.get("residentId").and_then(Value::as_str).filter(|value| valid_id(value)).map(str::to_string),
        expected_story_revision: required(payload, "expectedStoryRevision")?.to_string(),
        expected_clock_revision: required(payload, "expectedClockRevision")?.to_string(),
        intent: payload.get("intent").filter(|value| value.is_object()).cloned().ok_or("game_argument_invalid")?,
        run_id: run_id.to_string(),
        // WorldEventEnvelopeV1 信封字段（RFC §3.2）：可选透传，缺省 None 落库 NULL。
        rule_set_digest: payload.get("ruleSetDigest").and_then(Value::as_str).filter(|value| valid_id(value)).map(str::to_string),
        causation_id: payload.get("causationId").and_then(Value::as_str).filter(|value| valid_id(value)).map(str::to_string),
        correlation_id: payload.get("correlationId").and_then(Value::as_str).filter(|value| valid_id(value)).map(str::to_string),
        // 玩家路径无求值器效果（叙事语义归 actor_turn 裁决链，N3）。
        narrative_effects: None,
    };
    if payload.get("residentId").is_some() && command.resident_id.is_none() { return Err("game_argument_invalid"); }
    for key in ["ruleSetDigest", "causationId", "correlationId"] {
        if payload.get(key).is_some_and(|value| value.as_str().filter(|id| valid_id(id)).is_none()) { return Err("game_argument_invalid"); }
    }
    let result = commit_story(home, command, StoryClockAuthorityV1 {
        revision: clock["clockRevision"].as_str().ok_or("creator_store_unavailable")?.to_string(),
        tick: clock["tick"].as_u64().ok_or("creator_store_unavailable")?,
        simulation_utc_ms: clock["simulationUtcMs"].as_u64().ok_or("creator_store_unavailable")?,
    })?;
    // D-2（Delivery Bus）：玩家事实落到绑定 resident 时投递 actor.turn。事实已
    // 提交，投递失败只记日志不改 commit 语义——Actor 可从 timeline 拉取（推-拉互补）；
    // dedupe_key=event_id 保证重试幂等（spec HB-06）。
    if let Some(resident_id) = turn_resident.as_deref() {
        let turn = agent_vitals_mcp::mcp::host_delivery::ActorTurnContext {
            player_id: &turn_player, city_id: &turn_city, game_id: &turn_game,
            run_id, resident_id, event_id: &turn_event, operation_id: &turn_operation,
            // N3：投递携带本次提交绑定的显式 Story 作用域（与事实同库同源）——
            // 领取方拿到的 storyRunId 即回复提交的作用域，读取侧不二次解析。
            story_scope: bound_story.as_ref().map(|(s, r)| (s.as_str(), r.as_str())),
        };        match agent_vitals_mcp::mcp::host_delivery::post_actor_turn_for_commit(home, &turn) {
            Ok(delivery) => { if delivery["droppedOldest"].as_i64().unwrap_or(0) > 0 {
                agent_vitals_runtime::logging::log_warn("host_delivery", &format!(
                    "actor.turn delivered with droppedOldest={} (resident={resident_id}, event={})", delivery["droppedOldest"], turn_event)); }
            }
            Err(error) => agent_vitals_runtime::logging::log_warn("host_delivery", &format!(
                "actor.turn post failed after committed fact (resident={resident_id}, event={}): {} — actor catches up via timeline", turn_event, error.message)),
        }
    }
    Ok(result)
}

/// Actor Intent 的 City Runtime 面（RFC §12.2：任何影响公共 NPC 状态的 Intent
/// 进入 City Runtime 的单一 Intent 队列入口）：管线本体在 actor_intent，此处仅
/// 面向 dispatch 的薄委托（`city.story.intent.submit`，payload 即 AgentIntentV1）。
pub(crate) fn submit_intent(home: &Path, payload: &Value) -> Result<Value, &'static str> {
    crate::actor_intent::submit_intent(home, payload)
}

pub(crate) fn story_evidence(home: &Path, run_id: &str) -> Result<Value, &'static str> {
    if !valid_id(run_id) { return Err("game_argument_invalid"); }
    let db = database(home)?;
    migrate(&db)?;
    let row = db.query_row("SELECT city_id,game_id,player_id FROM city_game_runs WHERE run_id=?1", [run_id],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)))
        .optional().map_err(|_| "creator_store_unavailable")?.ok_or("game_run_not_found")?;
    let state = story_state(home, &row.2, &row.0, &row.1)?;
    let rules = crate::city_scheduler::list_scope(home, &row.2, &row.0, &row.1)?;
    let dialogue = crate::story_store::story_dialogue(home, &row.2, &row.0, &row.1, 20)?.into_iter().filter_map(|entry| {
        let intent = entry["intent"].clone();
        let text = intent.get("text").and_then(Value::as_str)?;
        Some(json!({"eventId":entry["eventId"],"text":text,"createdAtMs":entry["createdAtMs"],"storyRevision":entry["storyRevision"]}))
    }).collect::<Vec<_>>();
    // 读投影（RFC §3.2）：事件行以 WorldEventEnvelopeV1 形状（有界字段）随证据面输出。
    let events = crate::story_store::story_event_envelopes(home, &row.2, &row.0, &row.1, 20)?;
    Ok(json!({"available":true,"runId":run_id,"storyRevision":state["storyRevision"],"state":state["state"],"rules":rules,"dialogue":dialogue,"events":events}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// RUN-02 Closeout：降级的成功不是可信通关——预览壳、未验证完成与显式降级
    /// 一律判为 unverified，只有真正的完成才是 win。
    #[test]
    fn degraded_success_is_never_classified_as_a_win() {
        assert_eq!(classify_run_result("success", "flight_trial_complete"), Some("win"));
        assert_eq!(classify_run_result("success", "flight_preview_shell: kernel shipped"), Some("unverified"));
        assert_eq!(classify_run_result("success", "flight_trial_complete_unverified"), Some("unverified"));
        assert_eq!(classify_run_result("success", "degraded: no camera"), Some("unverified"));
        assert_eq!(classify_run_result("failure", "flight_trial_timeout"), Some("timeout"));
        assert_eq!(classify_run_result("failure", "flight_trial_building_crash"), Some("loss"));
    }

    /// RUN-02 Closeout P0-3：宿主可信结算的最小面（自由 Run）——不存在的 Run 不结算；
    /// 客户端声明宿主没冻结过的身份 → 拒绝（不落库）；合法结算只落一次，首个终态为准。
    #[test]
    fn settlement_refuses_unknown_runs_and_unfrozen_declared_identity() {
        let home = home();
        let now = now_ms();
        let run = start_run_at(&home, "city-instance", &json!({"cityId":"city:one","gameId":"game.romance"}), now).unwrap();
        let run_id = run["runId"].as_str().unwrap().to_owned();
        // 自由 Run 只冻结了城市身份：完整身份 = 声明 cityId，其余宿主没冻结过。
        let complete = ReportedRunIdentity { city_id: Some("city:one".to_owned()), ..Default::default() };
        // 缺项（连 cityId 都不声明）→ **缺失**码，与非法值可区分（RUN-02 最终审核 P1-01）。
        let missing = finalize_run_outcome(&home, "city-instance", &run_id, Some("success"), "x", &ReportedRunIdentity::default()).unwrap();
        assert_eq!(missing["code"], json!("game_run_identity_incomplete"));
        assert_eq!(missing["verification"]["identityVerified"], json!(false));
        assert_eq!(settlement_row(&home, &run_id), None);
        // 自由 Run 没有冻结构建身份：客户端声明一个构建即无从核验 → **非法值**码，不写结局。
        let forged = ReportedRunIdentity { build_id: Some("forged-build".to_owned()), ..complete.clone() };
        let rejected = finalize_run_outcome(&home, "city-instance", &run_id, Some("success"), "x", &forged).unwrap();
        assert_eq!(rejected["verification"]["identityVerified"], json!(false));
        assert_eq!(rejected["code"], json!("game_run_mismatch"));
        assert_eq!(rejected["recorded"], json!(false));
        assert_eq!(settlement_row(&home, &run_id), None);
        // 合法结算落一次；重复结算不覆盖首个终态。
        let receipt = finalize_run_outcome(&home, "city-instance", &run_id, Some("success"), "flight_trial_complete", &complete).unwrap();
        assert_eq!(receipt["terminal"], json!(TERMINAL_COMPLETED));
        assert_eq!(receipt["result"], json!("win"));
        assert_eq!(receipt["outcome"], json!("success"));
        assert_eq!(receipt["recorded"], json!(true));
        assert_eq!(receipt["verification"]["identityVerified"], json!(true));
        assert_eq!(receipt["verification"]["settlementRecorded"], json!(true));
        // 宿主没冻结世界身份 → worldVerified 必须显式为 false，不得冒充已验证。
        assert_eq!(receipt["verification"]["worldVerified"], json!(false));
        assert_eq!(receipt["verification"]["rulesVerified"], json!(true));
        assert_eq!(receipt["code"], json!("ok"));
        let again = finalize_run_outcome(&home, "city-instance", &run_id, Some("success"), "flight_trial_complete", &complete).unwrap();
        assert_eq!(again["recorded"], json!(false));
        assert_eq!(again["terminal"], json!(TERMINAL_COMPLETED));
        assert_eq!(again["result"], json!("win"));
        // 不存在的 Run → 拒绝，不写结局。
        assert_eq!(finalize_run_outcome(&home, "city-instance", "game-run-none", Some("success"), "x", &complete).unwrap_err(), "game_run_not_found");
        // 非法 outcome → 拒绝。
        assert_eq!(finalize_run_outcome(&home, "city-instance", &run_id, Some("draw"), "x", &complete).unwrap_err(), "game_argument_invalid");
        std::fs::remove_dir_all(home).ok();
    }

    /// 终态列迁移：既有终态行保留（terminal 为 NULL，不改写既有 outcome/result 语义），
    /// 迁移可重复执行。
    #[test]
    fn outcome_migration_adds_the_terminal_column_and_keeps_history() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE city_game_run_outcomes (run_id TEXT PRIMARY KEY, outcome TEXT NOT NULL, result TEXT NOT NULL, reason TEXT NOT NULL, recorded_at_ms INTEGER NOT NULL);
            INSERT INTO city_game_run_outcomes VALUES ('old-run','success','win','flight_trial_complete',1);").unwrap();
        migrate(&db).unwrap();
        migrate(&db).unwrap();
        let row: (String, Option<String>) = db.query_row("SELECT result,terminal FROM city_game_run_outcomes WHERE run_id='old-run'",
            [], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        assert_eq!(row, ("win".to_owned(), None));
    }

    #[test]
    fn official_preview_entries_and_aliases_cannot_be_prepared_as_installed_runs() {
        for manifest in [
            include_str!("../../../../games/miami-flight/game.manifest.json"),
            include_str!("../../../../games/miami-driving/game.manifest.json"),
            include_str!("../../../../games/miami-mecha/game.manifest.json"),
            include_str!("../../../../games/miami-cinema/game.manifest.json"),
        ] {
            let mut manifest: Value = serde_json::from_str(manifest).unwrap();
            let preview = manifest["entries"][0].clone();
            let id = preview["id"].as_str().unwrap();
            let mode = preview["presentation"][0].as_str().unwrap();
            assert_eq!(installed_run_entry(&manifest, id, mode), Err("game_entry_preview_only"));
            manifest["entries"].as_array_mut().unwrap().push(json!({"id":"alternate","export":preview["export"],"presentation":[mode]}));
            assert_eq!(installed_run_entry(&manifest, "alternate", mode), Err("game_entry_preview_only"));
        }
    }

    #[test]
    fn run_migration_preserves_existing_rows_and_is_repeatable() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE city_game_runs (run_id TEXT PRIMARY KEY, city_instance_id TEXT NOT NULL, city_id TEXT NOT NULL, game_id TEXT NOT NULL, player_id TEXT NOT NULL, build_id TEXT, status TEXT NOT NULL, active_slot TEXT UNIQUE, created_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL, finished_at_ms INTEGER);
            INSERT INTO city_game_runs VALUES ('old-run','city-instance','city-one','game-one','player-one',NULL,'stopped',NULL,1,2,2);").unwrap();
        migrate(&db).unwrap();
        migrate(&db).unwrap();
        let row: (String, Option<String>, Option<u64>) = db.query_row("SELECT status,installation_id,city_revision FROM city_game_runs WHERE run_id='old-run'", [], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?))).unwrap();
        assert_eq!(row, ("stopped".to_owned(), None, None));
    }

    #[test]
    fn installed_run_without_recorded_city_revision_is_not_authorized() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE city_game_runs (run_id TEXT PRIMARY KEY, city_instance_id TEXT NOT NULL, city_id TEXT NOT NULL, game_id TEXT NOT NULL, player_id TEXT NOT NULL, build_id TEXT, installation_id TEXT, status TEXT NOT NULL, active_slot TEXT UNIQUE, created_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL, finished_at_ms INTEGER);
            INSERT INTO city_game_runs VALUES ('run','window','city','game','player','build','install','active','window',1,100,NULL);
            CREATE TABLE city_game_installations (installation_id TEXT PRIMARY KEY, status TEXT, city_id TEXT, game_id TEXT, build_id TEXT);
            INSERT INTO city_game_installations VALUES ('install','installed','city','game','build');").unwrap();
        migrate(&db).unwrap();
        assert_eq!(active_installed_run(&db, "window", "run", 2).unwrap_err(), "game_run_cancelled");
        let row: Option<u64> = db.query_row("SELECT city_revision FROM city_game_runs WHERE run_id='run'", [], |row| row.get(0)).unwrap();
        assert_eq!(row, None);
    }

    fn home() -> std::path::PathBuf {
        static NEXT_ID: AtomicUsize = AtomicUsize::new(0);
        std::env::temp_dir().join(format!("city-runtime-{}-{}", std::process::id(), NEXT_ID.fetch_add(1, Ordering::Relaxed)))
    }

    /// 终态行（outcome, result, reason, terminal）。
    fn settlement_row(home: &Path, run_id: &str) -> Option<(String, String, String, Option<String>)> {
        database(home).unwrap().query_row(
            "SELECT outcome,result,reason,terminal FROM city_game_run_outcomes WHERE run_id=?1", [run_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))).optional().unwrap()
    }
    fn start(home: &Path, now: u64) -> Value {
        start_run_at(home, "city-instance", &json!({"cityId":"city:one","gameId":"game.romance"}), now).unwrap()
    }

    #[test]
    fn retiring_a_city_releases_its_run_without_stopping_other_instances() {
        let home = home();
        let now = now_ms();
        let run = start(&home, now);
        let request = json!({"cityId":"city:one","gameId":"game.romance"});
        let other = start_run_at(&home, "other-instance", &request, now).unwrap();
        let preview = start_preview_run(&home, "preview-retirement", &request).unwrap();
        assert_eq!(finalize_retired_city_runs(&home, "city-instance"), Ok(1));
        assert_eq!(finalize_retired_city_runs(&home, "city-instance"), Ok(0));
        for (instance, record, expected) in [("city-instance", &run, "stopped"),
            ("other-instance", &other, "active"), ("preview-retirement", &preview, "active")] {
            assert_eq!(read_run(&home, instance, &json!({"runId":record["runId"]})).unwrap()["status"], expected);
        }
        assert_ne!(start(&home, now_ms())["runId"], run["runId"]);
        std::fs::remove_dir_all(home).unwrap();
    }
    fn commit_payload(run: &Value, clock: &Value, story_revision: &str) -> Value {
        json!({"runId":run["runId"],"operationId":"operation-1","eventId":"event-1","residentId":"resident:xia",
            "expectedStoryRevision":story_revision,"expectedClockRevision":clock["clockRevision"],
            "intent":{"kind":"invite","targetId":"place:cafe"}})
    }

    #[test]
    fn run_scoped_read_returns_committed_dialogue_and_isolates_players() {
        // N2 G-READ 验收（HB-08 前置）：玩家提交 → 经显式 run.read 读回对白；
        // 第二玩家的 Run 读不到第一玩家的对白。
        let home = home();
        let run = start(&home, 1_000);
        let clock = read_clock_at(&home, "city:one", 1_000).unwrap();
        let mut speak = commit_payload(&run, &clock, "0");
        speak["intent"] = json!({"kind":"speak","targetId":"resident:xia","text":"去咖啡馆吧？"});
        speak["eventId"] = json!("event-speak-1");
        let commit_result = commit_at(&home, "city-instance", &speak, 1_000).unwrap();
        let _ = &commit_result;
        // 显式 Run 读取（G-READ）：同一 Run 内读回状态与对白。
        let run_id = run["runId"].as_str().unwrap();
        let read = crate::creator_projects::dispatch_city_runtime(&home, "city-instance",
            "city.story.run.read", &json!({"runId":run_id})).unwrap();
        assert_eq!(read["runId"], json!(run_id));
        let dialogue = read["dialogue"].as_array().unwrap();
        assert_eq!(dialogue.len(), 1);
        assert_eq!(dialogue[0]["eventId"], "event-speak-1");
        // commit 的 storyRevision 是 sha256 摘要（digest(current:request_hash)），
        // 非零即有已提交状态；dialogue[0] 已验 eventId。
        assert!(read["storyRevision"].as_str().unwrap().starts_with("sha256:"));
        // 跨玩家隔离：同键（player 不同）读取第二玩家的 Run——不经过 start_run_at
        //（local_player 单例 + active_slot UNIQUE 使同 profile 无法双活跃 Run），
        // 用显式 story_runs 注册 + 直接构造 city_game_runs 行模拟另一玩家的 Run。
        {
            let db = database(&home).unwrap();
            db.execute("UPDATE city_game_runs SET active_slot=NULL WHERE run_id=?1", params![run_id]).unwrap();
            db.execute("INSERT INTO city_game_runs(run_id,city_instance_id,city_id,game_id,player_id,build_id,status,active_slot,created_at_ms,expires_at_ms)
                VALUES('game-run-other','city-instance','city:one','game.romance','player-2',NULL,'active','city-instance',1,99999999999999)", []).unwrap();
            crate::story_registry::migrate(&db).unwrap();
            db.execute("INSERT INTO city_game_runs(run_id,city_instance_id,city_id,game_id,player_id,build_id,status,active_slot,created_at_ms,expires_at_ms)
                VALUES('run-p2','city-instance','city:one','game.romance','player-2',NULL,'active',NULL,1,99999999999999)", []).unwrap();
            db.execute("INSERT OR IGNORE INTO story_runs(story_run_id,player_id,city_id,story_id,status,last_viewed_at_ms,created_at_ms,updated_at_ms)
                VALUES('run-p2','player-2','city:one','story.detective','active',1,1,1)", []).unwrap();
        }
        let other = crate::creator_projects::dispatch_city_runtime(&home, "city-instance",
            "city.story.run.read", &json!({"runId":"game-run-other"})).unwrap();
        assert_eq!(other["dialogue"].as_array().unwrap().len(), 0);
        // player-2 的显式 story_runs 注册行（story.detective）没有已提交事件——
        // 即使 story 同名也不会读到 player-1 的对白（作用域四元组隔离）。
        let other_explicit = crate::creator_projects::dispatch_city_runtime(&home, "city-instance",
            "city.story.run.read", &json!({"runId":"run-p2"})).unwrap();
        assert_eq!(other_explicit["dialogue"].as_array().unwrap().len(), 0);
        // 原玩家仍可读自己的对白（读取非破坏性、TTL 过期后事实仍在）。
        let own = crate::creator_projects::dispatch_city_runtime(&home, "city-instance",
            "city.story.run.read", &json!({"runId":run_id})).unwrap();
        assert_eq!(own["dialogue"].as_array().unwrap().len(), 1);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn city_run_clock_and_rule_commit_form_one_local_host_path() {
        let home = home();
        let run = start(&home, 1_000);
        // 主体统一（N3）：本地玩家 = 稳定本地主体（story run owner 同一身份）。
        assert_eq!(run["playerScope"]["playerId"], json!(crate::creator_projects::LOCAL_CREATOR_OWNER));
        let clock = read_clock_at(&home, "city:one", 1_000).unwrap();
        let first = commit_at(&home, "city-instance", &commit_payload(&run, &clock, "0"), 1_000).unwrap();
        assert_eq!(first["status"], "committed");
        let state = story_state(&home, run["playerScope"]["playerId"].as_str().unwrap(), "city:one", "game.romance").unwrap();
        assert_eq!(state["state"]["affection"], 1);
        let mut speak = commit_payload(&run, &clock, first["storyRevision"].as_str().unwrap());
        speak["operationId"] = json!("operation-speak");
        speak["eventId"] = json!("event-speak");
        speak["intent"] = json!({"kind":"speak","text":"See you Saturday."});
        commit_at(&home, "city-instance", &speak, 1_000).unwrap();
        let evidence = story_evidence(&home, run["runId"].as_str().unwrap()).unwrap();
        assert_eq!(evidence["state"]["affection"], 1);
        assert_eq!(evidence["dialogue"][0]["text"], "See you Saturday.");
        assert_eq!(read_clock_at(&home, "city:one", 2_000).unwrap()["simulationUtcMs"], 2_000);
        assert_eq!(commit_at(&home, "another-city", &commit_payload(&run, &clock, "0"), 2_000).unwrap_err(), "game_run_mismatch");
        stop_run(&home, "city-instance", &json!({"runId":run["runId"]})).unwrap();
        assert_eq!(commit_at(&home, "city-instance", &commit_payload(&run, &clock, "0"), 2_000).unwrap_err(), "game_run_cancelled");
        let restarted = start(&home, 3_000);
        assert_eq!(restarted["playerScope"]["playerId"], run["playerScope"]["playerId"]);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn city_dispatch_exposes_only_host_scoped_story_commands() {
        let home = home();
        assert_eq!(crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.game.run.start",
            &json!({"cityId":"city:one","gameId":"game.romance","playerId":"forged-player"})).unwrap_err(), "creator_method_unavailable");
        let run = crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.game.run.start",
            &json!({"cityId":"city:one","gameId":"game.romance"})).unwrap();
        let clock = crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.time.read", &json!({"cityId":"city:one"})).unwrap();
        let payload = commit_payload(&run, &clock, "0");
        let mut forged = payload.clone();
        forged["state"] = json!({"affection":99});
        assert_eq!(crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.story.commit", &forged).unwrap_err(), "creator_method_unavailable");
        let first = crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.story.commit", &payload).unwrap();
        let retry = crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.story.commit", &payload).unwrap();
        assert_eq!(retry["storyRevision"], first["storyRevision"]);
        let state = crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.story.read", &json!({"runId":run["runId"]})).unwrap();
        assert_eq!(state["state"]["affection"], 1);
        assert_eq!(crate::creator_projects::dispatch_city_runtime(&home, "city-instance", "city.story.delete", &json!({"runId":run["runId"]})).unwrap_err(), "creator_method_unavailable");
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn story_evidence_projects_committed_events_as_world_event_envelopes() {
        let home = home();
        let run = start(&home, 1_000);
        let clock = read_clock_at(&home, "city:one", 1_000).unwrap();
        // 非法信封字段（含空格）在 Runtime 入口即拒绝，不产生事件行。
        let mut invalid = commit_payload(&run, &clock, "0");
        invalid["ruleSetDigest"] = json!("bad id!");
        assert_eq!(commit_at(&home, "city-instance", &invalid, 1_000).unwrap_err(), "game_argument_invalid");
        // 携带信封字段的提交经读投影读回（legacy 行投影为 game 子集 scope）。
        let mut payload = commit_payload(&run, &clock, "0");
        payload["ruleSetDigest"] = json!("ruleset:digest-1");
        payload["causationId"] = json!("event-cause-0");
        payload["correlationId"] = json!("trace-corr-1");
        commit_at(&home, "city-instance", &payload, 1_000).unwrap();
        let evidence = story_evidence(&home, run["runId"].as_str().unwrap()).unwrap();
        let events = evidence["events"].as_array().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["eventId"], "event-1");
        assert_eq!(events[0]["type"], "invite");
        assert_eq!(events[0]["scope"]["kind"], "game");
        assert_eq!(events[0]["scope"]["gameId"], "game.romance");
        assert_eq!(events[0]["actorId"], run["playerScope"]["playerId"]);
        assert_eq!(events[0]["simulationUtcMs"], 1_000);
        assert_eq!(events[0]["ruleSetDigest"], "ruleset:digest-1");
        assert_eq!(events[0]["causationId"], "event-cause-0");
        assert_eq!(events[0]["correlationId"], "trace-corr-1");
        assert_eq!(events[0]["payload"]["kind"], "invite");
        // 信封的 expectedRevision 是行内权威 revision：作为下一次 CAS 的期望基线。
        let mut plain = commit_payload(&run, &clock, events[0]["expectedRevision"].as_str().unwrap());
        plain["operationId"] = json!("operation-plain");
        plain["eventId"] = json!("event-plain");
        commit_at(&home, "city-instance", &plain, 1_000).unwrap();
        let evidence = story_evidence(&home, run["runId"].as_str().unwrap()).unwrap();
        let plain_event = evidence["events"].as_array().unwrap().iter().find(|envelope| envelope["eventId"] == "event-plain").unwrap();
        assert!(plain_event.get("ruleSetDigest").is_none());
        assert!(plain_event.get("causationId").is_none());
        assert!(plain_event.get("correlationId").is_none());
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn clock_rollback_is_uncertain_and_does_not_repeat_ticks() {
        let home = home();
        let first = read_clock_at(&home, "city:one", 2_000).unwrap();
        let rolled_back = read_clock_at(&home, "city:one", 1_000).unwrap();
        assert_eq!(rolled_back["uncertainty"], "clock_uncertain");
        assert_eq!(rolled_back["tick"], first["tick"]);
        assert_eq!(rolled_back["simulationUtcMs"], first["simulationUtcMs"]);
        std::fs::remove_dir_all(home).ok();
    }

    fn formal_clock_row(home: &Path, city_id: &str) -> Option<(String, u64, u64, u64, String)> {
        database(home).unwrap().query_row(
            "SELECT clock_id,simulation_utc_ms,observed_utc_ms,tick,clock_revision FROM city_clocks WHERE city_id=?1", [city_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?))).optional().unwrap()
    }

    fn preview_clock_row(home: &Path, preview_id: &str) -> Option<(String, u64, u64, u64, String)> {
        database(home).unwrap().query_row(
            "SELECT clock_id,simulation_utc_ms,observed_utc_ms,tick,clock_revision FROM city_preview_clocks WHERE preview_id=?1", [preview_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?))).optional().unwrap()
    }

    #[test]
    fn preview_clock_forks_from_source_and_never_advances_formal_city_clock() {
        let home = home();
        read_clock_at(&home, "city:one", 4_000).unwrap();
        let formal_before = formal_clock_row(&home, "city:one").unwrap();
        // 派生只读正式 Clock，不推进它。
        let fork = read_preview_clock_at(&home, "preview-clock-a", "city:one", 4_000).unwrap();
        assert!(fork["clockId"].as_str().unwrap().starts_with("preview-clock"));
        assert_eq!(fork["cityId"], "city:one");
        assert_eq!(formal_clock_row(&home, "city:one").unwrap(), formal_before);
        // 推进只写 Preview 自己的行，正式行保持原值。
        let advanced = read_preview_clock_at(&home, "preview-clock-a", "city:one", 6_000).unwrap();
        assert_eq!(advanced["simulationUtcMs"], 6_000);
        let forked_row = preview_clock_row(&home, "preview-clock-a").unwrap();
        assert_eq!(forked_row.1, 6_000);
        assert_eq!(forked_row.2, 6_000);
        assert_eq!(formal_clock_row(&home, "city:one").unwrap(), formal_before);
        // Run 起始走 Preview Fork：playerScope 是 preview 身份，正式行仍不变。
        let run = start_preview_run(&home, "preview-clock-a", &json!({"cityId":"city:one","gameId":"game.romance"})).unwrap();
        assert_eq!(run["playerScope"]["kind"], "preview");
        assert!(run["playerScope"]["playerId"].as_str().unwrap().starts_with("preview-player-"));
        assert_eq!(formal_clock_row(&home, "city:one").unwrap(), formal_before);
        // 第二个 Preview 拥有独立 Fork；终态清理删除自己的 Fork，不影响另一个。
        let _ = start_preview_run(&home, "preview-clock-b", &json!({"cityId":"city:one","gameId":"game.romance"})).unwrap();
        let second = preview_clock_row(&home, "preview-clock-b");
        assert!(second.is_some());
        assert_ne!(fork["clockId"], second.unwrap().0);
        crate::creator_code_game::record_preview_state(&home, &json!({"status":"finished","previewId":"preview-clock-a","gameId":"game.romance"})).unwrap();
        assert!(preview_clock_row(&home, "preview-clock-a").is_none());
        assert!(preview_clock_row(&home, "preview-clock-b").is_some());
        // 正式面自始至终没有被 Preview 启停推进。
        assert_eq!(formal_clock_row(&home, "city:one").unwrap(), formal_before);
        assert_eq!(read_preview_clock_at(&home, "bad id!", "city:one", 1_000).unwrap_err(), "game_argument_invalid");
        std::fs::remove_dir_all(home).ok();
    }

    fn fork_clock() -> StoryClockAuthorityV1 {
        StoryClockAuthorityV1 { revision: "fork-clock-1".to_string(), tick: 1, simulation_utc_ms: 1_000 }
    }

    fn fork_commit(player: &str, operation: &str, event: &str, revision: &str) -> StoryCommitCommandV1 {
        StoryCommitCommandV1 {
            operation_id: operation.to_string(), event_id: event.to_string(),
            player_id: player.to_string(), city_id: "city:one".to_string(), game_id: "game.romance".to_string(),
            story_scope: None, resident_id: Some("resident:xia".to_string()),
            expected_story_revision: revision.to_string(), expected_clock_revision: "fork-clock-1".to_string(),
            intent: json!({"kind":"invite","targetId":"place:cafe"}), run_id: "fork-run".to_string(),
            rule_set_digest: None, causation_id: None, correlation_id: None, narrative_effects: None,
        }
    }

    /// 正式面的完整指纹：story_states / story_events / story_outbox 全部行 +
    /// 正式 Clock 行。Fork 读写路径对它的任何改写都构成 V3-21 违例。
    fn formal_story_snapshot(home: &Path) -> Value {
        let db = database(home).unwrap();
        let mut statement = db.prepare("SELECT player_id,city_id,story_id,story_run_id,revision,document_json FROM story_states ORDER BY player_id,city_id,story_id,story_run_id").unwrap();
        let states: Vec<Value> = statement.query_map([], |row| Ok(json!({
            "playerId":row.get::<_,String>(0)?,"cityId":row.get::<_,String>(1)?,"storyId":row.get::<_,String>(2)?,
            "storyRunId":row.get::<_,String>(3)?,"revision":row.get::<_,String>(4)?,"document":row.get::<_,String>(5)?})))
            .unwrap().map(|row| row.unwrap()).collect();
        let mut statement = db.prepare("SELECT event_id,rule_id,status FROM story_events ORDER BY event_id").unwrap();
        let events: Vec<Value> = statement.query_map([], |row| Ok(json!({
            "eventId":row.get::<_,String>(0)?,"ruleId":row.get::<_,String>(1)?,"status":row.get::<_,String>(2)?})))
            .unwrap().map(|row| row.unwrap()).collect();
        let mut statement = db.prepare("SELECT event_id,operation_id,status FROM story_outbox ORDER BY id").unwrap();
        let outbox: Vec<Value> = statement.query_map([], |row| Ok(json!({
            "eventId":row.get::<_,String>(0)?,"operationId":row.get::<_,String>(1)?,"status":row.get::<_,String>(2)?})))
            .unwrap().map(|row| row.unwrap()).collect();
        json!({"states":states,"events":events,"outbox":outbox,"clock":formal_clock_row(home, "city:one")})
    }

    fn story_fork_row(home: &Path, preview_id: &str) -> Option<(String, String, String, String, String, String)> {
        database(home).unwrap().query_row(
            "SELECT story_id,story_run_id,base_story_revision,city_id,player_id,fork_json FROM story_preview_forks WHERE preview_id=?1", [preview_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?))).optional().unwrap()
    }

    #[test]
    fn story_fork_copies_on_read_holds_base_and_never_touches_formal_state() {
        let home = home();
        // 正式面基线：正式 Clock 行 + 本地玩家 Story 行 + 事件/Outbox。
        read_clock_at(&home, "city:one", 1_000).unwrap();
        commit_story(&home, fork_commit("player-local", "op-f1", "event-f1", "0"), fork_clock()).unwrap();
        // Preview Run 与 Fork scope：preview 玩家的合成 Story 地址。
        let run = start_preview_run(&home, "preview-fork-a", &json!({"cityId":"city:one","gameId":"game.romance"})).unwrap();
        let player = run["playerScope"]["playerId"].as_str().unwrap().to_string();
        // 正式侧在 Fork scope 已有状态（Story 上下文注入后正式行的形态）。
        commit_story(&home, fork_commit(&player, "op-s1", "event-s1", "0"), fork_clock()).unwrap();
        let formal = crate::story_store::story_state_scoped(&home, &player, "city:one", "game.romance", "legacy-game.romance").unwrap();
        let formal_before = formal_story_snapshot(&home);
        // 首读：copy-on-read 派生快照与正式一致，派生路径零写入正式面。
        let first = read_preview_story(&home, "preview-fork-a", &json!({"runId":run["runId"]})).unwrap();
        assert_eq!(first["storyRevision"], formal["storyRevision"]);
        assert_eq!(first["state"]["affection"], 1);
        assert_eq!(formal_story_snapshot(&home), formal_before);
        let fork = story_fork_row(&home, "preview-fork-a").unwrap();
        assert_eq!(fork.0, "game.romance");
        assert_eq!(fork.1, "legacy-game.romance");
        assert_eq!(fork.2, formal["storyRevision"].as_str().unwrap());
        assert_eq!(fork.3, "city:one");
        assert_eq!(fork.4, player);
        assert_eq!(serde_json::from_str::<Value>(&fork.5).unwrap(), first);
        // 二读：仍读 Fork 行，正式不动。
        let second = read_preview_story(&home, "preview-fork-a", &json!({"runId":run["runId"]})).unwrap();
        assert_eq!(second, first);
        assert_eq!(formal_story_snapshot(&home), formal_before);
        // 正式侧推进（同一 scope 的正式提交）：Fork 仍持 base 快照，不吸收正式推进。
        let base_revision = formal["storyRevision"].as_str().unwrap().to_string();
        commit_story(&home, fork_commit(&player, "op-s2", "event-s2", &base_revision), fork_clock()).unwrap();
        assert_eq!(crate::story_store::story_state_scoped(&home, &player, "city:one", "game.romance", "legacy-game.romance").unwrap()["state"]["affection"], 2);
        let formal_after_commits = formal_story_snapshot(&home);
        let third = read_preview_story(&home, "preview-fork-a", &json!({"runId":run["runId"]})).unwrap();
        assert_eq!(third["storyRevision"], first["storyRevision"]);
        assert_eq!(third["state"]["affection"], 1);
        assert_eq!(formal_story_snapshot(&home), formal_after_commits);
        // 终态清理幂等：finished 上报删除 Fork 行，重复清理无副作用；
        // 整个 Fork 生命周期前后正式 Story/Clock/Outbox 仅由显式正式提交改变。
        crate::creator_code_game::record_preview_state(&home, &json!({"status":"finished","previewId":"preview-fork-a","gameId":"game.romance"})).unwrap();
        assert!(story_fork_row(&home, "preview-fork-a").is_none());
        forget_story_fork(&home, "preview-fork-a");
        assert!(story_fork_row(&home, "preview-fork-a").is_none());
        assert_eq!(formal_story_snapshot(&home), formal_after_commits);
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn story_fork_binding_is_per_preview_and_rejects_foreign_or_formal_runs() {
        let home = home();
        let run_a = start_preview_run(&home, "preview-fork-a", &json!({"cityId":"city:one","gameId":"game.romance"})).unwrap();
        let run_b = start_preview_run(&home, "preview-fork-b", &json!({"cityId":"city:one","gameId":"game.romance"})).unwrap();
        // 防串窗：runId 必须绑定本 Preview 的活跃 Run。
        assert_eq!(read_preview_story(&home, "preview-fork-a", &json!({"runId":run_b["runId"]})).unwrap_err(), "game_run_mismatch");
        assert_eq!(read_preview_story(&home, "preview-fork-a", &json!({"runId":"game-run-missing"})).unwrap_err(), "game_run_not_found");
        assert_eq!(read_preview_story(&home, "preview-fork-a", &json!({})).unwrap_err(), "game_argument_invalid");
        assert_eq!(read_preview_story(&home, "bad id!", &json!({"runId":run_a["runId"]})).unwrap_err(), "game_argument_invalid");
        // 空基线：preview-b 的 scope 无正式行，基线为 "0"。
        let empty = read_preview_story(&home, "preview-fork-b", &json!({"runId":run_b["runId"]})).unwrap();
        assert_eq!(empty["storyRevision"], "0");
        assert_eq!(empty["state"], json!({}));
        assert_eq!(story_fork_row(&home, "preview-fork-b").unwrap().2, "0");
        // 两个 Preview 各持独立 Fork 行，玩家 scope 互不重叠。
        let own = read_preview_story(&home, "preview-fork-a", &json!({"runId":run_a["runId"]})).unwrap();
        assert_eq!(own["storyRevision"], "0");
        assert_ne!(story_fork_row(&home, "preview-fork-a").unwrap().4, story_fork_row(&home, "preview-fork-b").unwrap().4);
        // 绑定校验（§13.1 三元）：残留 Fork 行与请求 scope 不一致时失败关闭。
        let stale = StoryForkScopeV1 { player_id: "player-other".to_string(), city_id: "city:one".to_string(),
            story_id: "game.romance".to_string(), story_run_id: "legacy-game.romance".to_string() };
        assert_eq!(read_story_fork(&home, "preview-fork-b", &stale).unwrap_err(), "game_run_mismatch");
        // 正式 Run 绑到 preview 实例名属异常路径：玩家 scope 非 preview 玩家即失败关闭。
        stop_preview_runs(&home, "preview-fork-a").unwrap();
        assert!(story_fork_row(&home, "preview-fork-a").is_none());
        assert!(story_fork_row(&home, "preview-fork-b").is_some());
        assert_eq!(read_preview_story(&home, "preview-fork-a", &json!({"runId":run_a["runId"]})).unwrap_err(), "game_run_cancelled");
        let formal_run = start_run(&home, "preview-fork-a", &json!({"cityId":"city:one","gameId":"game.romance"})).unwrap();
        assert_eq!(read_preview_story(&home, "preview-fork-a", &json!({"runId":formal_run["runId"]})).unwrap_err(), "game_run_mismatch");
        assert!(story_fork_row(&home, "preview-fork-a").is_none());
        std::fs::remove_dir_all(home).ok();
    }
}

#[cfg(test)]
mod launch_log_tests {
    use super::*;

    /// P1-a：用户决定与启动结果是两类行；Yes 之后过期 = decision=authorized + result=rejected。
    #[test]
    fn decision_and_result_are_separate_log_kinds() {
        let decision = launch_decision_line("inst", "game", "city", "authorized");
        let rejected = launch_result_line("inst", "game", "city", "rejected", "game_launch_expired", None);
        let started = launch_result_line("inst", "game", "city", "started", "ok", Some("run-1"));
        assert_eq!(decision, "decision launch installation=inst game=game city=city decision=authorized");
        assert!(!decision.contains("expired") && !decision.contains("result="));
        assert_eq!(rejected, "result launch installation=inst game=game city=city result=rejected reason=game_launch_expired");
        assert!(rejected.starts_with("result launch") && !rejected.contains("decision="));
        assert!(started.ends_with("result=started reason=ok run=run-1"));
        for label in ["authorized", "declined", "expired", "closed", "unavailable"] {
            assert!(launch_decision_line("i", "g", "c", label).starts_with("decision launch "));
        }
    }
}
