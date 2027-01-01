//! Single owned UI state shared by the view, background pollers and shell hooks.

use crate::forms::*;
use crate::i18n::{self, Locale};
use crate::model::*;
use rune::{AppHandle, Image, ImageCache, TextEdit, Tray, TrayItem, WindowHandle};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ViewKey {
    Overview,
    Conversations,
    Persona,
    Presets,
    Settings,
    /// Only in builds with the call program, so it is not in [`ViewKey::ALL`].
    Calls,
}

impl ViewKey {
    pub const ALL: [ViewKey; 5] = [
        ViewKey::Overview,
        ViewKey::Conversations,
        ViewKey::Persona,
        ViewKey::Presets,
        ViewKey::Settings,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            ViewKey::Overview => "overview",
            ViewKey::Conversations => "conversations",
            ViewKey::Persona => "persona",
            ViewKey::Presets => "presets",
            ViewKey::Settings => "settings",
            ViewKey::Calls => "calls",
        }
    }

    pub fn label_key(self) -> &'static str {
        match self {
            ViewKey::Overview => "navOverview",
            ViewKey::Conversations => "navConversations",
            ViewKey::Persona => "navPersona",
            ViewKey::Presets => "navPresets",
            ViewKey::Settings => "navSettings",
            ViewKey::Calls => "navCalls",
        }
    }

    pub fn from_code(raw: &str) -> Option<ViewKey> {
        match raw.trim().to_lowercase().as_str() {
            "overview" => Some(ViewKey::Overview),
            "conversations" => Some(ViewKey::Conversations),
            "persona" => Some(ViewKey::Persona),
            "presets" => Some(ViewKey::Presets),
            "settings" => Some(ViewKey::Settings),
            "calls" if crate::model::VIDEO_CALL_PROGRAM.is_some() => Some(ViewKey::Calls),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OverviewSubView {
    Summary,
    Detail,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToastTone {
    Info,
    Error,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToastActionKind {
    OpenLogsForError,
    RestartCurrentAccount,
    Refresh,
    None,
}

#[derive(Clone, Debug)]
pub struct ToastAction {
    pub label: String,
    pub kind: ToastActionKind,
    pub account_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Toast {
    pub id: u64,
    pub message: String,
    pub tone: ToastTone,
    pub action: Option<ToastAction>,
}

#[derive(Clone, Debug, Default)]
pub struct BatchProgressView {
    pub action: String,
    pub done: usize,
    pub total: usize,
    pub failures: Vec<(String, String, String)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecoveryKind {
    Startup,
    DaemonCrashed,
}

#[derive(Clone, Debug)]
pub struct RecoveryView {
    pub kind: RecoveryKind,
    pub title: String,
    pub message: String,
    pub detail: String,
    pub log_path: String,
    pub crash_path: Option<String>,
    pub report_text: String,
}

#[derive(Clone, Debug, Default)]
pub struct RuntimeInfo {
    pub pid: u32,
    pub home_dir: String,
    pub uptime_sec: f64,
    pub version: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DaemonPhase {
    Starting,
    Running,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PendingNav {
    View(ViewKey),
    Account(String),
    AccountDetail(String),
    DetailSummary,
    PersonaGallery,
    SettingsTab(SettingsTab),
    WorkbenchConversation(String),
    HarnessProfile(String),
    HarnessNew,
    HarnessDuplicate(String),
    Guide,
}

#[derive(Clone, Debug, Default)]
pub struct PollTarget {
    pub account_id: String,
    pub logs_open: bool,
    pub logs_account_filter: String,
    pub logs_generation: u64,
}

impl PollTarget {
    pub fn new() -> Self {
        Self::default()
    }
}

/// State shared between the UI thread and background pollers.
pub struct PollShared {
    pub target: Mutex<PollTarget>,
    pub stop: AtomicBool,
    pub logs_seq: AtomicU64,
}

impl PollShared {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            target: Mutex::new(PollTarget::new()),
            stop: AtomicBool::new(false),
            logs_seq: AtomicU64::new(0),
        })
    }

    pub fn set_account(&self, account_id: &str) {
        if let Ok(mut target) = self.target.lock() {
            target.account_id = account_id.to_string();
        }
    }

    pub fn set_logs(&self, open: bool, account_filter: &str) {
        if let Ok(mut target) = self.target.lock() {
            target.logs_open = open;
            target.logs_account_filter = account_filter.to_string();
        }
        if open {
            self.logs_seq.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub fn snapshot(&self) -> PollTarget {
        self.target
            .lock()
            .map(|t| t.clone())
            .unwrap_or_else(|p| p.into_inner().clone())
    }
}

pub struct State {
    pub app_handle: Option<AppHandle<State>>,
    pub window_handle: Option<WindowHandle>,
    pub poll_shared: Arc<PollShared>,
    pub locale: Locale,
    pub theme_override: Option<bool>,
    pub user_picked_locale: bool,
    pub view: ViewKey,
    pub rail_collapsed: bool,
    pub selected_account_id: String,
    pub overview_sub_view: OverviewSubView,
    pub detail_anchor: DetailAnchor,
    pub quick_add_open: bool,
    /// Page of the first-use guide while it is running.
    pub guide_step: Option<usize>,
    pub requested_memory_conv: String,
    pub checked_accounts: BTreeSet<String>,
    pub batch_running: bool,
    pub batch_progress: Option<BatchProgressView>,
    pub pending_nav: Option<PendingNav>,
    pub command_open: bool,
    pub command_query: TextEdit,
    pub command_active: usize,
    pub locale_open: bool,
    pub account_select_open: bool,
    pub onboarding_preset_open: bool,
    pub onboarding_locale_open: bool,
    pub detail_preset_open: bool,
    pub settings_default_preset_open: bool,
    pub settings_language_open: bool,
    pub settings_timezone_open: bool,
    pub logs_account_select_open: bool,
    pub connection_open: bool,
    pub connection_busy: String,
    pub connection_error: String,
    pub close_confirm: bool,
    pub quitting: bool,
    pub recovery: Option<RecoveryView>,
    pub daemon_phase: DaemonPhase,
    pub control_url: String,
    pub control_token: String,
    pub api_error: Option<String>,
    pub account_data_error: Option<String>,
    pub last_updated_at: Option<i64>,
    pub refreshing: bool,
    pub retry_busy: bool,
    pub runtime_info: Option<RuntimeInfo>,
    pub app_version: String,
    pub status: Option<StatusResponse>,
    pub presets: Vec<PresetItem>,
    pub harness_brands: Vec<HarnessBrandMeta>,
    pub harness_probes: BTreeMap<String, HarnessProbeReport>,
    pub harness_models: BTreeMap<String, HarnessModelDiscoveryResponse>,
    pub harness_test_results: BTreeMap<String, HarnessTestResult>,
    pub selected_harness_id: String,
    pub harness_probing: bool,
    pub harness_probed_once: bool,
    pub harness_models_loading: BTreeSet<String>,
    pub harness_testing: BTreeSet<String>,
    pub config: Option<GlobalConfig>,
    pub samples: Option<BTreeMap<String, PersonaItem>>,
    pub conversations: Vec<ConversationItem>,
    pub memory_conversations: Vec<String>,
    pub personas: Option<PersonasResponse>,
    pub persona_covers: BTreeMap<String, (String, Image)>,
    pub image_cache: ImageCache,
    pub proactive: Option<ProactiveResponse>,
    pub cost: Option<CostSummary>,
    pub mood: Option<MoodResponse>,
    pub logs: Option<Vec<LogEntry>>,
    pub logs_error: String,
    pub created_start_error: Option<(String, HumanError)>,
    pub checklist_expanded: Option<String>,
    pub checklist_dismissed: BTreeSet<String>,
    pub onboarding: OnboardingForm,
    pub detail: AccountDetailForm,
    pub persona_form: PersonaForm,
    pub calls: CallsForm,
    pub settings: SettingsForm,
    pub harness_form: HarnessForm,
    pub preset_form: PresetForm,
    pub preset_confirming_delete: Option<String>,
    pub preset_notice: Option<(String, bool)>,
    pub preset_error: String,
    pub workbench: WorkbenchForm,
    pub mood_form: MoodForm,
    pub logs_form: LogsForm,
    pub toasts: Vec<Toast>,
    pub next_toast_id: u64,
    pub daemon: Option<crate::shell::DaemonHandle>,
    pub tray: Option<Tray>,
}

pub const PREF_VIEW: &str = "jadekaninchen.view";
pub const PREF_RAIL: &str = "jadekaninchen.railCollapsed";
pub const PREF_ACCOUNT: &str = "jadekaninchen.account";
pub const PREF_LOCALE: &str = "jadekaninchen.locale";
pub const PREF_GUIDE: &str = "jadekaninchen.guide";
pub const GUIDE_PENDING: &str = "pending";
pub const GUIDE_DONE: &str = "done";

/// Tray menu action ids shared by the composition-root event handler and `tray_menu`.
pub const TRAY_OPEN_ACTION: &str = "open-main";
pub const TRAY_QUIT_ACTION: &str = "quit";

/// Tray menu for a locale. The native menu is built once at install time, so
/// `apply_locale` rebuilds it from these labels whenever the active language changes.
pub fn tray_menu(locale: Locale) -> Vec<TrayItem> {
    let (open, quit) = i18n::tray_labels(locale);
    vec![
        TrayItem::action(TRAY_OPEN_ACTION, open),
        TrayItem::Separator,
        TrayItem::action(TRAY_QUIT_ACTION, quit),
    ]
}

/// The locale a fresh `State` hydrates: the persisted user pick when present,
/// else the system language. The tray installer reads this before the first
/// queued state update can run, so it must match `State::new`'s resolution.
pub fn startup_locale() -> (Locale, bool) {
    match crate::prefs::get(PREF_LOCALE).and_then(|code| Locale::from_code(&code)) {
        Some(locale) => (locale, true),
        None => (
            i18n::resolve_locale(None, &i18n::detect_system_locales()),
            false,
        ),
    }
}

impl State {
    pub fn new() -> Self {
        let (locale, user_picked_locale) = startup_locale();
        let view = crate::prefs::get(PREF_VIEW)
            .and_then(|raw| ViewKey::from_code(&raw))
            .unwrap_or(ViewKey::Overview);
        let rail_collapsed = crate::prefs::get(PREF_RAIL).as_deref() == Some("1");
        let selected_account_id = crate::prefs::get(PREF_ACCOUNT).unwrap_or_default();
        let settings = SettingsForm::default();
        let poll_shared = PollShared::new();
        Self {
            app_handle: None,
            window_handle: None,
            poll_shared,
            locale,
            theme_override: None,
            user_picked_locale,
            view,
            rail_collapsed,
            selected_account_id,
            overview_sub_view: OverviewSubView::Summary,
            detail_anchor: DetailAnchor::Base,
            quick_add_open: false,
            guide_step: (crate::prefs::get(PREF_GUIDE).as_deref() == Some(GUIDE_PENDING))
                .then_some(0),
            requested_memory_conv: String::new(),
            checked_accounts: BTreeSet::new(),
            batch_running: false,
            batch_progress: None,
            pending_nav: None,
            command_open: false,
            command_query: edit(""),
            command_active: 0,
            locale_open: false,
            account_select_open: false,
            onboarding_preset_open: false,
            onboarding_locale_open: false,
            detail_preset_open: false,
            settings_default_preset_open: false,
            settings_language_open: false,
            settings_timezone_open: false,
            logs_account_select_open: false,
            connection_open: false,
            connection_busy: String::new(),
            connection_error: String::new(),
            close_confirm: false,
            quitting: false,
            recovery: None,
            daemon_phase: DaemonPhase::Starting,
            control_url: String::new(),
            control_token: String::new(),
            api_error: None,
            account_data_error: None,
            last_updated_at: None,
            refreshing: false,
            retry_busy: false,
            runtime_info: None,
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            status: None,
            presets: Vec::new(),
            harness_brands: Vec::new(),
            harness_probes: BTreeMap::new(),
            harness_models: BTreeMap::new(),
            harness_test_results: BTreeMap::new(),
            selected_harness_id: DEFAULT_HARNESS_ID.into(),
            harness_probing: false,
            harness_probed_once: false,
            harness_models_loading: BTreeSet::new(),
            harness_testing: BTreeSet::new(),
            config: None,
            samples: None,
            conversations: Vec::new(),
            memory_conversations: Vec::new(),
            personas: None,
            persona_covers: BTreeMap::new(),
            image_cache: ImageCache::new(Arc::new(|| {})),
            proactive: None,
            cost: None,
            mood: None,
            logs: None,
            logs_error: String::new(),
            created_start_error: None,
            checklist_expanded: None,
            checklist_dismissed: BTreeSet::new(),
            onboarding: OnboardingForm::new(
                OnboardingMode::Onboarding,
                default_api_base(),
                "",
                DEFAULT_HARNESS_ID,
            ),
            detail: AccountDetailForm::default(),
            persona_form: PersonaForm::default(),
            calls: CallsForm::default(),
            settings,
            harness_form: HarnessForm::default(),
            preset_form: PresetForm::default(),
            preset_confirming_delete: None,
            preset_notice: None,
            preset_error: String::new(),
            workbench: WorkbenchForm::default(),
            mood_form: MoodForm::default(),
            logs_form: LogsForm::default(),
            toasts: Vec::new(),
            next_toast_id: 1,
            daemon: None,
            tray: None,
        }
    }

    pub fn t(&self, key: &str) -> String {
        i18n::t(self.locale, key)
    }

    pub fn tf(&self, key: &str, pairs: &[(&str, &str)]) -> String {
        i18n::tf(self.locale, key, pairs)
    }

    pub fn accounts(&self) -> &[AccountItem] {
        match &self.status {
            Some(status) => &status.accounts,
            None => &[],
        }
    }

    pub fn current_account(&self) -> Option<&AccountItem> {
        let accounts = self.accounts();
        if accounts.is_empty() {
            return None;
        }
        accounts
            .iter()
            .find(|a| a.id == self.selected_account_id)
            .or_else(|| accounts.first())
    }

    pub fn active_account_id(&self) -> String {
        self.current_account()
            .map(|a| a.id.clone())
            .unwrap_or_default()
    }

    pub fn show_onboarding(&self) -> bool {
        self.status.is_some() && self.accounts().is_empty()
    }

    /// The guide explains an account's pages, so it waits until one is there.
    pub fn guide_open(&self) -> bool {
        self.guide_step.is_some() && self.current_account().is_some()
    }

    pub fn platform_mac(&self) -> bool {
        cfg!(target_os = "macos")
    }

    pub fn push_toast(
        &mut self,
        message: impl Into<String>,
        tone: ToastTone,
        action: Option<ToastAction>,
    ) -> u64 {
        let id = self.next_toast_id;
        self.next_toast_id += 1;
        self.toasts.push(Toast {
            id,
            message: message.into(),
            tone,
            action,
        });
        while self.toasts.len() > 3 {
            self.toasts.remove(0);
        }
        if let Some(handle) = self.app_handle.clone() {
            let _ = rune::task::spawn("toast dismiss", move || {
                std::thread::sleep(std::time::Duration::from_millis(4200));
                handle.update(move |s, _| {
                    s.toasts.retain(|toast| toast.id != id);
                });
            });
        }
        id
    }

    pub fn dismiss_toast(&mut self, id: u64) {
        self.toasts.retain(|toast| toast.id != id);
    }

    pub fn open_logs_for_error(&mut self, account_id: &str) {
        self.logs_form.open = true;
        self.logs_form.level = LogLevel::Error;
        self.logs_form.preset_seq += 1;
        self.logs_form.account_filter = account_id.to_string();
        self.logs_form.limit = 80;
        self.poll_shared
            .set_logs(true, &self.logs_form.account_filter);
    }

    pub fn apply_account_data_defaults(&mut self) {
        let active = self.active_account_id();
        if let Some(status) = &self.status {
            self.runtime_info = Some(RuntimeInfo {
                pid: status.pid,
                home_dir: status.home_dir.clone(),
                uptime_sec: status.uptime_sec,
                version: status.version.clone(),
            });
            if !status.version.is_empty() {
                self.app_version = status.version.clone();
            }
        }
        self.poll_shared.set_account(&active);
    }

    pub fn prune_checked_accounts(&mut self) {
        let ids: BTreeSet<String> = self.accounts().iter().map(|a| a.id.clone()).collect();
        self.checked_accounts.retain(|id| ids.contains(id));
    }

    pub fn integration_language(&self) -> Locale {
        if self.user_picked_locale {
            return self.locale;
        }
        match &self.config {
            Some(config) => {
                crate::format::normalize_locale(Some(&config.language)).unwrap_or(self.locale)
            }
            None => self.locale,
        }
    }

    pub fn reset_account_scoped_state(&mut self) {
        self.conversations.clear();
        self.memory_conversations.clear();
        self.personas = None;
        self.persona_covers.clear();
        self.proactive = None;
        self.cost = None;
        self.mood = None;
        self.account_data_error = None;
        self.mood_form = MoodForm::default();
        self.requested_memory_conv.clear();
        self.workbench = WorkbenchForm {
            list_collapsed: self.workbench.list_collapsed,
            ..WorkbenchForm::default()
        };
        self.detail = AccountDetailForm::default();
        self.persona_form = PersonaForm::default();
    }

    pub fn select_account(&mut self, id: &str) {
        if id == self.active_account_id() {
            return;
        }
        self.selected_account_id = id.to_string();
        crate::prefs::set(PREF_ACCOUNT, id);
        self.overview_sub_view = OverviewSubView::Summary;
        self.detail_anchor = DetailAnchor::Base;
        self.pending_nav = None;
        self.checklist_expanded = None;
        self.reset_account_scoped_state();
        if let Some(account) = self.accounts().iter().find(|a| a.id == id).cloned() {
            self.detail.load(&account, None, true);
        }
        self.poll_shared.set_account(id);
    }

    /// Single write path for the active locale: the tray menu is native and
    /// built once, so a language change must relabel it explicitly.
    pub fn apply_locale(&mut self, locale: Locale) {
        if self.locale == locale {
            return;
        }
        self.locale = locale;
        if let Some(tray) = &self.tray {
            tray.set_menu(tray_menu(locale));
        }
    }

    pub fn set_locale(&mut self, locale: Locale, user_picked: bool) {
        if user_picked {
            self.user_picked_locale = true;
            crate::prefs::set(PREF_LOCALE, locale.code());
        } else if self.user_picked_locale {
            return;
        }
        self.apply_locale(locale);
    }
}

impl Default for State {
    fn default() -> Self {
        Self::new()
    }
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
