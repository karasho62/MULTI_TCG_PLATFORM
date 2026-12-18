import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { resolveLocalizedText, type LocaleCode } from "@tcg/platform-kernel";
import type { StudioErrorCode } from "../../server/studio-types.js";
import { getApiErrorInfo } from "./api.js";

export type WebErrorCode =
  | StudioErrorCode
  | "CLIENT_ERROR"
  | "HTTP_ERROR"
  | "INVALID_RESPONSE"
  | "NETWORK_ERROR"
  | "SSE_DISCONNECTED";

export const SUPPORTED_UI_LOCALES: ReadonlyArray<{
  code: LocaleCode;
  label: string;
}> = [
  { code: "en", label: "EN" },
  { code: "ja", label: "日本語" },
  { code: "zh", label: "中文" },
];

const STORAGE_KEY = "studio.ui.locale";

const UI_STRINGS = {
  "app.title": {
    en: "Multi-TCG Pack Studio",
    ja: "Multi-TCG パックスタジオ",
    zh: "Multi-TCG 卡包工坊",
  },
  "app.brand": {
    en: "Multi-TCG Pack Studio",
    ja: "Multi-TCG パックスタジオ",
    zh: "Multi-TCG 卡包工坊",
  },
  "app.skip_to_main": {
    en: "Skip to main content",
    ja: "メインコンテンツへ移動",
    zh: "跳到主内容",
  },
  "app.nav_landmark": {
    en: "Studio Navigation",
    ja: "スタジオナビゲーション",
    zh: "工坊导航",
  },
  "app.nav_tablist": {
    en: "Studio Sections",
    ja: "スタジオセクション",
    zh: "工坊模块",
  },
  "app.tab.doctor": {
    en: "Upgrade Doctor",
    ja: "アップグレード診断",
    zh: "升级诊断",
  },
  "app.tab.packs": {
    en: "Packs & Formats",
    ja: "パックとフォーマット",
    zh: "卡包与赛制",
  },
  "app.tab.studio": {
    en: "Card Studio & Inbox",
    ja: "カードスタジオ・受信箱",
    zh: "卡牌工坊与收件箱",
  },
  "app.tab.nakama": {
    en: "Live Nakama Ops",
    ja: "Nakama 運用",
    zh: "Nakama 实时运维",
  },
  "app.active_pack_label": {
    en: "Active Pack",
    ja: "選択中のパック",
    zh: "当前卡包",
  },
  "app.loading_packs": {
    en: "Loading packs...",
    ja: "パックを読み込み中...",
    zh: "正在加载卡包...",
  },
  "app.no_packs": {
    en: "No packs found",
    ja: "パックが見つかりません",
    zh: "未找到卡包",
  },
  "app.pack_option": {
    en: "{packId} ({count} cards · {source})",
    ja: "{packId} ({count}枚 · {source})",
    zh: "{packId} ({count}张 · {source})",
  },
  "app.mount_button": {
    en: "+ Mount External Pack",
    ja: "+ 外部パックをマウント",
    zh: "+ 挂载外部卡包",
  },
  "app.settings_button": {
    en: "Settings",
    ja: "設定",
    zh: "设置",
  },
  "app.locale_label": {
    en: "UI Language",
    ja: "表示言語",
    zh: "界面语言",
  },
  "app.nakama_pill": {
    en: "Nakama: {state}",
    ja: "Nakama: {state}",
    zh: "Nakama: {state}",
  },
  "app.nakama_pill_aria": {
    en: "Nakama status: {state}. View Live Nakama Operations",
    ja: "Nakama 状態: {state}。Nakama 運用画面を表示",
    zh: "Nakama 状态: {state}。查看实时运维",
  },
  "app.boundary_title": {
    en: "Studio Panel Encountered a Render Error",
    ja: "スタジオ画面の描画エラーが発生しました",
    zh: "工坊面板渲染发生错误",
  },
  "app.boundary_message": {
    en: "Unexpected rendering failure in this tab. Resetting the view recovers safely.",
    ja: "このタブで予期しない描画エラーが発生しました。ビューをリセットして回復できます。",
    zh: "当前标签页出现意外渲染错误，可安全重置视图恢复。",
  },
  "app.boundary_reset": {
    en: "Reset Panel",
    ja: "パネルをリセット",
    zh: "重置面板",
  },
  "app.mount_success": {
    en: "Mounted pack {packId}.",
    ja: "パック {packId} をマウントしました。",
    zh: "已挂载卡包 {packId}。",
  },
  "app.mount_modal.title": {
    en: "Mount External Game Pack",
    ja: "外部ゲームパックをマウント",
    zh: "挂载外部游戏卡包",
  },
  "app.mount_modal.path_label": {
    en: "External Pack Directory Path",
    ja: "外部パックディレクトリパス",
    zh: "外部卡包目录路径",
  },
  "app.mount_modal.submit": {
    en: "Mount Pack",
    ja: "パックをマウント",
    zh: "挂载卡包",
  },
  "app.mount_modal.submitting": {
    en: "Mounting...",
    ja: "マウント中...",
    zh: "正在挂载...",
  },
  "app.settings_modal.title": {
    en: "Local Studio Settings",
    ja: "ローカルスタジオ設定",
    zh: "本地工坊设置",
  },
  "app.settings_modal.saved": {
    en: "Settings saved to .studio.local.json.",
    ja: "設定を .studio.local.json に保存しました。",
    zh: "设置已保存到 .studio.local.json。",
  },
  "app.settings_modal.save": {
    en: "Save Settings",
    ja: "設定を保存",
    zh: "保存设置",
  },
  "app.settings_modal.saving": {
    en: "Saving...",
    ja: "保存中...",
    zh: "正在保存...",
  },
  "app.settings_modal.godot_dir": {
    en: "Godot User Asset Packs Directory",
    ja: "Godot アセットパックディレクトリ",
    zh: "Godot 资源包目录",
  },
  "app.settings_modal.nakama_url": {
    en: "Nakama HTTP Endpoint",
    ja: "Nakama HTTP エンドポイント",
    zh: "Nakama HTTP 地址",
  },
  "app.settings_modal.nakama_console": {
    en: "Nakama Console URL",
    ja: "Nakama コンソール URL",
    zh: "Nakama 控制台 URL",
  },
  "app.settings_modal.nakama_key": {
    en: "Nakama Server Key Override (Optional)",
    ja: "Nakama サーバーキー上書き (任意)",
    zh: "Nakama 服务密钥覆盖 (可选)",
  },
  "app.settings_modal.clear_key": {
    en: "Clear Saved Nakama Server Key",
    ja: "保存済み Nakama サーバーキーを削除",
    zh: "清除已保存的 Nakama 密钥",
  },
  "app.settings_modal.llm_provider": {
    en: "LLM Provider",
    ja: "LLM プロバイダー",
    zh: "LLM 提供商",
  },
  "app.settings_modal.llm_base_url": {
    en: "LLM API Base URL",
    ja: "LLM API ベース URL",
    zh: "LLM API 基础 URL",
  },
  "app.settings_modal.llm_model": {
    en: "Model Name",
    ja: "モデル名",
    zh: "模型名称",
  },
  "app.settings_modal.llm_key_env": {
    en: "API Key Environment Variable",
    ja: "API キー環境変数",
    zh: "API 密钥环境变量",
  },
  "app.settings_modal.clear_llm_key": {
    en: "Clear Saved Local LLM Key",
    ja: "保存済みローカル LLM キーを削除",
    zh: "清除已保存的本地 LLM 密钥",
  },
  "app.settings_modal.llm_api_key": {
    en: "Local API Key Override (Optional)",
    ja: "ローカル API キー上書き (任意)",
    zh: "本地 API 密钥覆盖 (可选)",
  },
  "app.settings_modal.key_saved": {
    en: "•••••••• (saved locally)",
    ja: "•••••••• (ローカル保存済み)",
    zh: "•••••••• (已本地保存)",
  },
  "app.settings_modal.key_empty": {
    en: "Leave blank to use env var",
    ja: "環境変数を使用する場合は空欄",
    zh: "留空则使用环境变量",
  },
  "common.save": { en: "Save", ja: "保存", zh: "保存" },
  "common.close": { en: "Close", ja: "閉じる", zh: "关闭" },
  "common.cancel": { en: "Cancel", ja: "キャンセル", zh: "取消" },
  "common.retry": { en: "Retry", ja: "再試行", zh: "重试" },
  "common.dismiss": { en: "Dismiss", ja: "閉じる", zh: "关闭" },
  "common.refresh": { en: "Refresh", ja: "更新", zh: "刷新" },
  "common.copy": { en: "Copy", ja: "コピー", zh: "复制" },
  "common.copied": { en: "Copied", ja: "コピー済み", zh: "已复制" },
  "common.loading": { en: "Loading...", ja: "読み込み中...", zh: "加载中..." },
  "common.none": { en: "None", ja: "なし", zh: "无" },
  "common.online": { en: "ONLINE", ja: "オンライン", zh: "在线" },
  "common.offline": { en: "OFFLINE", ja: "オフライン", zh: "离线" },
  "common.trusted": { en: "Trusted", ja: "信頼済み", zh: "已信任" },
  "common.untrusted": { en: "Untrusted", ja: "未信頼", zh: "未信任" },
  "common.stream.jump_latest": {
    en: "Jump to Latest",
    ja: "最新行へ移動",
    zh: "跳至最新",
  },
  "common.stream.reconnect": {
    en: "Reconnect Stream",
    ja: "ストリーム再接続",
    zh: "重连流",
  },
  "common.stream.reconnecting": {
    en: "Reconnecting ({attempt}/3)...",
    ja: "再接続中 ({attempt}/3)...",
    zh: "重连中 ({attempt}/3)...",
  },
  "common.json.show_more": {
    en: "+16 KB",
    ja: "+16 KB",
    zh: "+16 KB",
  },
  "common.json.show_full": {
    en: "Show Full JSON",
    ja: "すべて表示",
    zh: "显示全部 JSON",
  },
  "common.json.collapse": {
    en: "Collapse",
    ja: "折りたたむ",
    zh: "折叠",
  },
  "common.json.expand": {
    en: "Expand",
    ja: "展開",
    zh: "展开",
  },
  "doctor.title": {
    en: "Platform Upgrade & Health Doctor",
    ja: "プラットフォーム診断・アップグレード検査",
    zh: "平台升级与健康诊断",
  },
  "doctor.refresh": {
    en: "Refresh Checks",
    ja: "診断を再実行",
    zh: "刷新检查",
  },
  "doctor.scanning": {
    en: "Scanning...",
    ja: "スキャン中...",
    zh: "扫描中...",
  },
  "doctor.live_console": {
    en: "Live Job Console",
    ja: "ライブジョブコンソール",
    zh: "实时任务控制台",
  },
  "doctor.checks_refreshed": {
    en: "Platform checks refreshed ({checks} checks, {packs} packs).",
    ja: "診断を更新しました ({checks}件の検査, {packs}パック)。",
    zh: "已刷新平台检查 ({checks} 项检查, {packs} 个卡包)。",
  },
  "doctor.trust_updated": {
    en: "Pack {packId} script trust set to {state}.",
    ja: "パック {packId} のスクリプト信頼を {state} に設定しました。",
    zh: "已将卡包 {packId} 的脚本信任设为 {state}。",
  },
  "packs.mounted_title": {
    en: "Mounted Packs ({count})",
    ja: "マウント済みパック ({count})",
    zh: "已挂载卡包 ({count})",
  },
  "packs.stage_all": {
    en: "Stage All Built Packs to Nakama",
    ja: "ビルド済みパックを Nakama へステージ",
    zh: "同步所有已构建卡包到 Nakama",
  },
  "packs.job_console": {
    en: "Pack Job Console",
    ja: "パックジョブコンソール",
    zh: "卡包任务控制台",
  },
  "packs.subtab.formats": {
    en: "Formats, Banlists & Overrides",
    ja: "フォーマット・禁止制限・上書き",
    zh: "赛制、禁限表与覆盖",
  },
  "packs.subtab.presets": {
    en: "Presets & Deck Validator",
    ja: "プリセット・デッキ検証",
    zh: "预设与卡组校验",
  },
  "packs.subtab.board": {
    en: "Board Topology",
    ja: "盤面トポロジー",
    zh: "棋盘拓扑",
  },
  "packs.empty_formats": {
    en: "No formats declared in this manifest.",
    ja: "マニフェストにフォーマットが定義されていません。",
    zh: "清单中未定义赛制。",
  },
  "packs.empty_presets": {
    en: "No preset decks declared in this manifest.",
    ja: "マニフェストにプリセットデッキがありません。",
    zh: "清单中未定义预设卡组。",
  },
  "nakama.no_packs": {
    en: "No packs mounted on Nakama.",
    ja: "Nakama にマウントされたパックはありません。",
    zh: "Nakama 上尚未挂载卡包。",
  },
  "nakama.announced.refreshed": {
    en: "Nakama status refreshed ({count} packs).",
    ja: "Nakama 状態を更新しました ({count}パック)。",
    zh: "已刷新 Nakama 状态 ({count} 个卡包)。",
  },
  "nakama.announced.replays_reloaded": {
    en: "Loaded {count} device replays.",
    ja: "リプレイを {count} 件読み込みました。",
    zh: "已加载 {count} 条设备回放。",
  },
  "nakama.announced.loaded_room": {
    en: "Loaded room {code}.",
    ja: "ルーム {code} を読み込みました。",
    zh: "已加载房间 {code}。",
  },
  "nakama.announced.loaded_series": {
    en: "Loaded team series {code}.",
    ja: "チームシリーズ {code} を読み込みました。",
    zh: "已加载团队系列赛 {code}。",
  },
  "nakama.announced.loaded_pack": {
    en: "Loaded Nakama pack {packId}.",
    ja: "Nakama パック {packId} を読み込みました。",
    zh: "已加载 Nakama 卡包 {packId}。",
  },
  "nakama.announced.loaded_replay": {
    en: "Loaded replay {replayId}.",
    ja: "リプレイ {replayId} を読み込みました。",
    zh: "已加载回放 {replayId}。",
  },
  "nakama.announced.copied": {
    en: "Copied value to clipboard.",
    ja: "クリップボードにコピーしました。",
    zh: "已复制内容到剪贴板。",
  },
  "studio.attention_filters": {
    en: "Quick Attention Filters",
    ja: "クイック注目フィルタ",
    zh: "快速关注筛选",
  },
  "studio.with_art_label": {
    en: "Include Card Art",
    ja: "カード画像を含める",
    zh: "包含卡图",
  },
  "studio.dry_run_label": {
    en: "Dry-run LLM",
    ja: "LLM ドライラン",
    zh: "LLM 试运行",
  },
  "studio.preview_locale_group": {
    en: "Card Preview Locale",
    ja: "カード表示言語",
    zh: "卡牌预览语言",
  },
  "studio.fallback_en": {
    en: "Fallback: EN",
    ja: "フォールバック: EN",
    zh: "回退: EN",
  },
  "studio.no_rules_text": {
    en: "(No rules text)",
    ja: "(効果テキストなし)",
    zh: "(无规则文本)",
  },
  "studio.results_announced": {
    en: "Showing {shown} of {filtered} matching cards (page {page} of {totalPages}).",
    ja: "一致 {filtered} 件中 {shown} 件を表示中 ({page}/{totalPages}ページ)。",
    zh: "当前显示 {filtered} 张匹配卡牌中的 {shown} 张 (第 {page}/{totalPages} 页)。",
  },
  "studio.locks_group": {
    en: "Manual Override Locks",
    ja: "手動上書きロック",
    zh: "手动覆盖锁定字段",
  },
  "studio.lock.declarativeSpec": {
    en: "Declarative Spec",
    ja: "宣言的スペック",
    zh: "声明式规范",
  },
  "studio.lock.scriptSnippet": {
    en: "TypeScript Script",
    ja: "TypeScript スクリプト",
    zh: "TypeScript 脚本",
  },
  "studio.lock.status": {
    en: "Review Status",
    ja: "レビュー状態",
    zh: "审核状态",
  },
  "studio.lock.engineMode": {
    en: "Engine Mode",
    ja: "エンジンモード",
    zh: "引擎模式",
  },
  "studio.proposals_region": {
    en: "Pending Compiler Proposals",
    ja: "保留中のコンパイラ提案",
    zh: "待处理的编译建议",
  },
  "studio.audit_json_region": {
    en: "Custom Audit Command Output",
    ja: "カスタム監査コマンド出力",
    zh: "自定义审计命令输出",
  },
  "studio.import_modal.title": {
    en: "Import Agent Batch Drafts",
    ja: "エージェント一括下書きをインポート",
    zh: "导入代理批量草稿",
  },
  "studio.emit_modal.title": {
    en: "Emitted Card Handler Code",
    ja: "生成されたカードハンドラコード",
    zh: "生成的卡牌逻辑代码",
  },
  "err.cta.reload_drafts": {
    en: "Reload Latest Drafts",
    ja: "最新の下書きを再読込",
    zh: "重新加载最新草稿",
  },
  "err.cta.trust_pack": {
    en: "Trust Pack Scripts",
    ja: "パックスクリプトを信頼",
    zh: "信任卡包脚本",
  },
  "err.cta.open_settings": {
    en: "Open Settings",
    ja: "設定を開く",
    zh: "打开设置",
  },
} as const satisfies Record<string, Record<LocaleCode, string>>;

export type UiMessageKey = keyof typeof UI_STRINGS;

const ERROR_MESSAGES: Record<WebErrorCode, Record<LocaleCode, string>> = {
  ART_NOT_FOUND: {
    en: "Card artwork file was not found.",
    ja: "カード画像ファイルが見つかりません。",
    zh: "未找到卡牌图像文件。",
  },
  AUDIT_COMMAND_UNCONFIGURED: {
    en: "Custom audit command is not configured for this pack.",
    ja: "このパックのカスタム監査コマンドが未設定です。",
    zh: "此卡包未配置自定义审计命令。",
  },
  BATCH_NOT_FOUND: {
    en: "Agent batch record was not found.",
    ja: "エージェントバッチ記録が見つかりません。",
    zh: "未找到代理批量记录。",
  },
  BOARD_NOT_FOUND: {
    en: "Board topology file was not found.",
    ja: "盤面トポロジーファイルが見つかりません。",
    zh: "未找到棋盘拓扑文件。",
  },
  CARD_IDS_REQUIRED: {
    en: "Select or provide at least one card ID.",
    ja: "少なくとも1つのカードIDを指定してください。",
    zh: "请至少选择一个或提供一个卡牌 ID。",
  },
  CARD_NOT_FOUND: {
    en: "Requested card ID does not exist in this pack.",
    ja: "指定されたカードIDはこのパックに存在しません。",
    zh: "卡包中不存在指定的卡牌 ID。",
  },
  CLIENT_ERROR: {
    en: "Unexpected client error while processing studio state.",
    ja: "スタジオ処理中に予期しないクライアントエラーが発生しました。",
    zh: "处理工坊状态时发生客户端错误。",
  },
  CSRF_ORIGIN_REJECTED: {
    en: "Request blocked due to an untrusted origin header.",
    ja: "信頼されないオリジンヘッダのためリクエストが拒否されました。",
    zh: "由于请求来源不受信任，操作已被拒绝。",
  },
  DUPLICATE_FORMAT: {
    en: "A format with that ID already exists.",
    ja: "同じフォーマットIDがすでに存在します。",
    zh: "已存在相同 ID 的赛制。",
  },
  DUPLICATE_PRESET: {
    en: "A preset deck with that ID already exists.",
    ja: "同じプリセットIDがすでに存在します。",
    zh: "已存在相同 ID 的预设卡组。",
  },
  DUPLICATE_ZONE_ID: {
    en: "Duplicate zone ID found in board topology.",
    ja: "盤面トポロジーに重複したゾーンIDがあります。",
    zh: "棋盘拓扑中存在重复的区域 ID。",
  },
  EMPTY_BATCH: {
    en: "No cards matched this batch operation.",
    ja: "バッチ処理に一致するカードがありません。",
    zh: "没有卡牌匹配此批量操作。",
  },
  FORMAT_NOT_FOUND: {
    en: "Requested format ID was not found.",
    ja: "指定されたフォーマットIDが見つかりません。",
    zh: "未找到指定的赛制 ID。",
  },
  HOOK_OPTION_UNSUPPORTED: {
    en: "Requested hook option is not enabled in studio.config.json.",
    ja: "指定されたフックオプションは studio.config.json で有効化されていません。",
    zh: "studio.config.json 未启用所请求的钩子选项。",
  },
  HOOK_UNCONFIGURED: {
    en: "Pack hook command is not configured.",
    ja: "パックフックコマンドが設定されていません。",
    zh: "未配置卡包钩子命令。",
  },
  HTTP_ERROR: {
    en: "Studio server returned an error response.",
    ja: "スタジオサーバーがエラー応答を返しました。",
    zh: "工坊服务端返回了错误响应。",
  },
  INBOX_FILE_NOT_FOUND: {
    en: "Inbox source file was not found.",
    ja: "受信箱ファイルが見つかりません。",
    zh: "未找到收件箱文件。",
  },
  INTERNAL_ERROR: {
    en: "Internal studio server error occurred.",
    ja: "スタジオサーバー内部エラーが発生しました。",
    zh: "工坊服务端发生内部错误。",
  },
  INVALID_API_KEY_ENV: {
    en: "Invalid API key environment variable name.",
    ja: "APIキー環境変数名が不正です。",
    zh: "API 密钥环境变量名无效。",
  },
  INVALID_AUTHORING_STORE: {
    en: "Authoring drafts store JSON is invalid.",
    ja: "オーサリング下書きストアのJSONが不正です。",
    zh: "编写草稿存储 JSON 无效。",
  },
  INVALID_BATCH_PAYLOAD: {
    en: "Agent batch import payload is malformed.",
    ja: "エージェント一括インポートのペイロード形式が不正です。",
    zh: "代理批量导入载荷格式无效。",
  },
  INVALID_BOARD: {
    en: "Board topology JSON failed schema validation.",
    ja: "盤面トポロジーJSONがスキーマ検証に失敗しました。",
    zh: "棋盘拓扑 JSON 未通过模式校验。",
  },
  INVALID_CARD_FILE: {
    en: "Card data shard JSON is invalid.",
    ja: "カードデータファイルJSONが不正です。",
    zh: "卡牌分片数据 JSON 无效。",
  },
  INVALID_CARD_ID: {
    en: "Card ID format is invalid.",
    ja: "カードIDの形式が不正です。",
    zh: "卡牌 ID 格式无效。",
  },
  INVALID_COMMAND: {
    en: "Configured command string is invalid.",
    ja: "設定されたコマンド文字列が不正です。",
    zh: "配置的命令字符串无效。",
  },
  INVALID_COMPILER_OUTPUT: {
    en: "Compile hook returned invalid JSON output.",
    ja: "コンパイルフックの出力JSONが不正です。",
    zh: "编译钩子返回了无效的 JSON 输出。",
  },
  INVALID_FILENAME: {
    en: "Provided filename contains disallowed characters or paths.",
    ja: "ファイル名に許可されていない文字またはパスが含まれています。",
    zh: "文件名包含非法字符或路径。",
  },
  INVALID_HOST: {
    en: "Host header is rejected by localhost security policy.",
    ja: "ローカルホスト保護ポリシーによりHostヘッダが拒否されました。",
    zh: "本地安全策略拒绝了该 Host 请求头。",
  },
  INVALID_JSON: {
    en: "Request body is not valid JSON.",
    ja: "リクエスト本文が有効なJSONではありません。",
    zh: "请求体不是有效的 JSON。",
  },
  INVALID_JSON_OBJECT: {
    en: "Expected a JSON object payload.",
    ja: "JSONオブジェクト形式のペイロードが必要です。",
    zh: "需要 JSON 对象格式载荷。",
  },
  INVALID_MANIFEST: {
    en: "Pack manifest JSON failed validation.",
    ja: "パックマニフェストJSONの検証に失敗しました。",
    zh: "卡包清单 JSON 校验失败。",
  },
  INVALID_PACK_ID: {
    en: "Pack ID format is invalid.",
    ja: "パックIDの形式が不正です。",
    zh: "卡包 ID 格式无效。",
  },
  INVALID_PACK_PATH: {
    en: "Provided pack directory path is invalid.",
    ja: "指定されたパックディレクトリパスが不正です。",
    zh: "指定的卡包目录路径无效。",
  },
  INVALID_PATH_ENCODING: {
    en: "Request URL contains malformed percent-encoding.",
    ja: "URLに不正なパーセントエンコーディングが含まれています。",
    zh: "请求 URL 包含无效的百分号编码。",
  },
  INVALID_REPLAY_ID: {
    en: "Replay ID format is invalid.",
    ja: "リプレイIDの形式が不正です。",
    zh: "回放 ID 格式无效。",
  },
  INVALID_RESPONSE: {
    en: "Studio server returned malformed JSON.",
    ja: "スタジオサーバーから不正なJSONが返されました。",
    zh: "工坊服务端返回了无效 JSON。",
  },
  INVALID_ROOM_CODE: {
    en: "Room code format is invalid.",
    ja: "ルームコードの形式が不正です。",
    zh: "房间代码格式无效。",
  },
  INVALID_SERIES_CODE: {
    en: "Series code format is invalid.",
    ja: "シリーズコードの形式が不正です。",
    zh: "系列赛代码格式无效。",
  },
  INVALID_SET_ID: {
    en: "Set ID format is invalid.",
    ja: "セットIDの形式が不正です。",
    zh: "系列 ID 格式无效。",
  },
  INVALID_STUDIO_CONFIG: {
    en: "Pack studio.config.json failed validation.",
    ja: "studio.config.json の検証に失敗しました。",
    zh: "studio.config.json 配置校验失败。",
  },
  INVALID_TRUST: {
    en: "Pack script trust request is invalid.",
    ja: "パックスクリプト信頼設定リクエストが不正です。",
    zh: "卡包脚本信任请求无效。",
  },
  INVALID_URL: {
    en: "Configured endpoint URL is invalid.",
    ja: "設定されたエンドポイントURLが不正です。",
    zh: "配置的端点 URL 无效。",
  },
  JOB_CONCURRENCY_LIMIT: {
    en: "Maximum concurrent background jobs reached. Retry after one finishes.",
    ja: "同時実行ジョブ数の上限に達しました。完了後に再試行してください。",
    zh: "已达到并发后台任务上限，请待任务结束后重试。",
  },
  JOB_NOT_FOUND: {
    en: "Background job ID was not found.",
    ja: "バックグラウンドジョブIDが見つかりません。",
    zh: "未找到后台任务 ID。",
  },
  LLM_ABORTED: {
    en: "LLM request was aborted.",
    ja: "LLM リクエストが中断されました。",
    zh: "LLM 请求已中止。",
  },
  LLM_EMPTY_RESPONSE: {
    en: "LLM provider returned an empty response.",
    ja: "LLM プロバイダーから空の応答が返されました。",
    zh: "LLM 提供商返回了空响应。",
  },
  LLM_INVALID_JSON: {
    en: "LLM output was not valid structured JSON.",
    ja: "LLM 出力が有効なJSONではありませんでした。",
    zh: "LLM 输出不是有效的结构化 JSON。",
  },
  LLM_NETWORK_ERROR: {
    en: "Network error while contacting LLM provider.",
    ja: "LLM プロバイダーへの接続中にネットワークエラーが発生しました。",
    zh: "连接 LLM 提供商时发生网络错误。",
  },
  LLM_NOT_CONFIGURED: {
    en: "LLM provider credentials are not configured.",
    ja: "LLM プロバイダーの認証情報が未設定です。",
    zh: "尚未配置 LLM 提供商凭据。",
  },
  LLM_TIMEOUT: {
    en: "LLM provider request timed out.",
    ja: "LLM プロバイダーへのリクエストがタイムアウトしました。",
    zh: "LLM 提供商请求超时。",
  },
  LLM_UPSTREAM_ERROR: {
    en: "LLM provider returned an upstream error.",
    ja: "LLM プロバイダーが上流エラーを返しました。",
    zh: "LLM 提供商返回上游错误。",
  },
  MANIFEST_NOT_FOUND: {
    en: "manifest.json was not found in the pack directory.",
    ja: "パックディレクトリに manifest.json が見つかりません。",
    zh: "卡包目录中未找到 manifest.json。",
  },
  MISSING_CONTENT: {
    en: "Uploaded payload is missing file content.",
    ja: "アップロード内容にファイル本文がありません。",
    zh: "上传载荷缺少文件内容。",
  },
  NAKAMA_AUTH_FAILED: {
    en: "Nakama authentication failed. Check server key in Settings.",
    ja: "Nakama 認証に失敗しました。設定のサーバーキーを確認してください。",
    zh: "Nakama 鉴权失败，请在设置中检查服务密钥。",
  },
  NAKAMA_AUTH_INVALID: {
    en: "Nakama authentication payload was invalid.",
    ja: "Nakama 認証レスポンスが不正です。",
    zh: "Nakama 鉴权响应无效。",
  },
  NAKAMA_RPC_ERROR: {
    en: "Nakama RPC returned an error.",
    ja: "Nakama RPC がエラーを返しました。",
    zh: "Nakama RPC 返回错误。",
  },
  NAKAMA_RPC_HTTP_ERROR: {
    en: "Nakama RPC endpoint returned an HTTP error.",
    ja: "Nakama RPC エンドポイントが HTTP エラーを返しました。",
    zh: "Nakama RPC 端点返回 HTTP 错误。",
  },
  NAKAMA_RPC_MALFORMED: {
    en: "Nakama RPC response payload was malformed.",
    ja: "Nakama RPC の応答形式が不正です。",
    zh: "Nakama RPC 响应格式无效。",
  },
  NAKAMA_TIMEOUT: {
    en: "Nakama server request timed out.",
    ja: "Nakama サーバーへのリクエストがタイムアウトしました。",
    zh: "Nakama 服务请求超时。",
  },
  NAKAMA_UNREACHABLE: {
    en: "Nakama server is unreachable.",
    ja: "Nakama サーバーに接続できません。",
    zh: "无法连接到 Nakama 服务。",
  },
  NETWORK_ERROR: {
    en: "Network request failed while reaching studio server.",
    ja: "スタジオサーバーへの通信中にネットワークエラーが発生しました。",
    zh: "请求工坊服务端时发生网络错误。",
  },
  NOT_FOUND: {
    en: "Requested resource was not found.",
    ja: "要求されたリソースが見つかりません。",
    zh: "未找到请求的资源。",
  },
  NO_EMITTABLE_DRAFTS: {
    en: "No verified declarative/hybrid drafts are ready to emit.",
    ja: "コード生成可能な検証済み下書きがありません。",
    zh: "没有可用于生成代码的已校验草稿。",
  },
  PACK_ID_REQUIRED: {
    en: "A pack ID is required for this operation.",
    ja: "この操作にはパックIDが必要です。",
    zh: "此操作需要提供卡包 ID。",
  },
  PACK_NOT_FOUND: {
    en: "Mounted pack was not found.",
    ja: "指定されたパックが見つかりません。",
    zh: "未找到已挂载的卡包。",
  },
  PACK_NOT_TRUSTED: {
    en: "Pack scripts are untrusted. Trust pack scripts before running.",
    ja: "パックスクリプトが未信頼です。実行前にスクリプトを信頼してください。",
    zh: "卡包脚本尚未受信任，请先授权信任脚本。",
  },
  PATH_TRAVERSAL: {
    en: "Path escapes allowed pack or inbox boundary.",
    ja: "パスが許可されたパックまたは受信箱の範囲外です。",
    zh: "路径越出允许的卡包或收件箱目录边界。",
  },
  PAYLOAD_TOO_LARGE: {
    en: "Request payload exceeds the maximum allowed size.",
    ja: "リクエストサイズが上限を超えています。",
    zh: "请求载荷超出最大允许大小。",
  },
  PROPOSAL_NOT_FOUND: {
    en: "Referenced compiler proposal index no longer exists.",
    ja: "指定されたコンパイラ提案は存在しません。",
    zh: "指定的编译建议索引不存在。",
  },
  REQUEST_ABORTED: {
    en: "Request was aborted before completion.",
    ja: "リクエストは完了前に中断されました。",
    zh: "请求在完成前已中止。",
  },
  REVISION_CONFLICT: {
    en: "Draft revision conflict. Reload latest drafts before saving.",
    ja: "下書きのリビジョン競合が発生しました。最新の下書きを再読込してください。",
    zh: "草稿版本冲突，请先重新加载最新草稿再保存。",
  },
  SHUTDOWN: {
    en: "Studio server is shutting down.",
    ja: "スタジオサーバーはシャットダウン中です。",
    zh: "工坊服务端正在关闭。",
  },
  SSE_DISCONNECTED: {
    en: "Job stream disconnected after reconnect attempts.",
    ja: "再接続試行後もジョブストリームが切断されたままです。",
    zh: "重连尝试后任务日志流仍然断开。",
  },
  UNKNOWN_FORMAT: {
    en: "Referenced format ID is unknown.",
    ja: "不明なフォーマットIDが指定されました。",
    zh: "引用了未知的赛制 ID。",
  },
  UNKNOWN_TASK: {
    en: "Unknown Doctor task identifier.",
    ja: "不明な診断タスク識別子です。",
    zh: "未知的诊断任务标识。",
  },
  UNSAFE_COMMAND: {
    en: "Hook command was blocked by safety validation.",
    ja: "安全性検証によりフックコマンドがブロックされました。",
    zh: "安全校验阻止了此钩子命令。",
  },
  UNSUPPORTED_AUTHORING_SCHEMA: {
    en: "Unsupported authoring drafts store schema version.",
    ja: "サポートされていないオーサリングスキーマバージョンです。",
    zh: "不支持的编写草稿存储模式版本。",
  },
  UNSUPPORTED_MEDIA_TYPE: {
    en: "Unsupported media or file type.",
    ja: "サポートされていないメディアまたはファイル形式です。",
    zh: "不支持的媒体或文件类型。",
  },
  UNSUPPORTED_SET: {
    en: "Set ID is not listed in pack hooks supportedSets.",
    ja: "指定されたセットIDは supportedSets に含まれていません。",
    zh: "该系列 ID 不在配置的 supportedSets 中。",
  },
  UPLOAD_FAILED: {
    en: "File upload failed while writing to inbox.",
    ja: "受信箱へのファイル書き込みに失敗しました。",
    zh: "写入收件箱文件失败。",
  },
  UPSTREAM_READ_FAILED: {
    en: "Failed while reading upstream response body.",
    ja: "上流レスポンスの読み取りに失敗しました。",
    zh: "读取上游响应体失败。",
  },
  UPSTREAM_TIMEOUT: {
    en: "Upstream service request timed out.",
    ja: "上流サービスへのリクエストがタイムアウトしました。",
    zh: "上游服务请求超时。",
  },
  UPSTREAM_TOO_LARGE: {
    en: "Upstream response exceeded maximum allowed size.",
    ja: "上流レスポンスが最大許容サイズを超えました。",
    zh: "上游响应超出最大允许大小。",
  },
  VALIDATION_ERROR: {
    en: "Input validation failed. Check field details below.",
    ja: "入力検証エラーです。以下のフィールド詳細を確認してください。",
    zh: "输入校验失败，请检查下方字段详情。",
  },
};

export function interpolate(
  template: string,
  vars?: Record<string, string | number>,
): string {
  if (!vars) return template;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (_all, key: string) => {
    const val = vars[key];
    return val === undefined ? `{${key}}` : String(val);
  });
}

export function normalizeUiLocale(raw: string | null | undefined): LocaleCode {
  if (!raw) return "en";
  const lower = raw.trim().toLowerCase();
  if (lower === "ja" || lower.startsWith("ja-")) return "ja";
  if (lower === "zh" || lower.startsWith("zh-")) return "zh";
  return "en";
}

export function detectDefaultLocale(): LocaleCode {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "en" || saved === "ja" || saved === "zh") return saved;
    }
  } catch {
    /* ignore storage restriction */
  }
  if (typeof navigator !== "undefined") {
    return normalizeUiLocale(navigator.language);
  }
  return "en";
}

export function translateKey(
  locale: LocaleCode,
  key: UiMessageKey,
  vars?: Record<string, string | number>,
): string {
  const entry = UI_STRINGS[key];
  const raw = entry[locale] ?? entry.en;
  return interpolate(raw, vars);
}

export function translateErrorCode(
  locale: LocaleCode,
  code: string,
  fallbackText?: string,
): string {
  if (Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, code)) {
    const entry = ERROR_MESSAGES[code as WebErrorCode];
    return entry[locale] ?? entry.en;
  }
  return fallbackText ?? code;
}

export function formatErrorForLocale(
  locale: LocaleCode,
  err: unknown,
  fallbackText?: string,
): string {
  const info = getApiErrorInfo(err);
  if (
    info.code &&
    info.code !== "CLIENT_ERROR" &&
    info.code !== "HTTP_ERROR" &&
    Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, info.code)
  ) {
    return `[${info.code}] ${translateErrorCode(locale, info.code, info.message)}`;
  }
  if (Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, info.code)) {
    return translateErrorCode(locale, info.code, fallbackText ?? info.message);
  }
  return fallbackText ?? info.message;
}

export type I18nContextValue = {
  locale: LocaleCode;
  setLocale: (next: LocaleCode) => void;
  t: (key: UiMessageKey, vars?: Record<string, string | number>) => string;
  tError: (code: string, fallbackText?: string) => string;
  formatError: (err: unknown, fallbackText?: string) => string;
  resolveCardText: (
    localized: { en: string; ja?: string; zh?: string } | undefined,
    fallback?: string,
  ) => string;
};

const defaultContext: I18nContextValue = {
  locale: "en",
  setLocale: () => undefined,
  t: (key, vars) => translateKey("en", key, vars),
  tError: (code, fallback) => translateErrorCode("en", code, fallback),
  formatError: (err, fallback) => formatErrorForLocale("en", err, fallback),
  resolveCardText: (localized, fallback = "") =>
    localized ? resolveLocalizedText(localized, "en") || fallback : fallback,
};

const I18nContext = createContext<I18nContextValue>(defaultContext);

export function I18nProvider({
  children,
  initialLocale,
}: {
  children: ReactNode;
  initialLocale?: LocaleCode;
}) {
  const [locale, setLocaleState] = useState<LocaleCode>(
    () => initialLocale ?? detectDefaultLocale(),
  );

  const setLocale = useCallback((next: LocaleCode) => {
    setLocaleState(next);
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(STORAGE_KEY, next);
      }
    } catch {
      /* ignore storage restriction */
    }
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale;
      document.title = translateKey(locale, "app.title");
    }
  }, [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t: (key, vars) => translateKey(locale, key, vars),
      tError: (code, fallback) => translateErrorCode(locale, code, fallback),
      formatError: (err, fallback) =>
        formatErrorForLocale(locale, err, fallback),
      resolveCardText: (localized, fallback = "") =>
        localized
          ? resolveLocalizedText(localized, locale) || fallback
          : fallback,
    }),
    [locale, setLocale],
  );

  return createElement(I18nContext.Provider, { value }, children);
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export { UI_STRINGS, ERROR_MESSAGES };
