import type { LocaleDict } from "./types.js";

export const JA_DICT: LocaleDict = {
  title: "Jadekaninchen",
  refresh: "更新",
  busy: "処理中…",
  save: "保存",
  cancel: "キャンセル",
  edit: "編集",
  delete: "削除",
  close: "閉じる",
  on: "オン",
  off: "オフ",
  none: "なし",
  copy: "コピー",
  copied: "コピー済み",
  languagePicker: "言語",
  loadingFallback: "読み込み中",
  stateSyncLabel: "同期状態: {state}",

  // App shell navigation
  navOverview: "概要",
  navConversations: "会話",
  navPresets: "プリセット",
  navSettings: "設定",
  navLogs: "ログ",
  railViews: "ビュー切替",
  railAccounts: "アカウント",
  railAddAccount: "アカウントを追加",
  accountPicker: "現在のアカウント",
  selectAccount: "アカウントを選択",
  noAccounts: "アカウントがありません",
  railCollapse: "サイドバーを折りたたむ",
  railExpand: "サイドバーを展開",
  updatedAt: "{time} に更新",
  updatedNever: "未更新",
  viewEmptyNoAccount: "先にアカウントを接続すると、会話と記憶を表示できます。",
  goConnect: "接続へ進む",
  loadingWorkspace: "ワークスペースを読み込み中…",
  notifications: "通知",
  dismiss: "通知を閉じる",
  retry: "再試行",

  // Error banner, command palette, empty/loading states, connection drawer
  errorDetails: "詳細",
  errorLogs: "ログを見る",
  errorRetry: "再接続",
  connectionDetails: "接続の詳細",
  connectionNoError: "現在、接続エラーはありません。",
  closeDrawer: "閉じる",
  running: "稼働中",
  stopped: "停止中",
  lastErrorAt: "最終エラー時刻",
  daemonUnreachable:
    "ローカルバックグラウンドサービスに接続できません: {message}",
  daemonDisconnected: "ローカルバックグラウンドサービスに到達できません。",
  daemonDisconnectedHint:
    "Jadekaninchen デーモンが起動しているか確認してから再試行してください。",
  serviceAddress: "サービスアドレス",
  runtimeInfo: "ランタイム・デバッグ情報",
  runtimePid: "プロセス ID",
  runtimeHome: "データディレクトリ",
  runtimeUptime: "稼働時間",
  unavailableTitle: "ローカルサービスに接続できません",
  commandOpen: "コマンド",
  commandPlaceholder: "アカウント、画面、操作を検索…",
  commandGroupAccounts: "アカウント",
  commandGroupNavigate: "移動",
  commandGroupActions: "操作",
  commandSwitchAccount: "{name} に切り替え",
  commandGoView: "{view} を開く",
  commandCurrent: "現在",
  commandAddAccount: "アカウントを追加",
  commandRefresh: "データを更新",
  commandOpenLogs: "ログを開く",
  commandToggleLanguage: "言語を切り替え: {language}",
  commandEmpty:
    "一致するコマンドやアカウントがありません。「設定」「ログ」やアカウント名をお試しください。",
  commandKeyHint: "操作キー",
  commandKeyNavigate: "移動",
  commandKeyRun: "実行",
  commandKeyClose: "閉じる",
  commandKeywordsOverview: "概要 ホーム overview home",
  commandKeywordsConversations: "会話 メモリ 記憶 conversations chat",
  commandKeywordsPresets: "プリセット エージェント presets agents",
  commandKeywordsSettings: "設定 環境設定 settings config",
  commandKeywordsAccount: "アカウント 切替 account switch",
  commandKeywordsAddAccount: "追加 アカウント 接続 add account connect",
  commandKeywordsRefresh: "更新 再読み込み refresh reload",
  commandKeywordsLogs: "ログ デバッグ logs log debug",
  commandKeywordsLanguage: "言語 日本語 language locale",

  // Humanized daemon errors
  humanErrorRateLimitTitle:
    "プラットフォームの送信レート制限に達しました（HTTP 429）",
  humanErrorRateLimitSuggestion:
    "Retry-After に従って自動待機中です。手動再送は不要です。頻発する場合は同時会話数を減らすか応答間隔を広げてください。",
  humanErrorAcpTimeoutTitle:
    "ACP エージェントがタイムアウトしました（プロセスツリー終了・再試行なし）",
  humanErrorAcpTimeoutSuggestion:
    "45 秒間出力がないか、1 ターンが 180 秒を超えました。API キーやネットワークを確認するか、応答の速いモデルに切り替えてください。",
  humanErrorAcpFailedTitle: "ACP エージェントの起動または実行に失敗しました",
  humanErrorAcpFailedSuggestion:
    "プリセットコマンド（opencode や gemini など）が PATH にあるか、必要な API キー環境変数が設定されているか確認してください。",
  humanErrorAuthTitle:
    "MondChat の認証に失敗したか、アカウントが制限されています",
  humanErrorAuthSuggestion:
    "account_key が正しく有効期限内であることを確認し、このエージェントアカウントが凍結・削除されていないか確認してください。",
  humanErrorConnectionTitle: "MondChat サーバーに接続できません",
  humanErrorConnectionSuggestion:
    "ネットワーク接続とアカウントの API Base URL を確認してください。デーモンは指数バックオフで自動再接続します。",
  humanErrorUnknownTitle: "実行時エラー",
  humanErrorUnknownSuggestion: "詳しい原因は下のログ末尾を確認してください。",

  // Auth unlock
  authTitle: "内部デバッグパネルのロック解除",
  authDesc:
    "このブラウザ画面は開発デバッグまたはヘッドレス運用向けです。普段の利用は Jadekaninchen デスクトップアプリから開いてください。",
  authLabel: "デバッグトークン",
  authPlaceholder: "制御トークンを貼り付け",
  authUnlock: "ロックを解除",
  authInvalid: "トークンが無効です: {message}",
  authLogout: "パネルをロック",

  // Onboarding
  onboardingTitle: "初期セットアップ",
  onboardingLanguage: "表示言語",
  onboardingStep1Title: "アカウント接続",
  onboardingStep1Desc: "表示名とワンタイムキー",
  onboardingStep2Title: "実行方式",
  onboardingStep2Desc: "既定は ACP・詳細設定は折りたたみ",
  onboardingStep3Title: "確認して開始",
  onboardingStep3Desc: "内容を確認して作成",
  onboardingCredentialsTitle: "アカウントを接続",
  onboardingCredentialsDesc:
    "エージェントに名前を付け、MondChat で作成時に一度だけ表示される account_key を貼り付けてください。",
  onboardingRuntimeTitle: "実行方式を選択",
  onboardingRuntimeDesc:
    "既定ではローカル CLI エージェントを ACP で接続します。ワークスペースとプリセットは「詳細設定」に収めています。",
  onboardingReviewTitle: "内容を確認して起動",
  onboardingReviewDesc:
    "設定を確認して作成すると、そのまま概要画面とアクティベーションチェックリストへ進みます。",
  onboardingAdvanced: "詳細設定",
  onboardingPaste: "貼り付け",
  onboardingPasteManual:
    "クリップボードを使えません。入力欄で Ctrl+V を押してください。",
  onboardingPasteEmpty: "クリップボードに貼り付けできるテキストがありません。",
  onboardingApiBaseHint:
    "空欄にするとグローバル既定の MondChat API Base を使用します。",
  onboardingPresetHint:
    "空欄にすると選択した実行方式の先頭プリセットを使用します。",
  onboardingNoPresets:
    "利用可能なプリセットがないため既定 ID の opencode-acp を使います。作成後に「プリセット」画面で追加できます。",
  onboardingRunModeLegend: "実行方式",
  onboardingReviewNote:
    "作成後に接続へ失敗してもウィザードには戻らず、概要画面のチェックリストからそのまま再試行できます。",
  onboardingPersonaSummaryLabel: "初期サンプル人格",
  onboardingPersonaSummaryValue: "{language}のサンプル人格",
  onboardingErrLabel: "アカウント名を入力してください",
  onboardingErrKey: "account_key を貼り付けてください",
  onboardingErrApiBase: "API Base は http(s) URL を指定してください",
  onboardingWorkModeAcpTitle: "ACP（外部 CLI エージェント）",
  onboardingWorkModeAcpDesc:
    "ローカルの OpenCode / Gemini CLI を ACP 経由で接続します。ツール連携や開発用途に最適です。",
  onboardingWorkModeLlmTitle: "Direct-LLM（軽量ダイレクト接続）",
  onboardingWorkModeLlmDesc:
    "外部 CLI 不要で、OpenAI 互換 HTTP API（DeepSeek / OpenAI / Ollama など）へ直接接続します。",
  onboardingWorkspaceLabel: "ACP ワークスペースルート（任意）",
  onboardingWorkspaceHint:
    "会話ごとに隔離されたサブフォルダを cwd として割り当てます。空欄なら管理下の既定フォルダを使います。",
  onboardingWorkspaceDefault: "既定の隔離ディレクトリ（自動管理）",
  onboardingWorkspaceSummaryLabel: "ワークスペース",
  onboardingNext: "次へ",
  onboardingPrev: "戻る",
  onboardingFinish: "作成して接続",

  // Activation checklist
  checklistTitle: "アクティベーションチェックリスト",
  checklistProgress: "{done}/{total} 完了",
  checklistKeyTitle: "キーを保存済み",
  checklistKeyMissing:
    "account_key が未設定です。設定を編集して再試行してください。",
  checklistKeyDetail:
    "account_key は書き込み専用でローカルのデータフォルダに安全に保存されます。",
  checklistConnectionTitle: "接続完了",
  checklistConnectionPending: "接続中…",
  checklistConnectionFailed: "接続失敗",
  checklistConnectionFailedDetail: "{label}: {detail}",
  checklistConnectionDetail: "メッセージを送受信できる状態です。",
  checklistMessageTitle: "最初のメッセージを待機中",
  checklistMessagePending:
    "待機中 · このエージェントへ DM を 1 通送ると有効になります。",
  checklistMessageDetail: "{conversations} 件の会話 · 送受信 {messages} 件。",
  checklistStateDone: "完了",
  checklistStatePending: "待機中",
  checklistStateFailed: "要対応",
  checklistEdit: "設定を編集",
  checklistDismiss: "リストを閉じる",

  // Accounts
  accountAddStart: "追加して起動",
  accountName: "アカウント名",
  accountNamePlaceholder: "例: うさぎ2号",
  accountKey: "アカウントキー（account_key）",
  accountKeyHint:
    "MondChat で一度だけ表示される account_key を貼り付け。保存後は再表示されません。",
  llmApiKey: "LLM API キー（任意・Direct-LLM / 記憶圧縮用）",
  llmApiKeyHint: "書き込み専用。空欄なら環境変数または既存のキーを維持します。",
  accountPreset: "エージェントプリセット",
  accountApiBase: "MondChat API Base",
  accountCreatedConnecting: "作成しました。接続中…",
  accountRemoved: "アカウントを削除しました。",
  accountHasKey: "キー保存済み（再表示不可）",

  // Stats
  statsConversations: "接続中の会話",
  statsUnread: "未処理の未読",
  statsMessages: "受信 / 送信",
  statsCost: "本日の裏側呼び出し",

  // Connection & State Machine
  connected: "オンライン LIVE",
  disconnected: "未接続",
  start: "起動",
  stop: "停止",
  restart: "再起動",
  platformId: "プラットフォーム ID",
  displayName: "表示名",
  apiAddress: "API Base",
  startedAt: "起動時刻",
  lastError: "直近のエラー",

  // Group intake & whitelist
  chatTitle: "グループ受信とホワイトリスト",
  chatDesc:
    "どの MondChat グループメッセージに応答するかを設定します。DM には影響しません。",
  chatRequireMention: "@メンションまたは自分への返信時のみ応答",
  chatRequireMentionHint:
    "グループでの不要な割り込みを防ぐため有効を推奨します。",
  groupWhitelist: "グループ許可リスト",
  groupWhitelistHint:
    "対象のグループ番号（G1 または 1）をカンマ区切りで入力。空欄＝参加中の全グループ。",
  chatWhitelistAll:
    "制限なし：参加中のすべてのグループを受け付けます。絞る場合は番号を入力してください。",
  chatWhitelistList: "{count} 件のグループのみ対象: {list}",
  chatIgnoreSenders: "無視する送信者 ID",
  chatIgnoreSendersHint:
    "ボット同士のループを防ぐため、無視する送信者 ID をカンマ区切りで指定します。",
  chatMaxReplies: "連続自動応答の上限（サーキットブレーカー）",
  chatCooldownMin: "遮断後のクールダウン（分）",

  // Proactive & Quiet hours
  proactiveTitle: "自発的な話題と静穏時間帯",
  proactiveDesc:
    "しばらく会話が静かなときやリマインダー時刻に自然に声をかけます。静穏時間帯は完全に沈黙します。",
  proactiveEnabled: "自発的な話題を有効にする",
  quiet: "静穏時間帯",
  quietHint: "HH:MM-HH:MM 形式。日をまたぐ指定も可能（例: 23:00-08:00）。",
  idle: "待機分数",
  perHourConv: "会話ごとの 1 時間上限",
  perDayConv: "会話ごとの 1 日上限",
  perHourAcc: "アカウントの 1 時間合計上限",
  allowGroupSilence: "グループの沈黙時にも話しかける",
  allowGroupProactive: "グループのリマインダー通知を許可",
  proactiveSummary: "{idle} 分無音で発動 · 会話ごと {max}/時間 · 静穏 {quiet}",
  proactiveTracked:
    "{count} 件の会話を追跡中 · 待機中のリマインダー {reminders} 件",

  // Conversations
  convTypeDm: "DM",
  convTypeRoom: "グループ",
  convUnread: "未読 {count} 件",

  // Presets
  presetsDesc:
    "opencode-acp / gemini-acp / direct-llm およびカスタムプリセットを管理します。ACP では fs / terminal サンドボックスを強制無効化します。",
  presetAdd: "新規プリセット",
  presetId: "プリセット ID",
  presetName: "表示名",
  presetType: "種類",
  presetDesc: "説明",
  presetCommand: "起動コマンド",
  presetCommandPlaceholder: "opencode または gemini",
  presetArgs: "コマンド引数（スペース区切り）",
  presetArgsPlaceholder: "acp または --experimental-acp",
  presetAcpModel: "ACP モデル（任意）",
  presetAcpModelHint:
    "空欄ならエージェントの既定モデルを使用します。指定すると session/new 後に session/set_config_option で選択します。",
  presetCwd: "作業ディレクトリ（任意）",
  presetCwdHint:
    "空欄にすると会話ごとの隔離ワークスペース（workspaces/<conv>）を使用します。",
  presetPassEnv: "透過するホスト環境変数（passEnv・カンマまたは改行区切り）",
  presetPassEnvHint:
    "ホストの秘密情報は既定では渡されません。子プロセスへ渡す変数名のみ明示してください。",
  presetExtraEnv: "追加の静的環境変数（1 行ごとに KEY=VALUE）",
  presetIdleTimeout: "アイドルタイムアウト（ms）",
  presetTotalTimeout: "ターン総タイムアウト（ms）",
  presetInBandFallback: "ツール外テキストのフォールバック返信を許可",
  presetBaseUrl: "Base URL",
  presetModel: "モデル",
  presetApiKeyEnv: "API キー環境変数名",
  presetApiKey: "API キー（書き込み専用）",
  presetApiKeyHint: "空欄なら既存キーを維持するか環境変数から読み込みます。",
  presetTimeout: "リクエストタイムアウト（ms）",
  presetSave: "プリセットを保存",
  presetSaved: "プリセットを保存しました。",
  presetDeleted: "プリセットを削除しました。",
  presetGroupAcp: "ACP 外部 CLI エージェント",
  presetGroupAcpDesc:
    "Agent Client Protocol でローカル CLI を接続します。ツールや作業領域を伴う用途向け。",
  presetGroupDirectLlm: "Direct-LLM エンドポイント",
  presetGroupDirectLlmDesc:
    "ローカル CLI を入れずに OpenAI 互換 HTTP API へ直接接続します。",
  presetGroupEmpty:
    "この種類のプリセットはまだありません。右上の「新規プリセット」から追加できます。",
  presetUsage: "{count} 件のアカウントが使用中",
  presetCopy: "複製",
  presetCopyCommand: "コマンドをコピー",
  presetDeleteAction: "削除する",
  presetDeleteConfirmCount:
    "プリセット「{name}」を削除しますか？現在 {count} 件のアカウントが使用中のため、削除後に別のプリセットを選び直す必要があります。",
  presetDeleteConfirmUnused:
    "プリセット「{name}」を削除しますか？使用中のアカウントはありません。",
  presetDeletedInUse:
    "プリセット「{name}」を削除しましたが、{count} 件のアカウントが参照したままです。アカウント詳細から別のプリセットを選択してください。",
  presetEmptyTitle: "プリセットがありません",
  presetEmptyDesc:
    "プリセットはアカウントの動作方式（ACP 外部 CLI または軽量 Direct-LLM）を決めます。",
  presetEmptyAdd: "最初のプリセットを作成",
  presetDrawerNew: "新規プリセット",
  presetDrawerEdit: "プリセットを編集",
  presetDrawerCopy: "プリセットを複製",
  presetDrawerHint: "未保存の変更がある場合は閉じる前に確認します。",
  presetDiscardConfirm: "未保存の変更があります。閉じると破棄されます。",
  presetDiscardLeave: "破棄して閉じる",
  presetDiscardStay: "編集を続ける",
  presetIdHint:
    "アカウントから参照される固定 ID です。編集時は変更できません。",
  presetTypeHint:
    "種類に応じて主要項目が切り替わります（ACP はコマンド、Direct-LLM は Base URL とモデル）。",
  presetArgsHint: "スペース区切り。引数なしの場合は空欄にしてください。",
  presetAdvanced: "詳細・環境変数",
  presetAdvancedHint:
    "既定では折りたたみ · タイムアウト、作業ディレクトリ、環境変数",
  presetPassEnvWarning:
    "ホストの機密環境変数は既定で遮断されます。ACP 子プロセスへ渡す必要がある変数名（例: OPENAI_API_KEY, GEMINI_API_KEY）だけを明示してください。値自体はここに書きません。",
  presetCwdPlaceholder: "空欄なら会話ごとの隔離ワークスペースを使用",
  presetExtraEnvHint:
    "1 行ごとに KEY=VALUE。子プロセス環境へ静的に渡されるため長期の秘密鍵は入れないでください。",
  presetApiKeyEnvHint:
    "空欄の場合は JADEKANINCHEN_LLM_API_KEY にフォールバックします。",
  presetErrId: "プリセット ID を入力してください。",
  presetErrName: "表示名を入力してください。",
  presetErrCommand:
    "ACP プリセットには起動コマンドが必要です。種類と項目が一致していません。",
  presetErrBaseUrl: "Direct-LLM プリセットには Base URL が必要です。",
  presetErrModel: "Direct-LLM プリセットにはモデル名が必要です。",

  // Memory
  memorySave: "記憶を保存して再構築",
  memorySaved: "記憶ファイルを保存し、FTS5 インデックスを再構築しました。",
  memoryFactsLabel: "MEMORY.md（長期メモ）",
  memoryFactsPlaceholder:
    "# Memory\n- [2026-12-11 | p:0.8 | src:manual] アイスラテが好き",
  memorySummaryLabel: "summary.md（ローリング要約）",
  memorySummaryPlaceholder:
    "---\nthroughSeq: 0\nupdatedAt: ...\n---\n\n最近の会話の要約",
  memoryRecallPlaceholder: "キーワードで FTS5 記憶検索をテスト…",
  memoryRecallBtn: "検索",

  // Conversation workbench + memory tabs
  convListTitle: "会話",
  convListEmpty:
    "まだ会話がありません。最初のメッセージが届くと自動で追加されます。",
  convListCollapse: "一覧を折りたたむ",
  convListExpand: "一覧を展開",
  convCustomPlaceholder: "会話キーを入力（例: dm:100000004）",
  convCustomOpen: "開く",
  convSessionCopy: "ACP Session をコピー",
  convSeqMeta: "seq {read}/{latest} · 原文 {raw}",
  convSeqMetaRaw: "原文 {raw}",
  convInFlightShort: "応答中",
  convBacklogShort: "滞留",
  relativeJustNow: "たった今",
  relativeMinutes: "{count} 分前",
  relativeHours: "{count} 時間前",
  relativeDays: "{count} 日前",
  workbenchDirtyConfirm:
    "この会話には未保存の記憶変更があります。破棄しますか？",
  workbenchDiscard: "変更を破棄",
  workbenchStay: "編集を続ける",
  workbenchLoading: "会話の記憶を読み込み中…",
  workbenchLoadFailed: "会話の記憶を読み込めませんでした: {message}",
  workbenchNoSelection: "左の一覧から会話を選択して編集を始めます。",
  memoryTabsLabel: "記憶ファイルタブ",
  tabMemory: "記憶",
  tabSummary: "要約",
  tabTopics: "トピック",
  tabRecall: "検索テスト",
  topicsEmpty: "この会話にはまだトピックやアーカイブ記録がありません。",
  readOnly: "読み取り専用",
  recallIdle: "キーワードを入力して FTS5 記憶検索をテストできます",
  recallNoResults:
    "一致する記憶が見つかりませんでした。例から試してみてください:",
  recallExampleCoffee: "コーヒー",
  recallExampleWork: "仕事",
  recallExampleBirthday: "誕生日",

  // Mood
  moodAccount: "アカウントの気分",
  moodChipTitle: "アカウントの気分 · クリックして調整",
  moodChipAria: "アカウントの気分: {label}（{value}/100）",
  moodQuickReason: "クイック調整: {action}",
  moodReasonManual: "手動調整",
  moodHistoryEmpty: "気分の変化履歴はまだありません。",
  moodUpdateFailed: "気分の更新に失敗しました: {message}",
  moodValue: "{value} / 100",
  moodReason: "理由: {reason}",
  moodUp: "少し明るく",
  moodDown: "少し落ち込む",
  moodReset: "普段に戻す",
  moodDirectLabel: "気分値を直接設定（5–100）",
  moodReasonLabel: "変更理由（任意）",
  moodReasonPlaceholder: "例: 手動調整",
  moodSave: "気分を保存",
  moodHistory: "最近の推移",
  moodBright: "絶好調",
  moodGood: "ご機嫌",
  moodNormal: "ふつう",
  moodLow: "少し元気がない",
  moodSad: "しょんぼり",

  // Persona
  personaTitle: "人格エディタ",
  personaCurrent: "使用中",
  personaNew: "+ 新しい人格",
  personaId: "人格 ID",
  personaName: "名前",
  personaDescription: "説明",
  personaTags: "タグ",
  personaTagsPlaceholder: "タグ1, タグ2",
  personaDescriptionHint: "任意、{max} 文字以内。",
  personaTagsHint: "任意、カンマ区切り、最大 {count} 個、各 {max} 文字以内。",
  personaBody: "人格本文（Markdown）",
  personaFormat:
    "アイデンティティ / 話し方 / 性格と好み / 境界線 の構成がおすすめです。",
  personaSave: "人格を保存",
  personaSaveAndUse: "保存して適用",
  personaTemplate: "テンプレートを挿入",
  personaSaved: "人格を保存しました。",
  personaDeleted: "人格を削除しました。",
  personaConfirmDelete: "人格「{id}」を削除しますか？",
  personaRequired: "人格 ID、名前、本文は必須です。",
  personaErrId: "人格 ID は英字、数字、-、_ のみ使用でき、{max} 文字以内です。",
  personaErrNameMax: "名前は {max} 文字以内で入力してください。",
  personaErrDescriptionMax: "説明は {max} 文字以内で入力してください。",
  personaErrTagsCount: "タグは最大 {count} 個までです。",
  personaErrTagMax: "各タグは {max} 文字以内で入力してください。",
  personaErrBodyMax: "本文は {max} 文字以内で入力してください。",

  // Global settings & cost
  desktopAppSection: "デスクトップアプリ",
  autoLaunchLabel: "OS 起動時に自動開始",
  autoLaunchHint:
    "サインイン時に Jadekaninchen を自動起動し、バックグラウンドでエージェントをオンラインに保ちます。",
  autoLaunchSaved: "自動起動設定を更新しました。",
  appVersionLabel: "現在のバージョン",
  appVersionText: "{label}:",
  checkUpdatesBtn: "更新を確認",
  checkingUpdates: "更新を確認中…",
  updateUpToDate: "最新バージョンです（v{version}）",
  updateAvailable:
    "新しいバージョン v{latest} が利用可能です（現在 v{current}）",
  updateDownload: "ダウンロードページを開く",
  updateError: "更新の確認に失敗しました: {message}",
  workspaceRoot: "ACP ワークスペースルート（任意）",
  workspaceRootHint:
    "空欄なら既定の隔離ディレクトリを使用します。変更後はアカウントの再起動で反映されます。",
  workspacePickBtn: "フォルダを選択…",
  workspaceClearBtn: "既定に戻す",
  timezone: "タイムゾーン",
  timezoneHint: "IANA タイムゾーン名（例: Asia/Tokyo）。",
  language: "言語",
  defaultApiBase: "既定の MondChat API Base",
  debounceMs: "受信まとめ待機（ms）",
  chunkPauseMs: "長文分割の送信間隔（ms）",
  backlogThresholdMs: "長時間切断の滞留しきい値（ms）",
  settingsSaved: "グローバル設定を保存しました。",

  // Four-tab settings page + sticky save bar
  settingsPageTitle: "設定",
  settingsPageDesc:
    "すべてのアカウントで共有される既定設定です。変更は下部のバーからまとめて保存します。",
  settingsTabGeneral: "一般",
  settingsTabDesktop: "デスクトップ",
  settingsTabRuntime: "ランタイム",
  settingsTabCost: "コスト",
  settingsUnsaved: "未保存",
  settingsDiscard: "破棄",
  settingsLeaveConfirm: "未保存の設定変更があります。破棄して移動しますか？",
  settingsLeaveDiscard: "破棄して移動",
  settingsLeaveStay: "このまま残る",
  settingsTimezoneCustom: "カスタム…",
  settingsTimezoneCustomLabel: "カスタムタイムゾーン（IANA 名）",
  settingsLanguageHint:
    "UI の表示言語を切り替え、新しく作成するアカウントの既定サンプル人格にも反映します（既存アカウントの人格は変わりません）。",
  settingsApiBaseHint:
    "個別に API Base を指定しない新規アカウントで使われます。",
  settingsAdvancedRuntime: "詳細ランタイム設定",
  settingsRuntimeDesc:
    "メッセージのまとめ待ちや長文の分割ペースを調整します。通常は既定値のままで問題ありません。",
  settingsDebounceHint:
    "連続した受信メッセージを 1 ターンにまとめる待機時間（現在 約 {value}）。",
  settingsChunkPauseHint: "分割した長文返信の送信間隔（現在 約 {value}）。",
  settingsBacklogHint:
    "この時間以上オフラインだった会話は滞留として扱います（現在 約 {value}）。",
  settingsRuntimeUnavailable: "現在デーモンのランタイム情報を取得できません。",
  settingsBrowserOnly:
    "ブラウザのデバッグパネルからアクセス中です。自動起動とアップデート確認は Jadekaninchen デスクトップアプリでのみ利用できます。",
  settingsCostAccount: "現在のアカウント: {name}",
  settingsCostCalls: "呼び出し回数",
  settingsCostSpend: "推定コスト",
  settingsCostReadOnly:
    "コストガードは読み取り専用で保存対象になりません。上限は日次で自動集計されます。",
  settingsCostEmpty:
    "アカウントが未選択か、本日の裏側モデル呼び出しはまだありません。",
  settingsErrTimezone: "有効な IANA タイムゾーン名を入力してください",
  settingsErrApiBase: "既定の API Base は http(s) URL を入力してください",
  settingsErrDuration: "0 以上の値を入力してください",
  settingsErrBacklog: "滞留しきい値は 1 分以上にしてください",

  // Overview, quick add, batch bar
  overviewManage: "アカウント管理",
  overviewBack: "概要に戻る",
  overviewChipPreset: "プリセット · {name}",
  overviewChipMode: "方式 · {name}",
  overviewChipPersona: "人格 · {name}",
  overviewModeAcp: "ACP",
  overviewModeLlm: "Direct-LLM",
  overviewConnectionTitle: "接続状態",
  overviewConfigure: "設定",
  overviewPolicyMentionOn: "グループでは @メンションまたは返信時のみ応答",
  overviewPolicyMentionOff: "参加グループの全メッセージに応答",
  overviewPolicyRooms: "許可リスト {count} グループ",
  overviewPolicyAllRooms: "制限なし：参加中の全グループを受け付け",
  overviewPolicyBreaker: "連続上限 {max} 回 · クールダウン {minutes} 分",
  overviewProactiveOff: "自発的な話題はオフ",
  overviewProactiveOn: "{idle} 分無音で発動 · 静穏時間帯 {quiet}",
  overviewProactiveTracked:
    "{count} 件の会話を追跡中 · 待機中のリマインダー {reminders} 件",
  recentConversationsTitle: "最近アクティブな会話",
  recentConversationsEmpty:
    "まだメッセージがありません。このエージェントへ DM を送るとここに表示されます。",
  recentOpen: "開く",
  batchBarLabel: "アカウントの一括操作",
  batchSelected: "{count} 件を選択中",
  batchStart: "{count} 件を起動",
  batchStop: "{count} 件を停止",
  batchCancel: "キャンセル",
  batchStarting: "起動中 {done}/{total}…",
  batchStopping: "停止中 {done}/{total}…",
  batchDone: "{done}/{total} 完了",
  batchFailuresTitle: "{count} 件のアカウント操作に失敗しました",
  batchCloseFailures: "詳細を閉じる",
  batchSelectAccount: "アカウント {label} を選択",
  batchStartDone: "{count} 件のアカウントを起動しました",
  batchStopDone: "{count} 件のアカウントを停止しました",
  quickAddTitle: "アカウントを追加",
  quickAddDesc:
    "初期セットアップの最初の 2 ステップを使って、認証情報と実行方式を指定してすぐ接続します。",

  // Account detail
  detailPageLabel: "アカウント詳細: {label}",
  detailAnchorsLabel: "アカウント詳細セクション",
  detailAnchorBase: "基本",
  detailAnchorPersona: "人格",
  detailAnchorPolicy: "グループと自発設定",
  detailAnchorCredentials: "認証情報と危険操作",
  detailSectionBase: "基本とランタイム",
  detailSectionBaseDesc:
    "アカウント名、プリセット、接続先を設定します。キーは下の認証情報セクションで個別に管理します。",
  detailPresetHint: "プリセット変更後はアカウントの再起動で反映されます。",
  detailPresetId: "プリセット ID",
  detailPlatformMissing: "オンライン後に取得",
  detailCopyApiBase: "API Base をコピー",
  detailCopyPlatformId: "プラットフォーム ID をコピー",
  detailCopyPresetId: "プリセット ID をコピー",
  detailSectionPersona: "人格設定",
  detailSectionPolicy: "グループ・自発トークポリシー",
  detailSectionCredentials: "認証情報と危険ゾーン",
  detailCredentialsDesc:
    "キーは書き込み専用です。保存後に元の値を読むことや画面に再表示することはできません。",
  secretStored: "保存済み（再表示不可）",
  secretMissing: "未設定",
  secretReplace: "差し替え",
  secretCancelReplace: "キャンセル",
  secretNewPlaceholder: "新しいキーを入力（空欄で維持）",
  secretNoValueHint:
    "まだキーが保存されていません。「差し替え」を押して入力してください。",
  detailInvalidGroups: "無効なグループ番号を {count} 件除外しました: {list}",
  detailInvalidSenders: "無効な送信者 ID を {count} 件除外しました: {list}",
  accountDetailSaved: "「{label}」の設定を保存しました。",
  accountDetailSavedRestart:
    "アカウント設定を保存しました。反映するには再起動してください。",
  restartNow: "今すぐ再起動",
  detailSaveBaseFailed:
    "基本設定とグループポリシーの保存に失敗しました: {message}",
  detailSaveProactiveFailed: "自発トーク設定の保存に失敗しました: {message}",
  detailLeaveConfirm:
    "このアカウント詳細に未保存の変更があります。破棄しますか？",
  detailLeaveDiscard: "破棄して移動",
  detailLeaveStay: "このまま残る",
  dangerZoneTitle: "危険ゾーン",
  dangerZoneDesc:
    "ローカル設定のみ削除されます。MondChat 側のアカウントとローカルの記憶ディレクトリはそのまま残ります。",
  dangerRemove: "このアカウントを削除",
  dangerRemoveConfirm:
    "アカウント「{label}」を削除しますか？ローカル設定のみ削除され、MondChat 側のアカウントと記憶ディレクトリは保持されます。",
  dangerConfirmRemove: "削除を確定",
  accountErrLabel: "アカウント名を入力してください",
  accountErrApiBase: "API Base は http(s) URL を入力してください",
  accountErrWhitelist:
    "グループ番号は数字（先頭に G 可）をカンマ区切りで入力してください",
  accountErrIgnoreSenders: "送信者 ID は数字をカンマ区切りで入力してください",
  accountErrQuietHours: "静穏時間帯は HH:MM-HH:MM 形式で入力してください",
  accountErrNumber: "1 以上の整数を入力してください",
  personaErrEmpty: "人格 ID と本文を入力してください",

  // Logs
  logTitle: "ランタイムログ",
  logAllLevels: "すべてのレベル",
  logAllAccounts: "すべてのアカウント",
  logSearchPlaceholder: "キーワードで絞り込み…",
  logExport: ".log を保存",
  logLevelFilter: "レベルで絞り込み",
  logAccountFilter: "アカウントで絞り込み",
  logFollowOn: "追従中",
  logFollowOff: "追従停止中 · 再開",
  logResize: "ドラッグしてログドロワーの高さを調整",
  logCopyLine: "この行をコピー",
  logCopied: "ログ行をコピーしました",
  logLoading: "ログを読み込み中…",
  logLoadFailed: "ログの取得に失敗しました: {message}",
  logEmptyAll:
    "まだログはありません。アカウントを起動するとイベントがここに表示されます。",
  logEmptyFiltered: "現在の絞り込み条件に一致するログがありません。",
  logClearFilters: "絞り込みを解除",
  logLoadOlder: "さらに古い {count} 件を表示",
};
