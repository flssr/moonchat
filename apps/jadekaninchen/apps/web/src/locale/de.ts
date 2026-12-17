import type { LocaleDict } from "./types.js";

export const DE_DICT: LocaleDict = {
  title: "Jadekaninchen",
  refresh: "Aktualisieren",
  busy: "Wird ausgeführt…",
  save: "Speichern",
  cancel: "Abbrechen",
  edit: "Bearbeiten",
  delete: "Löschen",
  close: "Schließen",
  on: "Ein",
  off: "Aus",
  none: "Keine",
  copy: "Kopieren",
  copied: "Kopiert",
  languagePicker: "Sprache",
  loadingFallback: "Wird geladen",
  stateSyncLabel: "Synchronisationsstatus: {state}",

  // App shell navigation
  navOverview: "Übersicht",
  navConversations: "Gespräche",
  navPresets: "Vorlagen",
  navSettings: "Einstellungen",
  navLogs: "Protokoll",
  railViews: "Ansichten",
  railAccounts: "Konten",
  railAddAccount: "Konto hinzufügen",
  accountPicker: "Aktuelles Konto",
  selectAccount: "Konto auswählen",
  noAccounts: "Noch keine Konten",
  railCollapse: "Seitenleiste einklappen",
  railExpand: "Seitenleiste ausklappen",
  updatedAt: "Aktualisiert {time}",
  updatedNever: "Noch nicht aktualisiert",
  viewEmptyNoAccount:
    "Verbinde zuerst ein Konto, um Gespräche und Erinnerungen zu sehen.",
  goConnect: "Verbinden",
  loadingWorkspace: "Arbeitsbereich wird geladen…",
  notifications: "Benachrichtigungen",
  dismiss: "Benachrichtigung schließen",
  retry: "Erneut versuchen",

  // Error banner, command palette, empty/loading states, connection drawer
  errorDetails: "Details",
  errorLogs: "Protokoll öffnen",
  errorRetry: "Verbindung prüfen",
  connectionDetails: "Verbindungsdetails",
  connectionNoError: "Aktuell liegt kein Verbindungsfehler vor.",
  closeDrawer: "Schließen",
  running: "Aktiv",
  stopped: "Gestoppt",
  lastErrorAt: "Letzter Fehler um",
  daemonUnreachable: "Lokaler Hintergrunddienst nicht erreichbar: {message}",
  daemonDisconnected:
    "Der lokale Hintergrunddienst ist derzeit nicht erreichbar.",
  daemonDisconnectedHint:
    "Stelle sicher, dass der Jadekaninchen-Daemon läuft, und versuche es erneut.",
  serviceAddress: "Dienstadresse",
  runtimeInfo: "Laufzeit- & Debug-Infos",
  runtimePid: "Prozess-ID",
  runtimeHome: "Datenverzeichnis",
  runtimeUptime: "Laufzeit",
  unavailableTitle: "Lokaler Dienst nicht erreichbar",
  commandOpen: "Befehle",
  commandPlaceholder: "Konten, Ansichten oder Aktionen suchen…",
  commandGroupAccounts: "Konten",
  commandGroupNavigate: "Navigation",
  commandGroupActions: "Aktionen",
  commandSwitchAccount: "Zu {name} wechseln",
  commandGoView: "Zu {view} wechseln",
  commandCurrent: "Aktiv",
  commandAddAccount: "Konto hinzufügen",
  commandRefresh: "Daten aktualisieren",
  commandOpenLogs: "Protokoll öffnen",
  commandToggleLanguage: "Sprache wechseln: {language}",
  commandEmpty:
    "Kein passender Befehl oder Account. Probiere „Einstellungen“, „Protokoll“ oder einen Kontonamen.",
  commandKeyHint: "Tasten",
  commandKeyNavigate: "wählen",
  commandKeyRun: "ausführen",
  commandKeyClose: "schließen",
  commandKeywordsOverview: "übersicht start overview home",
  commandKeywordsConversations: "gespräche chat speicher conversations",
  commandKeywordsPresets: "vorlagen presets agenten",
  commandKeywordsSettings: "einstellungen konfiguration settings config",
  commandKeywordsAccount: "konto wechseln account switch",
  commandKeywordsAddAccount: "konto hinzufügen verbinden add account",
  commandKeywordsRefresh: "aktualisieren neu laden refresh reload",
  commandKeywordsLogs: "protokoll logs debug",
  commandKeywordsLanguage: "sprache deutsch language locale",

  // Humanized daemon errors
  humanErrorRateLimitTitle: "Plattform-Sendelimit erreicht (HTTP 429)",
  humanErrorRateLimitSuggestion:
    "Automatisches Backoff gemäß Retry-After ist aktiv; kein manuelles erneutes Senden nötig. Reduziere ggf. parallele Chats.",
  humanErrorAcpTimeoutTitle:
    "ACP-Agent-Zeitüberschreitung (Prozessbaum beendet, kein Neustart)",
  humanErrorAcpTimeoutSuggestion:
    "45 s ohne Ausgabe oder 180 s Gesamtlimit überschritten. Prüfe API-Schlüssel, Netzwerk oder wähle ein schnelleres Modell.",
  humanErrorAcpFailedTitle:
    "ACP-Agent konnte nicht gestartet oder ausgeführt werden",
  humanErrorAcpFailedSuggestion:
    "Prüfe, ob der Vorlagenbefehl (z. B. opencode oder gemini) im PATH liegt und erforderliche API-Key-Umgebungsvariablen gesetzt sind.",
  humanErrorAuthTitle:
    "MondChat-Authentifizierung fehlgeschlagen oder Konto eingeschränkt",
  humanErrorAuthSuggestion:
    "Prüfe, ob der account_key gültig und nicht abgelaufen ist und das Agent-Konto weder gesperrt noch gelöscht wurde.",
  humanErrorConnectionTitle: "Keine Verbindung zum MondChat-Server",
  humanErrorConnectionSuggestion:
    "Prüfe Netzwerkverbindung und API-Base-URL des Kontos; der Daemon verbindet sich automatisch mit Backoff neu.",
  humanErrorUnknownTitle: "Laufzeitfehler",
  humanErrorUnknownSuggestion:
    "Sieh dir die letzten Protokollzeilen unten für die genaue Ursache an.",

  // Auth unlock
  authTitle: "Internes Debug-Panel entsperren",
  authDesc:
    "Diese Browser-Ansicht ist nur für Debugging oder Serverbetrieb gedacht. Im Alltag öffne bitte direkt die Jadekaninchen-Desktop-App.",
  authLabel: "Debug-Token",
  authPlaceholder: "Steuerungstoken einfügen",
  authUnlock: "Panel entsperren",
  authInvalid: "Ungültiges Token: {message}",
  authLogout: "Panel sperren",

  // Onboarding
  onboardingTitle: "Ersteinrichtung",
  onboardingLanguage: "Oberflächensprache",
  onboardingStep1Title: "Konto",
  onboardingStep1Desc: "Name und Einmalschlüssel",
  onboardingStep2Title: "Laufzeitmodus",
  onboardingStep2Desc: "ACP standardmäßig; Erweitert eingeklappt",
  onboardingStep3Title: "Bestätigen",
  onboardingStep3Desc: "Prüfen und erstellen",
  onboardingCredentialsTitle: "Konto verbinden",
  onboardingCredentialsDesc:
    "Vergib einen Namen für den Agent und füge den einmalig angezeigten account_key aus MondChat ein.",
  onboardingRuntimeTitle: "Laufzeitmodus wählen",
  onboardingRuntimeDesc:
    "Standardmäßig verbindet ACP lokale CLI-Agenten; Arbeitsverzeichnis und Vorlage findest du unter Erweitert.",
  onboardingReviewTitle: "Prüfen und starten",
  onboardingReviewDesc:
    "Kontrolliere die Angaben unten. Danach öffnet sich direkt die Übersicht mit der Aktivierungs-Checkliste.",
  onboardingAdvanced: "Erweiterte Einstellungen",
  onboardingPaste: "Einfügen",
  onboardingPasteManual:
    "Zwischenablage nicht verfügbar — bitte im Feld Strg+V drücken.",
  onboardingPasteEmpty: "Die Zwischenablage enthält keinen einfügbaren Text.",
  onboardingApiBaseHint:
    "Leer lassen, um die globale Standard-API-Base von MondChat zu nutzen.",
  onboardingPresetHint:
    "Leer lassen, um die erste Vorlage des gewählten Modus zu verwenden.",
  onboardingNoPresets:
    "Keine Vorlage vorhanden; Standard-ID opencode-acp wird verwendet. Vorlagen lassen sich später ergänzen.",
  onboardingRunModeLegend: "Laufzeitmodus",
  onboardingReviewNote:
    "Schlägt die Verbindung fehl, bleibst du in der Übersicht und kannst direkt über die Checkliste erneut verbinden.",
  onboardingPersonaSummaryLabel: "Start-Beispielprofil",
  onboardingPersonaSummaryValue: "Standardprofil ({language})",
  onboardingErrLabel: "Bitte einen Kontonamen eingeben",
  onboardingErrKey: "Bitte den account_key einfügen",
  onboardingErrApiBase: "Die API Base muss eine http(s)-URL sein",
  onboardingWorkModeAcpTitle: "ACP (Externer CLI-Agent)",
  onboardingWorkModeAcpDesc:
    "Bindet lokale ACP-Tools wie OpenCode / Gemini CLI an — ideal für Werkzeuge und Coding-Workflows.",
  onboardingWorkModeLlmTitle: "Direct-LLM (Integrierter Leichtmodus)",
  onboardingWorkModeLlmDesc:
    "Ohne externe CLI direkt über jede OpenAI-kompatible HTTP-API chatten (DeepSeek / OpenAI / Ollama usw.).",
  onboardingWorkspaceLabel: "ACP-Arbeitsverzeichnis (optional)",
  onboardingWorkspaceHint:
    "Jedes Gespräch erhält einen isolierten Unterordner als cwd; leer lassen für das Standardverzeichnis.",
  onboardingWorkspaceDefault: "Verwaltetes Standard-Isolationsverzeichnis",
  onboardingWorkspaceSummaryLabel: "Arbeitsverzeichnis",
  onboardingNext: "Weiter",
  onboardingPrev: "Zurück",
  onboardingFinish: "Erstellen & verbinden",

  // Activation checklist
  checklistTitle: "Aktivierungs-Checkliste",
  checklistProgress: "{done}/{total} erledigt",
  checklistKeyTitle: "Schlüssel gespeichert",
  checklistKeyMissing:
    "Dieses Konto hat keinen account_key; bitte Konfiguration ergänzen und erneut versuchen.",
  checklistKeyDetail:
    "Der account_key wird nur geschrieben und lokal im Datenverzeichnis abgelegt.",
  checklistConnectionTitle: "Verbunden",
  checklistConnectionPending: "Verbindet…",
  checklistConnectionFailed: "Verbindung fehlgeschlagen",
  checklistConnectionFailedDetail: "{label}: {detail}",
  checklistConnectionDetail: "Bereit zum Senden und Empfangen von Nachrichten.",
  checklistMessageTitle: "Wartet auf erste Nachricht",
  checklistMessagePending:
    "Ausstehend · Sende diesem Agent eine Direktnachricht zur Aktivierung.",
  checklistMessageDetail:
    "{conversations} Gespräch(e) · {messages} Nachricht(en) ein / aus.",
  checklistStateDone: "Erledigt",
  checklistStatePending: "Offen",
  checklistStateFailed: "Prüfung nötig",
  checklistEdit: "Konfiguration bearbeiten",
  checklistDismiss: "Checkliste ausblenden",

  // Accounts
  accountAddStart: "Hinzufügen & starten",
  accountName: "Kontoname",
  accountNamePlaceholder: "z. B. Mondhase Zwei",
  accountKey: "Kontoschlüssel (account_key)",
  accountKeyHint:
    "Einmaligen account_key aus MondChat einfügen; nur schreibbar, wird nie erneut angezeigt.",
  llmApiKey: "LLM-API-Schlüssel (optional, für Direct-LLM / Komprimierung)",
  llmApiKeyHint:
    "Nur schreibbar; leer lassen für Umgebungsvariable oder bestehenden Schlüssel.",
  accountPreset: "Agent-Vorlage",
  accountApiBase: "MondChat API Base",
  accountCreatedConnecting: "Erstellt — Verbindung wird aufgebaut…",
  accountRemoved: "Konto wurde entfernt.",
  accountHasKey: "Schlüssel hinterlegt (nicht auslesbar)",

  // Stats
  statsConversations: "Gespräche",
  statsUnread: "Ungelesen",
  statsMessages: "Ein / Aus",
  statsCost: "Hintergrund-Aufrufe heute",

  // Connection & State Machine
  connected: "LIVE",
  disconnected: "Getrennt",
  start: "Starten",
  stop: "Stoppen",
  restart: "Neu starten",
  platformId: "Plattform-ID",
  displayName: "Anzeigename",
  apiAddress: "API Base",
  startedAt: "Gestartet um",
  lastError: "Letzter Fehler",

  // Group intake & whitelist
  chatTitle: "Gruppenannahme & Freigabeliste",
  chatDesc:
    "Steuert, auf welche MondChat-Gruppennachrichten geantwortet wird. Direktnachrichten bleiben unberührt.",
  chatRequireMention: "Nur bei @Erwähnung oder direkter Antwort reagieren",
  chatRequireMentionHint:
    "Empfohlen, um ungefragtes Zwischenrufen in Gruppen zu vermeiden.",
  groupWhitelist: "Gruppen-Freigabeliste",
  groupWhitelistHint:
    "Nur diese Gruppennummern (G1 oder 1), kommagetrennt; leer = alle beigetretenen Gruppen.",
  chatWhitelistAll:
    "Keine Einschränkung: alle beigetretenen Gruppen sind aktiv. Nummern eintragen zum Filtern.",
  chatWhitelistList: "Nur {count} Gruppe(n): {list}",
  chatIgnoreSenders: "Ignorierte Absender-IDs",
  chatIgnoreSendersHint:
    "Kommagetrennte Absender- oder Bot-IDs, um Bot-Schleifen zu verhindern.",
  chatMaxReplies: "Limit aufeinanderfolgender Auto-Antworten",
  chatCooldownMin: "Abkühlzeit nach Auslösung (Min.)",

  // Proactive & Quiet hours
  proactiveTitle: "Proaktive Impulse & Ruhezeiten",
  proactiveDesc:
    "Meldet sich nach längerer Stille oder bei fälligen Erinnerungen; in Ruhezeiten strikt stumm.",
  proactiveEnabled: "Proaktive Themen aktivieren",
  quiet: "Ruhezeiten",
  quietHint: "HH:MM-HH:MM, auch über Mitternacht (z. B. 23:00-08:00).",
  idle: "Wartezeit (Min.)",
  perHourConv: "Max./Std. pro Gespräch",
  perDayConv: "Max./Tag pro Gespräch",
  perHourAcc: "Max./Std. pro Konto",
  allowGroupSilence: "Proaktive Impulse bei Gruppenstille erlauben",
  allowGroupProactive: "Gruppenerinnerungen erlauben",
  proactiveSummary:
    "Nach {idle} Min. Stille · {max}/Std. pro Chat · Ruhezeit {quiet}",
  proactiveTracked:
    "{count} überwachte(s) Gespräch(e), {reminders} offene Erinnerung(en)",

  // Conversations
  convTypeDm: "Direkt",
  convTypeRoom: "Gruppe",
  convUnread: "{count} ungelesen",

  // Presets
  presetsDesc:
    "Verwalte opencode-acp / gemini-acp / direct-llm und eigene Vorlagen; ACP erzwingt deaktivierte fs-/Terminal-Sandbox.",
  presetAdd: "Neue Vorlage",
  presetId: "Vorlagen-ID",
  presetName: "Anzeigename",
  presetType: "Typ",
  presetDesc: "Beschreibung",
  presetCommand: "Startbefehl",
  presetCommandPlaceholder: "opencode oder gemini",
  presetArgs: "Argumente (leerzeichengetrennt)",
  presetArgsPlaceholder: "acp oder --experimental-acp",
  presetAcpModel: "ACP-Modell (optional)",
  presetAcpModelHint:
    "Leer lassen für das Agent-Standardmodell; gesetzt wird es nach session/new über session/set_config_option ausgewählt.",
  presetCwd: "Arbeitsverzeichnis (optional)",
  presetCwdHint:
    "Leer lassen für das isolierte Gesprächsverzeichnis (workspaces/<conv>).",
  presetPassEnv:
    "Freigegebene Host-Umgebungsvariablen (passEnv, Komma oder Zeilenumbruch)",
  presetPassEnvHint:
    "Host-Geheimnisse werden standardmäßig nicht durchgereicht; Variablennamen hier explizit auflisten.",
  presetExtraEnv:
    "Zusätzliche statische Umgebungsvariablen (KEY=VALUE pro Zeile)",
  presetIdleTimeout: "Leerlauf-Timeout (ms)",
  presetTotalTimeout: "Gesamt-Timeout pro Runde (ms)",
  presetInBandFallback: "Text-Fallback ohne Tool-Aufruf erlauben",
  presetBaseUrl: "Base URL",
  presetModel: "Modell",
  presetApiKeyEnv: "API-Key-Umgebungsvariable",
  presetApiKey: "API-Schlüssel (nur schreibbar)",
  presetApiKeyHint:
    "Leer lassen, um den vorhandenen Schlüssel oder die Umgebungsvariable zu verwenden.",
  presetTimeout: "Anfrage-Timeout (ms)",
  presetSave: "Vorlage speichern",
  presetSaved: "Vorlage gespeichert.",
  presetDeleted: "Vorlage gelöscht.",
  presetGroupAcp: "ACP Externe CLI-Agenten",
  presetGroupAcpDesc:
    "Lokale CLIs über das Agent Client Protocol — ideal für Werkzeuge und Arbeitsbereiche.",
  presetGroupDirectLlm: "Direct-LLM-Endpunkte",
  presetGroupDirectLlmDesc:
    "OpenAI-kompatible HTTP-APIs ohne lokale CLI-Installation.",
  presetGroupEmpty:
    "Noch keine Vorlage dieses Typs. Oben rechts auf „Neue Vorlage“ klicken.",
  presetUsage: "Von {count} Konto/Konten genutzt",
  presetCopy: "Duplizieren",
  presetCopyCommand: "Befehl kopieren",
  presetDeleteAction: "Löschen",
  presetDeleteConfirmCount:
    "Vorlage „{name}“ löschen? Sie wird aktuell von {count} Konto/Konten verwendet, die danach eine andere Vorlage wählen müssen.",
  presetDeleteConfirmUnused:
    "Vorlage „{name}“ löschen? Derzeit von keinem Konto genutzt.",
  presetDeletedInUse:
    "Vorlage „{name}“ wurde gelöscht, wird aber noch von {count} Konto/Konten referenziert. Bitte in den Kontodetails eine neue Vorlage wählen.",
  presetEmptyTitle: "Noch keine Vorlagen",
  presetEmptyDesc:
    "Eine Vorlage legt fest, wie ein Konto läuft: als externer ACP-CLI-Agent oder über Direct-LLM.",
  presetEmptyAdd: "Erste Vorlage anlegen",
  presetDrawerNew: "Neue Vorlage",
  presetDrawerEdit: "Vorlage bearbeiten",
  presetDrawerCopy: "Vorlage duplizieren",
  presetDrawerHint:
    "Ungesicherte Änderungen gehen nicht still verloren; beim Schließen erfolgt eine Rückfrage.",
  presetDiscardConfirm:
    "Diese Vorlage enthält ungespeicherte Änderungen, die verloren gehen.",
  presetDiscardLeave: "Verwerfen & schließen",
  presetDiscardStay: "Weiter bearbeiten",
  presetIdHint:
    "Feste Kennung für Kontoreferenzen; beim Bearbeiten unveränderlich.",
  presetTypeHint:
    "Der Typ bestimmt die Pflichtfelder: ACP nutzt einen Befehl, Direct-LLM Base URL und Modell.",
  presetArgsHint:
    "Durch Leerzeichen getrennt; leer lassen für keine Argumente.",
  presetAdvanced: "Erweitert & Umgebung",
  presetAdvancedHint:
    "Standardmäßig eingeklappt · Timeouts, Arbeitsverzeichnis und Umgebung",
  presetPassEnvWarning:
    "Host-Geheimnisse werden standardmäßig NICHT weitergegeben. Liste hier explizit die benötigten Variablennamen für den ACP-Kindprozess auf (z. B. OPENAI_API_KEY, GEMINI_API_KEY). Es werden nur Namen übergeben, niemals Werte angezeigt.",
  presetCwdPlaceholder: "Leer lassen für das isolierte Gesprächsverzeichnis",
  presetExtraEnvHint:
    "Ein KEY=VALUE pro Zeile; statisch an den Kindprozess übergeben. Keine langlebigen Geheimnisse eintragen.",
  presetApiKeyEnvHint:
    "Fällt im leeren Zustand auf JADEKANINCHEN_LLM_API_KEY zurück.",
  presetErrId: "Vorlagen-ID ist erforderlich.",
  presetErrName: "Anzeigename ist erforderlich.",
  presetErrCommand:
    "Eine ACP-Vorlage benötigt einen Startbefehl; Typ und Felder passen nicht zusammen.",
  presetErrBaseUrl: "Eine Direct-LLM-Vorlage benötigt eine Base URL.",
  presetErrModel: "Eine Direct-LLM-Vorlage benötigt ein Modell.",

  // Memory
  memorySave: "Speicher sichern & neu indizieren",
  memorySaved: "Erinnerungen gespeichert und FTS5-Index neu aufgebaut.",
  memoryFactsLabel: "MEMORY.md (Langzeitfakten)",
  memoryFactsPlaceholder:
    "# Memory\n- [2026-12-11 | p:0.8 | src:manual] Trinkt am liebsten Eiskaffee",
  memorySummaryLabel: "summary.md (Laufende Zusammenfassung)",
  memorySummaryPlaceholder:
    "---\nthroughSeq: 0\nupdatedAt: ...\n---\n\nAktuelle Gesprächszusammenfassung",
  memoryRecallPlaceholder: "Speicher mit FTS5 durchsuchen…",
  memoryRecallBtn: "Abrufen",

  // Conversation workbench + memory tabs
  convListTitle: "Gespräche",
  convListEmpty:
    "Noch keine Gespräche. Die erste Nachricht legt automatisch eines an.",
  convListCollapse: "Liste einklappen",
  convListExpand: "Liste ausklappen",
  convCustomPlaceholder: "Gesprächsschlüssel, z. B. dm:100000004",
  convCustomOpen: "Öffnen",
  convSessionCopy: "ACP-Session kopieren",
  convSeqMeta: "seq {read}/{latest} · Rohdaten {raw}",
  convSeqMetaRaw: "Rohdaten {raw}",
  convInFlightShort: "Denkt nach",
  convBacklogShort: "Rückstau",
  relativeJustNow: "gerade eben",
  relativeMinutes: "vor {count} Min.",
  relativeHours: "vor {count} Std.",
  relativeDays: "vor {count} T.",
  workbenchDirtyConfirm:
    "Dieses Gespräch hat ungespeicherte Änderungen im Speicher. Verwerfen?",
  workbenchDiscard: "Änderungen verwerfen",
  workbenchStay: "Weiter bearbeiten",
  workbenchLoading: "Gesprächsspeicher wird geladen…",
  workbenchLoadFailed:
    "Gesprächsspeicher konnte nicht geladen werden: {message}",
  workbenchNoSelection:
    "Wähle links ein Gespräch aus, um mit dem Bearbeiten zu beginnen.",
  memoryTabsLabel: "Speicherdatei-Reiter",
  tabMemory: "Speicher",
  tabSummary: "Zusammenfassung",
  tabTopics: "Themen",
  tabRecall: "Abruf",
  topicsEmpty:
    "Für dieses Gespräch wurden noch keine Themen oder Archivdaten erstellt.",
  readOnly: "Schreibgeschützt",
  recallIdle: "Suchbegriff eingeben, um den FTS5-Speicherabruf zu testen",
  recallNoResults:
    "Keine passenden Einträge gefunden. Probiere ein Beispielwort:",
  recallExampleCoffee: "Kaffee",
  recallExampleWork: "Arbeit",
  recallExampleBirthday: "Geburtstag",

  // Mood
  moodAccount: "Kontostimmung",
  moodChipTitle: "Kontostimmung · zum Anpassen klicken",
  moodChipAria: "Kontostimmung: {label}, {value}/100",
  moodQuickReason: "Schnellwahl: {action}",
  moodReasonManual: "Manuelle Anpassung",
  moodHistoryEmpty: "Noch keine Stimmungsänderungen protokolliert.",
  moodUpdateFailed: "Stimmung konnte nicht aktualisiert werden: {message}",
  moodValue: "{value} / 100",
  moodReason: "Grund: {reason}",
  moodUp: "Aufhellen",
  moodDown: "Dämpfen",
  moodReset: "Zurücksetzen",
  moodDirectLabel: "Stimmung direkt festlegen (5–100)",
  moodReasonLabel: "Grund (optional)",
  moodReasonPlaceholder: "z. B. Manuelle Anpassung",
  moodSave: "Stimmung speichern",
  moodHistory: "Letzte Änderungen",
  moodBright: "Bestens gelaunt",
  moodGood: "Gut drauf",
  moodNormal: "Ausgeglichen",
  moodLow: "Etwas bedrückt",
  moodSad: "Niedergeschlagen",

  // Persona
  personaTitle: "Profil-Editor",
  personaCurrent: "Aktiv",
  personaNew: "+ Neues Profil",
  personaId: "Profil-ID",
  personaName: "Name",
  personaDescription: "Beschreibung",
  personaTags: "Tags",
  personaTagsPlaceholder: "Tag1, Tag2",
  personaDescriptionHint: "Optional, maximal {max} Zeichen.",
  personaTagsHint:
    "Optional, durch Kommas getrennt, maximal {count} Tags mit je höchstens {max} Zeichen.",
  personaBody: "Profil-Markdown",
  personaFormat:
    "Empfohlene Abschnitte: Identität / Schreibstil / Charakter & Vorlieben / Grenzen.",
  personaSave: "Profil speichern",
  personaSaveAndUse: "Speichern & aktivieren",
  personaTemplate: "Vorlage einfügen",
  personaSaved: "Profil gespeichert.",
  personaDeleted: "Profil gelöscht.",
  personaConfirmDelete: "Profil „{id}“ wirklich löschen?",
  personaRequired: "ID, Name und Text sind erforderlich.",
  personaErrId:
    "Die Profil-ID darf nur Buchstaben, Ziffern, - und _ enthalten und höchstens {max} Zeichen lang sein.",
  personaErrNameMax: "Der Name darf höchstens {max} Zeichen lang sein.",
  personaErrDescriptionMax:
    "Die Beschreibung darf höchstens {max} Zeichen lang sein.",
  personaErrTagsCount: "Es sind höchstens {count} Tags erlaubt.",
  personaErrTagMax: "Jeder Tag darf höchstens {max} Zeichen lang sein.",
  personaErrBodyMax: "Der Text darf höchstens {max} Zeichen lang sein.",

  // Global settings & cost
  desktopAppSection: "Desktop-App",
  autoLaunchLabel: "Beim Systemstart automatisch starten",
  autoLaunchHint:
    "Startet Jadekaninchen nach der Anmeldung automatisch, damit deine Agenten online bleiben.",
  autoLaunchSaved: "Autostart-Einstellung aktualisiert.",
  appVersionLabel: "Aktuelle Version",
  appVersionText: "{label}:",
  checkUpdatesBtn: "Nach Updates suchen",
  checkingUpdates: "Suche nach Updates…",
  updateUpToDate: "Auf dem neuesten Stand (v{version})",
  updateAvailable: "Update verfügbar: v{latest} (aktuell v{current})",
  updateDownload: "Download-Seite öffnen",
  updateError: "Update-Prüfung fehlgeschlagen: {message}",
  workspaceRoot: "ACP-Arbeitsverzeichnis (optional)",
  workspaceRootHint:
    "Leer lassen für Standardverzeichnis; nach Änderung Konto neu starten.",
  workspacePickBtn: "Ordner wählen…",
  workspaceClearBtn: "Standard verwenden",
  timezone: "Zeitzone",
  timezoneHint: "IANA-Zeitzone wie Europe/Berlin.",
  language: "Sprache",
  defaultApiBase: "Standard-MondChat-API-Base",
  debounceMs: "Eingangs-Bündelung (ms)",
  chunkPauseMs: "Pause zwischen Antwortteilen (ms)",
  backlogThresholdMs: "Rückstau-Schwelle nach Trennung (ms)",
  settingsSaved: "Globale Einstellungen gespeichert.",

  // Four-tab settings page + sticky save bar
  settingsPageTitle: "Einstellungen",
  settingsPageDesc:
    "App-weite Standardwerte für alle Konten. Änderungen werden über die untere Leiste gesammelt gespeichert.",
  settingsTabGeneral: "Allgemein",
  settingsTabDesktop: "Desktop",
  settingsTabRuntime: "Laufzeit",
  settingsTabCost: "Kosten",
  settingsUnsaved: "Ungespeichert",
  settingsDiscard: "Verwerfen",
  settingsLeaveConfirm:
    "Auf dieser Seite gibt es ungespeicherte Änderungen. Verwerfen?",
  settingsLeaveDiscard: "Verwerfen & wechseln",
  settingsLeaveStay: "Bleiben",
  settingsTimezoneCustom: "Benutzerdefiniert…",
  settingsTimezoneCustomLabel: "Eigene Zeitzone (IANA-Name)",
  settingsLanguageHint:
    "Ändert die Oberflächensprache und das Standard-Beispielprofil für neu angelegte Konten; bestehende Konten bleiben unverändert.",
  settingsApiBaseHint: "Wird für neue Konten ohne eigene API Base verwendet.",
  settingsAdvancedRuntime: "Erweiterte Laufzeitparameter",
  settingsRuntimeDesc:
    "Steuert Nachrichtenbündelung und Antworttaktung; für die meisten Setups passen die Standardwerte.",
  settingsDebounceHint:
    "Wartezeit zum Bündeln aufeinanderfolgender Nachrichten vor einer Runde; aktuell ca. {value}.",
  settingsChunkPauseHint:
    "Pause zwischen Abschnitten langer Antworten; aktuell ca. {value}.",
  settingsBacklogHint:
    "Länger als diese Dauer getrennte Gespräche gelten als Rückstau; aktuell ca. {value}.",
  settingsRuntimeUnavailable:
    "Laufzeitinformationen sind derzeit nicht verfügbar.",
  settingsBrowserOnly:
    "Du nutzt das Browser-Debug-Panel; Autostart und Update-Prüfung stehen nur in der Jadekaninchen-Desktop-App zur Verfügung.",
  settingsCostAccount: "Aktuelles Konto: {name}",
  settingsCostCalls: "Aufrufe",
  settingsCostSpend: "Geschätzte Kosten",
  settingsCostReadOnly:
    "Der Kostenwächter ist schreibgeschützt und nicht Teil der Speicherleiste; Kontingente werden täglich erfasst.",
  settingsCostEmpty:
    "Kein Konto gewählt oder heute noch keine Hintergrund-Modellaufrufe.",
  settingsErrTimezone: "Bitte einen gültigen IANA-Zeitzonennamen eingeben",
  settingsErrApiBase: "Die Standard-API-Base muss eine http(s)-URL sein",
  settingsErrDuration: "Diese Dauer darf nicht negativ sein",
  settingsErrBacklog:
    "Die Rückstau-Schwelle muss mindestens eine Minute betragen",

  // Overview, quick add, batch bar
  overviewManage: "Konto verwalten",
  overviewBack: "Zur Übersicht",
  overviewChipPreset: "Vorlage · {name}",
  overviewChipMode: "Modus · {name}",
  overviewChipPersona: "Profil · {name}",
  overviewModeAcp: "ACP",
  overviewModeLlm: "Direct-LLM",
  overviewConnectionTitle: "Verbindung",
  overviewConfigure: "Konfigurieren",
  overviewPolicyMentionOn:
    "Antwortet in Gruppen nur bei @Erwähnung oder direkter Antwort",
  overviewPolicyMentionOff:
    "Antwortet auf jede Nachricht in beigetretenen Gruppen",
  overviewPolicyRooms: "{count} Gruppe(n) auf der Freigabeliste",
  overviewPolicyAllRooms:
    "Keine Freigabeliste: alle beigetretenen Gruppen aktiv",
  overviewPolicyBreaker: "Limit {max} Antworten · Pause {minutes} Min.",
  overviewProactiveOff: "Proaktive Themen sind aus",
  overviewProactiveOn: "Meldet sich nach {idle} Min. Stille · Ruhezeit {quiet}",
  overviewProactiveTracked:
    "{count} überwachte(s) Gespräch(e) · {reminders} offene Erinnerung(en)",
  recentConversationsTitle: "Zuletzt aktive Gespräche",
  recentConversationsEmpty:
    "Noch keine Nachrichten. Sende diesem Agent eine Direktnachricht, dann erscheint das Gespräch hier.",
  recentOpen: "Öffnen",
  batchBarLabel: "Stapelaktionen für Konten",
  batchSelected: "{count} ausgewählt",
  batchStart: "{count} starten",
  batchStop: "{count} stoppen",
  batchCancel: "Abbrechen",
  batchStarting: "Starte {done}/{total}…",
  batchStopping: "Stoppe {done}/{total}…",
  batchDone: "{done}/{total} fertig",
  batchFailuresTitle: "{count} Konto/Konten fehlgeschlagen",
  batchCloseFailures: "Details ausblenden",
  batchSelectAccount: "Konto {label} auswählen",
  batchStartDone: "{count} Konto/Konten gestartet",
  batchStopDone: "{count} Konto/Konten gestoppt",
  quickAddTitle: "Konto hinzufügen",
  quickAddDesc:
    "Nutzt die ersten beiden Einrichtungsschritte: Zugangsdaten eingeben, Laufzeitmodus wählen und direkt verbinden.",

  // Account detail
  detailPageLabel: "Kontodetails: {label}",
  detailAnchorsLabel: "Abschnitte der Kontodetails",
  detailAnchorBase: "Basis",
  detailAnchorPersona: "Profil",
  detailAnchorPolicy: "Gruppen & Proaktiv",
  detailAnchorCredentials: "Zugangsdaten & Gefahr",
  detailSectionBase: "Basis & Laufzeit",
  detailSectionBaseDesc:
    "Kontoname, Agent-Vorlage und Endpunkt; Schlüssel werden getrennt unter Zugangsdaten verwaltet.",
  detailPresetHint: "Konto nach dem Wechsel der Vorlage neu starten.",
  detailPresetId: "Vorlagen-ID",
  detailPlatformMissing: "Noch nicht verfügbar",
  detailCopyApiBase: "API Base kopieren",
  detailCopyPlatformId: "Plattform-Konto-ID kopieren",
  detailCopyPresetId: "Vorlagen-ID kopieren",
  detailSectionPersona: "Profil",
  detailSectionPolicy: "Gruppen- & Proaktiv-Regeln",
  detailSectionCredentials: "Zugangsdaten & Gefahrenbereich",
  detailCredentialsDesc:
    "Schlüssel sind nur schreibbar: der gespeicherte Wert kann niemals ausgelesen oder erneut angezeigt werden.",
  secretStored: "Gespeichert (nicht auslesbar)",
  secretMissing: "Nicht gesetzt",
  secretReplace: "Ersetzen",
  secretCancelReplace: "Abbrechen",
  secretNewPlaceholder: "Neuen Schlüssel eingeben (leer zum Behalten)",
  secretNoValueHint:
    "Noch kein Schlüssel hinterlegt. Klicke auf „Ersetzen“, um einen einzutragen.",
  detailInvalidGroups: "{count} ungültige Gruppennummer(n) abgelehnt: {list}",
  detailInvalidSenders: "{count} ungültige Absender-ID(s) abgelehnt: {list}",
  accountDetailSaved: "Konfiguration für „{label}“ gespeichert.",
  accountDetailSavedRestart:
    "Kontokonfiguration gespeichert; zum Anwenden neu starten.",
  restartNow: "Jetzt neu starten",
  detailSaveBaseFailed:
    "Basis- und Gruppenregeln konnten nicht gespeichert werden: {message}",
  detailSaveProactiveFailed:
    "Proaktive Einstellungen konnten nicht gespeichert werden: {message}",
  detailLeaveConfirm: "Dieses Konto hat ungespeicherte Änderungen. Verwerfen?",
  detailLeaveDiscard: "Verwerfen & verlassen",
  detailLeaveStay: "Bleiben",
  dangerZoneTitle: "Gefahrenbereich",
  dangerZoneDesc:
    "Entfernt nur die lokale Konfiguration; das MondChat-Konto und der lokale Speicherordner bleiben erhalten.",
  dangerRemove: "Dieses Konto entfernen",
  dangerRemoveConfirm:
    "Konto „{label}“ entfernen? Nur die lokale Konfiguration wird gelöscht; MondChat-Konto und Speicherordner bleiben bestehen.",
  dangerConfirmRemove: "Konto entfernen",
  accountErrLabel: "Bitte einen Kontonamen eingeben",
  accountErrApiBase: "Die API Base muss eine http(s)-URL sein",
  accountErrWhitelist:
    "Gruppennummern müssen aus Ziffern bestehen (optional mit G-Präfix), kommagetrennt",
  accountErrIgnoreSenders:
    "Absender-IDs müssen aus kommagetrennten Ziffern bestehen",
  accountErrQuietHours: "Ruhezeiten müssen dem Format HH:MM-HH:MM entsprechen",
  accountErrNumber: "Werte müssen ganze Zahlen größer oder gleich 1 sein",
  personaErrEmpty: "Profil-ID und Inhalt dürfen nicht leer sein",

  // Logs
  logTitle: "Laufzeitprotokoll",
  logAllLevels: "Alle Stufen",
  logAllAccounts: "Alle Konten",
  logSearchPlaceholder: "Nach Stichwort filtern…",
  logExport: ".log laden",
  logLevelFilter: "Nach Stufe filtern",
  logAccountFilter: "Nach Konto filtern",
  logFollowOn: "Folgt",
  logFollowOff: "Pausiert · fortsetzen",
  logResize: "Ziehen, um die Höhe des Protokolls anzupassen",
  logCopyLine: "Zeile kopieren",
  logCopied: "Protokollzeile kopiert",
  logLoading: "Protokoll wird geladen…",
  logLoadFailed: "Protokoll konnte nicht geladen werden: {message}",
  logEmptyAll:
    "Noch keine Protokolleinträge. Starte ein Konto, um Live-Ereignisse zu sehen.",
  logEmptyFiltered: "Keine Protokollzeilen entsprechen den aktuellen Filtern.",
  logClearFilters: "Filter zurücksetzen",
  logLoadOlder: "{count} ältere Zeile(n) anzeigen",
};
