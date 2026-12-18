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
  | "REQUEST_TIMEOUT"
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
  "app.mount_modal.desc": {
    en: "Enter an absolute path (or path relative to repository root) to any directory containing a valid manifest.json. Mounted paths are saved locally in gitignored .studio.local.json.",
    ja: "有効な manifest.json を含むディレクトリの絶対パス（またはリポジトリルートからの相対パス）を入力してください。マウント設定は .studio.local.json に保存されます。",
    zh: "请输入包含有效 manifest.json 的目录绝对路径（或相对于仓库根目录的路径）。挂载路径会本地保存在 .studio.local.json 中。",
  },
  "app.mount_modal.path_label": {
    en: "External Pack Directory Path",
    ja: "外部パックディレクトリパス",
    zh: "外部卡包目录路径",
  },
  "app.mount_modal.path_placeholder": {
    en: "../external-packs/my-pack",
    ja: "../external-packs/my-pack",
    zh: "../external-packs/my-pack",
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
  "app.settings_modal.llm_section": {
    en: "LLM Rules Authoring Provider",
    ja: "LLM ルール生成プロバイダー",
    zh: "LLM 规则编写提供商",
  },
  "app.settings_modal.llm_active": {
    en: "API Key Active",
    ja: "API キー有効",
    zh: "API 密钥已就绪",
  },
  "app.settings_modal.llm_missing": {
    en: "API Key Missing",
    ja: "API キー未設定",
    zh: "缺少 API 密钥",
  },
  "app.settings_modal.theme_label": {
    en: "UI Contrast Theme",
    ja: "UI コントラストテーマ",
    zh: "界面对比度主题",
  },
  "app.settings_modal.theme_default": {
    en: "Default Dark",
    ja: "標準ダーク",
    zh: "默认深色",
  },
  "app.settings_modal.theme_high_contrast": {
    en: "High Contrast",
    ja: "ハイコントラスト",
    zh: "高对比度",
  },
  "app.settings_modal.nakama_env_hint": {
    en: "Nakama connection fields marked env-managed are injected by container environment variables and read-only here.",
    ja: "環境変数で管理されている Nakama 接続項目はコンテナ環境変数から注入されるため、ここでは読み取り専用です。",
    zh: "由容器环境变量注入的 Nakama 连接字段在此为只读。",
  },
  "common.clipboard_unavailable": {
    en: "Clipboard unavailable — copy text directly from the view.",
    ja: "クリップボードを利用できません。画面から直接コピーしてください。",
    zh: "剪贴板不可用，请直接从视图中复制。",
  },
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
  "common.read_only": { en: "Read-Only", ja: "読み取り専用", zh: "只读" },
  "common.saving": { en: "Saving...", ja: "保存中...", zh: "正在保存..." },
  "common.canceling": {
    en: "Cancelling...",
    ja: "キャンセル中...",
    zh: "正在取消...",
  },
  "common.cancel_job": {
    en: "Cancel Job",
    ja: "ジョブを中止",
    zh: "取消任务",
  },
  "common.updating": { en: "Updating...", ja: "更新中...", zh: "正在更新..." },
  "common.working": { en: "Working...", ja: "実行中...", zh: "处理中..." },
  "common.trust_scripts": {
    en: "Trust Pack Scripts",
    ja: "パックスクリプトを信頼",
    zh: "信任卡包脚本",
  },
  "common.revoke_trust": {
    en: "Revoke Trust",
    ja: "信頼を取り消す",
    zh: "撤销信任",
  },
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
    en: "Reconnecting ({attempt}/4)...",
    ja: "再接続中 ({attempt}/4)...",
    zh: "重连中 ({attempt}/4)...",
  },
  "common.stream.started": {
    en: "{label} started.",
    ja: "{label} を開始しました。",
    zh: "{label} 已开始。",
  },
  "common.stream.reconnecting_announce": {
    en: "{label} stream disconnected; reconnecting (attempt {attempt}/4).",
    ja: "{label} ストリームが切断されました。再接続中です (試行 {attempt}/4)。",
    zh: "{label} 日志流已断开，正在重连（第 {attempt}/4 次）。",
  },
  "common.stream.error_announce": {
    en: "{label} stream error: {message}",
    ja: "{label} ストリームエラー: {message}",
    zh: "{label} 日志流错误: {message}",
  },
  "common.stream.done_announce": {
    en: "{label} {status} (exit {code}).",
    ja: "{label} が {status} になりました (終了コード {code})。",
    zh: "{label} 已完成 ({status}，退出码 {code})。",
  },
  "common.stream.manual_announce": {
    en: "{label} {status}.",
    ja: "{label} が {status} になりました。",
    zh: "{label} 状态更新为 {status}。",
  },
  "common.stream.copy_log": {
    en: "Copy Log",
    ja: "ログをコピー",
    zh: "复制日志",
  },
  "common.stream.copied_log": {
    en: "Log copied.",
    ja: "ログをコピーしました。",
    zh: "已复制日志。",
  },
  "common.stream.copied_log_truncated": {
    en: "Copied retained log tail (older lines truncated beyond 250 KB / 2,000 lines).",
    ja: "保持されているログ末尾をコピーしました（250 KB / 2,000行超の古い行は省略）。",
    zh: "已复制保留的日志尾部（超出 250 KB / 2,000 行的早期内容已截断）。",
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
  "common.json.search_placeholder": {
    en: "Search JSON...",
    ja: "JSON を検索...",
    zh: "搜索 JSON...",
  },
  "common.json.search_aria": {
    en: "Search JSON preview",
    ja: "JSON プレビューを検索",
    zh: "搜索 JSON 预览",
  },
  "common.json.prev_match": {
    en: "Prev",
    ja: "前へ",
    zh: "上一个",
  },
  "common.json.next_match": {
    en: "Next",
    ja: "次へ",
    zh: "下一个",
  },
  "common.json.match_count": {
    en: "{current} of {total}",
    ja: "{current} / {total} 件",
    zh: "第 {current} / {total} 项",
  },
  "common.json.no_matches": {
    en: "0 matches",
    ja: "0 件一致",
    zh: "0 个匹配",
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
  "doctor.subtitle": {
    en: "Verifies Node/Docker/Godot environment, protocol/SDK contracts, Nakama ES5 bundle budget, and every discovered pack's engineCompat.",
    ja: "Node/Docker/Godot 環境、プロトコル/SDK 契約、Nakama ES5 バンドル容量、各パックの engineCompat を検査します。",
    zh: "校验 Node/Docker/Godot 环境、协议/SDK 契约、Nakama ES5 产物体积及每个卡包的 engineCompat。",
  },
  "doctor.running_checks": {
    en: "Running platform and pack health checks...",
    ja: "プラットフォームおよびパック診断を実行中...",
    zh: "正在运行平台与卡包健康检查...",
  },
  "doctor.container_banner": {
    en: "Running in container / remote-ops mode: health diagnostics, pack inspection, and Live Nakama Ops are active, while local workspace build/test subprocesses are disabled.",
    ja: "コンテナ・リモート運用モードで稼働中: 診断・パック閲覧・Nakama 運用は利用可能ですが、ローカルビルド/テストコマンドは無効です。",
    zh: "当前运行于容器/远程运维模式：健康检查、卡包查看与 Nakama 实时运维可用，本地构建/测试子进程任务已禁用。",
  },
  "doctor.container_gate_disabled": {
    en: "Workspace build/test commands are unavailable in container mode.",
    ja: "コンテナモードではワークスペースのビルド/テストコマンドは実行できません。",
    zh: "容器模式下不可执行本地工作区构建/测试命令。",
  },
  "doctor.gates_title": {
    en: "Quick Platform Gates & Staging",
    ja: "プラットフォーム検査・ステージング",
    zh: "快速平台检查与同步",
  },
  "doctor.gates_hint": {
    en: "Whitelisted tasks run safely from repository root (stage:packs auto-includes built external packs via TCG_PACKS).",
    ja: "許可されたタスクをリポジトリルートから安全に実行します (stage:packs は TCG_PACKS を自動包含)。",
    zh: "从仓库根目录安全执行白名单任务 (stage:packs 会自动包含 TCG_PACKS 中的已构建外部卡包)。",
  },
  "doctor.cancel_running": {
    en: "Cancel Running Job",
    ja: "実行中ジョブを中止",
    zh: "取消运行中的任务",
  },
  "doctor.job_cwd": {
    en: "cwd: {cwd}",
    ja: "作業ディレクトリ: {cwd}",
    zh: "工作目录: {cwd}",
  },
  "doctor.matrix_title": {
    en: "Pack Contract Compatibility Matrix ({count})",
    ja: "パック契約互換性マトリクス ({count})",
    zh: "卡包契约兼容性矩阵 ({count})",
  },
  "doctor.active_pack": {
    en: "Active Pack: {packId}",
    ja: "選択中パック: {packId}",
    zh: "当前卡包: {packId}",
  },
  "doctor.th.pack": { en: "Pack", ja: "パック", zh: "卡包" },
  "doctor.th.source": { en: "Source", ja: "ソース", zh: "来源" },
  "doctor.th.compat": {
    en: "engineCompat",
    ja: "engineCompat",
    zh: "engineCompat",
  },
  "doctor.th.dist": {
    en: "dist/ Status",
    ja: "dist/ 状態",
    zh: "dist/ 状态",
  },
  "doctor.th.staging": {
    en: ".local-packs",
    ja: ".local-packs",
    zh: ".local-packs",
  },
  "doctor.th.diagnostics": {
    en: "Diagnostics",
    ja: "診断詳細",
    zh: "诊断详情",
  },
  "doctor.th.gates": {
    en: "Pack Gates",
    ja: "パック検査",
    zh: "卡包检查",
  },
  "doctor.compat.ok": {
    en: "COMPATIBLE",
    ja: "互換",
    zh: "兼容",
  },
  "doctor.compat.mismatch": {
    en: "INCOMPATIBLE",
    ja: "非互換",
    zh: "不兼容",
  },
  "doctor.btn.typecheck": {
    en: "typecheck",
    ja: "typecheck",
    zh: "typecheck",
  },
  "doctor.btn.test": { en: "test", ja: "test", zh: "test" },
  "doctor.btn.build": { en: "build", ja: "build", zh: "build" },
  "doctor.empty_packs": {
    en: "No packs discovered yet. Mount an external pack from the top bar.",
    ja: "パックが見つかりません。上部バーから外部パックをマウントしてください。",
    zh: "尚未发现卡包。请从顶部栏挂载外部卡包。",
  },
  "doctor.job_history": {
    en: "Job History",
    ja: "ジョブ履歴",
    zh: "任务历史",
  },
  "doctor.select_job": {
    en: "Select a job run...",
    ja: "ジョブ実行を選択...",
    zh: "选择任务记录...",
  },
  "doctor.console_aria": {
    en: "Live Job Output Console",
    ja: "ライブジョブ出力コンソール",
    zh: "实时任务输出控制台",
  },
  "doctor.console_empty": {
    en: "Run any check or pack task above to stream live stdout/stderr here.",
    ja: "上の検査またはパックタスクを実行すると、ここに標準出力/エラーがリアルタイム表示されます。",
    zh: "运行上方的检查或卡包任务即可在此实时查看输出日志。",
  },
  "doctor.matrix.trust_tooltip": {
    en: "Trust pack scripts to run pack gates",
    ja: "パック検証を実行するにはスクリプトを信頼してください",
    zh: "请先信任卡包脚本再运行卡包校验",
  },
  "doctor.matrix.busy_tooltip": {
    en: "Wait for the active job to finish",
    ja: "実行中のジョブの完了をお待ちください",
    zh: "请等待当前任务完成",
  },
  "doctor.matrix.run_tooltip": {
    en: "Run {task}",
    ja: "{task} を実行",
    zh: "运行 {task}",
  },
  "doctor.runtime.title": {
    en: "Studio Runtime Telemetry",
    ja: "Studio ランタイム情報",
    zh: "工坊运行时遥测",
  },
  "doctor.runtime.mode": {
    en: "Mode: {mode}",
    ja: "モード: {mode}",
    zh: "模式: {mode}",
  },
  "doctor.runtime.uptime": {
    en: "Uptime: {seconds}s",
    ja: "稼働時間: {seconds}秒",
    zh: "运行时长: {seconds} 秒",
  },
  "doctor.runtime.memory_mb": {
    en: "RSS: {mb} MB",
    ja: "RSS: {mb} MB",
    zh: "内存 RSS: {mb} MB",
  },
  "doctor.runtime.sse_streams": {
    en: "SSE Streams: {count}",
    ja: "SSE ストリーム: {count}",
    zh: "SSE 连接: {count}",
  },
  "doctor.runtime.jobs": {
    en: "Jobs: {active} active / {history} history",
    ja: "ジョブ: 実行中 {active} / 履歴 {history}",
    zh: "任务: 运行中 {active} / 历史 {history}",
  },
  "doctor.runtime.caches": {
    en: "Caches: {files} files · {indexes} indexes · {stores} stores",
    ja: "キャッシュ: ファイル {files} · インデックス {indexes} · ストア {stores}",
    zh: "缓存: 文件 {files} · 索引 {indexes} · 存储 {stores}",
  },
  "doctor.runtime.llm_stats": {
    en: "LLM: {requests} req · {retries} retry · {rateLimited} 429",
    ja: "LLM: リクエスト {requests} · リトライ {retries} · 429 {rateLimited}",
    zh: "LLM: 请求 {requests} · 重试 {retries} · 限流 {rateLimited}",
  },
  "doctor.runtime.llm_circuit_open": {
    en: "LLM Circuit Open ({count})",
    ja: "LLM 遮断中 ({count})",
    zh: "LLM 熔断开启 ({count})",
  },
  "doctor.runtime.llm_circuit_ok": {
    en: "LLM Circuit: Ready",
    ja: "LLM 回線: 正常",
    zh: "LLM 熔断器: 正常",
  },
  "doctor.runtime.llm_failures": {
    en: "LLM Errs: {timeouts} timeout · {invalidJson} JSON · {upstream} upstream",
    ja: "LLM エラー: タイムアウト {timeouts} · 不正JSON {invalidJson} · 上流 {upstream}",
    zh: "LLM 错误: 超时 {timeouts} · JSON无效 {invalidJson} · 上游 {upstream}",
  },
  "doctor.staging.orphan": {
    en: "orphan",
    ja: "孤立",
    zh: "孤立",
  },
  "doctor.staging.sha_diff": {
    en: "dist {distSha} != staged {stagedSha}",
    ja: "dist {distSha} != ステージ済 {stagedSha}",
    zh: "dist {distSha} != 已暂存 {stagedSha}",
  },
  "doctor.aria.run_task": {
    en: "Run {task} for {packId}",
    ja: "{packId} の {task} を実行",
    zh: "为 {packId} 运行 {task}",
  },
  "doctor.gate.ci_fast": {
    en: "Run ci:fast",
    ja: "ci:fast を実行",
    zh: "运行 ci:fast",
  },
  "doctor.gate.stage_packs": {
    en: "stage:packs (All Built Packs)",
    ja: "stage:packs (全ビルド済みパック)",
    zh: "stage:packs（全部已构建卡包）",
  },
  "doctor.matrix.untrusted_prefix": {
    en: "Untrusted: {reason}",
    ja: "未信頼: {reason}",
    zh: "未信任: {reason}",
  },
  "doctor.matrix.trust_default_reason": {
    en: "Click Trust Pack Scripts to enable pack gates.",
    ja: "パック検証を有効にするにはスクリプトを信頼してください。",
    zh: "点击“信任卡包脚本”以启用卡包校验。",
  },
  "doctor.matrix.dist_hint": {
    en: "dist/ {freshness}: run pack:build{suffix}.",
    ja: "dist/ {freshness}: pack:build を実行してください{suffix}。",
    zh: "dist/ {freshness}: 请运行 pack:build{suffix}。",
  },
  "doctor.matrix.dist_trust_suffix": {
    en: " (after trusting scripts)",
    ja: " (スクリプト信頼後)",
    zh: "（信任脚本后）",
  },
  "doctor.matrix.unstaged_hint": {
    en: "Built dist/ is unstaged: run stage:packs above.",
    ja: "ビルド済み dist/ が未ステージです: 上の stage:packs を実行してください。",
    zh: "已构建的 dist/ 尚未同步: 请运行上方 stage:packs。",
  },
  "doctor.matrix.matches_hint": {
    en: "Matches {protocol} / SDK {sdk}",
    ja: "{protocol} / SDK {sdk} と一致",
    zh: "兼容 {protocol} / SDK {sdk}",
  },
  "packs.job_output_aria": {
    en: "Pack Job Output",
    ja: "パックジョブ出力",
    zh: "卡包任务输出",
  },
  "packs.aria.build_pack": {
    en: "Build {packId}",
    ja: "{packId} をビルド",
    zh: "构建 {packId}",
  },
  "packs.aria.test_pack": {
    en: "Test {packId}",
    ja: "{packId} をテスト",
    zh: "测试 {packId}",
  },
  "packs.aria.unmount_pack": {
    en: "Unmount {packId}",
    ja: "{packId} をマウント解除",
    zh: "卸载 {packId}",
  },
  "packs.announced.saved_format": {
    en: "Saved format {formatId}.",
    ja: "フォーマット {formatId} を保存しました。",
    zh: "已保存赛制 {formatId}。",
  },
  "packs.announced.validated_presets": {
    en: "Validated presets ({legal}/{total} legal).",
    ja: "プリセットを検証しました ({legal}/{total} 件適合)。",
    zh: "已完成预设校验（{legal}/{total} 合法）。",
  },
  "packs.announced.saved_board": {
    en: "Saved board topology.",
    ja: "盤面トポロジーを保存しました。",
    zh: "已保存棋盘拓扑。",
  },
  "packs.announced.unmounted": {
    en: "Unmounted pack {packId}.",
    ja: "パック {packId} をマウント解除しました。",
    zh: "已卸载卡包 {packId}。",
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
  "packs.subtitle": {
    en: "Auto-discovered built-in packs, sibling external packs, and user-mounted external repositories.",
    ja: "自動検出された内蔵パック、隣接外部パック、およびユーザーマウント済み外部リポジトリ。",
    zh: "自动发现的内置卡包、同级外部卡包及用户挂载的外部仓库。",
  },
  "packs.readonly_banner": {
    en: "This pack is mounted read-only. Manifest, format, preset, board saves and local builds are disabled, while deck validation and JSON inspection remain active.",
    ja: "このパックは読み取り専用でマウントされています。保存やビルドは無効ですが、デッキ検証と JSON 閲覧は利用できます。",
    zh: "此卡包以只读方式挂载。清单/赛制/预设/棋盘保存及本地构建已禁用，仍可进行卡组校验与 JSON 查看。",
  },
  "packs.readonly_hint": {
    en: "Disabled because this pack is mounted read-only.",
    ja: "読み取り専用マウントのため無効です。",
    zh: "卡包以只读方式挂载，此操作已禁用。",
  },
  "packs.table_aria": {
    en: "Mounted Packs",
    ja: "マウント済みパック一覧",
    zh: "已挂载卡包列表",
  },
  "packs.th.pack": { en: "Pack", ja: "パック", zh: "卡包" },
  "packs.th.source": { en: "Source", ja: "ソース", zh: "来源" },
  "packs.th.counts": {
    en: "Cards / Formats / Presets",
    ja: "カード / フォーマット / プリセット",
    zh: "卡牌 / 赛制 / 预设",
  },
  "packs.th.compat": { en: "Compat", ja: "互換性", zh: "兼容性" },
  "packs.th.dist": { en: "dist/", ja: "dist/", zh: "dist/" },
  "packs.th.actions": { en: "Actions", ja: "操作", zh: "操作" },
  "packs.counts_summary": {
    en: "{cards} cards · {formats} formats · {presets} presets",
    ja: "{cards}枚 · {formats}形式 · {presets}プリセット",
    zh: "{cards} 张卡牌 · {formats} 赛制 · {presets} 预设",
  },
  "packs.compat.ok": { en: "OK", ja: "正常", zh: "正常" },
  "packs.compat.mismatch": { en: "MISMATCH", ja: "不一致", zh: "不匹配" },
  "packs.btn.build": { en: "Build", ja: "ビルド", zh: "构建" },
  "packs.btn.test": { en: "Test", ja: "テスト", zh: "测试" },
  "packs.btn.unmount": { en: "Unmount", ja: "解除", zh: "卸载" },
  "packs.btn.unmounting": {
    en: "Unmounting...",
    ja: "解除中...",
    zh: "正在卸载...",
  },
  "packs.empty_packs": {
    en: 'No packs discovered yet. Click "+ Mount External Pack" in the top bar to mount one.',
    ja: "パックが見つかりません。上部バーの「+ 外部パックをマウント」から追加してください。",
    zh: "尚未发现卡包，请点击顶部栏的「+ 挂载外部卡包」。",
  },
  "packs.loading_detail": {
    en: "Loading pack details for {packId}...",
    ja: "{packId} の詳細を読み込み中...",
    zh: "正在加载卡包 {packId} 详情...",
  },
  "packs.asset_ns": {
    en: "Asset Namespace: {ns}",
    ja: "アセット名前空間: {ns}",
    zh: "资源命名空间: {ns}",
  },
  "packs.locales": {
    en: "Locales: {locales}",
    ja: "対応言語: {locales}",
    zh: "支持语言: {locales}",
  },
  "packs.subtab_list_aria": {
    en: "Pack Sections",
    ja: "パックセクション",
    zh: "卡包视图",
  },
  "packs.subtab_label.formats": {
    en: "Formats, Banlists & Overrides ({count})",
    ja: "フォーマット・禁止制限・上書き ({count})",
    zh: "赛制、禁限表与覆盖 ({count})",
  },
  "packs.subtab_label.presets": {
    en: "Presets & Deck Validator ({count})",
    ja: "プリセット・デッキ検証 ({count})",
    zh: "预设与卡组校验 ({count})",
  },
  "packs.subtab_label.board": {
    en: "Board Topology ({count} zones)",
    ja: "盤面トポロジー ({count}ゾーン)",
    zh: "棋盘拓扑 ({count} 个区域)",
  },
  "packs.formats.select_aria": {
    en: "Select Format",
    ja: "フォーマットを選択",
    zh: "选择赛制",
  },
  "packs.formats.ban_id_aria": {
    en: "Ban or Limit Card ID",
    ja: "禁止/制限カードID",
    zh: "禁限卡牌 ID",
  },
  "packs.formats.ban_placeholder": {
    en: "Ban/Limit Card ID",
    ja: "禁止/制限カードID",
    zh: "禁限卡牌 ID",
  },
  "packs.formats.copy_limit_aria": {
    en: "Copy Limit",
    ja: "枚数上限",
    zh: "张数上限",
  },
  "packs.formats.apply_ban": {
    en: "Apply Banlist Entry",
    ja: "禁止制限を適用",
    zh: "应用禁限条目",
  },
  "packs.formats.save_btn": {
    en: "Save Format to manifest.json",
    ja: "フォーマットを manifest.json に保存",
    zh: "保存赛制到 manifest.json",
  },
  "packs.formats.json_aria": {
    en: "Edit Format JSON",
    ja: "フォーマット JSON を編集",
    zh: "编辑赛制 JSON",
  },
  "packs.presets.th_id": {
    en: "Preset ID",
    ja: "プリセットID",
    zh: "预设 ID",
  },
  "packs.presets.th_format": {
    en: "Format",
    ja: "フォーマット",
    zh: "赛制",
  },
  "packs.presets.th_legality": {
    en: "Legality",
    ja: "適法性",
    zh: "合法性",
  },
  "packs.presets.th_diag": {
    en: "Diagnostics",
    ja: "診断",
    zh: "诊断",
  },
  "packs.presets.legal": { en: "LEGAL", ja: "適合", zh: "合法" },
  "packs.presets.illegal": { en: "ILLEGAL", ja: "不適合", zh: "不合法" },
  "packs.presets.all_rules_ok": {
    en: "Deck meets all format rules",
    ja: "デッキはすべてのルールを満たしています",
    zh: "卡组符合所有赛制规则",
  },
  "packs.presets.select_aria": {
    en: "Select Preset",
    ja: "プリセットを選択",
    zh: "选择预设",
  },
  "packs.presets.validate_btn": {
    en: "Validate JSON Against Format",
    ja: "フォーマットに対して JSON を検証",
    zh: "按赛制校验 JSON",
  },
  "packs.presets.validating": {
    en: "Validating...",
    ja: "検証中...",
    zh: "校验中...",
  },
  "packs.presets.save_btn": {
    en: "Save Preset to manifest.json",
    ja: "プリセットを manifest.json に保存",
    zh: "保存预设到 manifest.json",
  },
  "packs.presets.legal_banner": {
    en: "Deck is LEGAL for the selected format.",
    ja: "選択したフォーマットに対してデッキは適合です。",
    zh: "该卡组在所选赛制下合法。",
  },
  "packs.presets.json_aria": {
    en: "Edit Preset JSON",
    ja: "プリセット JSON を編集",
    zh: "编辑预设 JSON",
  },
  "packs.board.layout_mode": {
    en: "Layout Mode: {mode}",
    ja: "レイアウト: {mode}",
    zh: "布局模式: {mode}",
  },
  "packs.board.tracks": {
    en: "Tracks: {count}",
    ja: "トラック: {count}",
    zh: "进度轨: {count}",
  },
  "packs.board.hex_map": {
    en: "Hex Map: {mapId}",
    ja: "ヘックスマップ: {mapId}",
    zh: "六角地图: {mapId}",
  },
  "packs.board.save_btn": {
    en: "Save Board to {file}",
    ja: "盤面を {file} に保存",
    zh: "保存棋盘到 {file}",
  },
  "packs.board.table_aria": {
    en: "Board Zones",
    ja: "盤面ゾーン",
    zh: "棋盘区域",
  },
  "packs.board.th_zone": {
    en: "Zone ID",
    ja: "ゾーンID",
    zh: "区域 ID",
  },
  "packs.board.th_label": {
    en: "Label (EN / JA / ZH)",
    ja: "ラベル (EN / JA / ZH)",
    zh: "名称 (EN / JA / ZH)",
  },
  "packs.board.th_owner": { en: "Owner", ja: "所有者", zh: "归属" },
  "packs.board.th_vis": { en: "Visibility", ja: "公開範囲", zh: "可见性" },
  "packs.board.th_kind": { en: "Kind", ja: "種別", zh: "类型" },
  "packs.board.th_anchor": { en: "Anchor", ja: "アンカー", zh: "锚点" },
  "packs.board.th_slots": {
    en: "Slots / Ordered",
    ja: "上限 / 順序",
    zh: "槽位 / 有序",
  },
  "packs.board.max_slots": {
    en: "max {count}",
    ja: "最大 {count}",
    zh: "最多 {count}",
  },
  "packs.board.unbounded": {
    en: "unbounded",
    ja: "無制限",
    zh: "无限制",
  },
  "packs.board.ordered": { en: " · ordered", ja: " · 順序あり", zh: " · 有序" },
  "packs.board.empty_zones": {
    en: "No board zones defined.",
    ja: "ボードゾーンが定義されていません。",
    zh: "未定义棋盘区域。",
  },
  "packs.dirty.format_confirm": {
    en: "Unsaved changes in format {formatId}. Discard them and switch format, or stay?",
    ja: "フォーマット {formatId} に未保存の変更があります。破棄して切り替えますか？",
    zh: "赛制 {formatId} 有未保存的修改。是否放弃修改并切换，或留在当前赛制？",
  },
  "packs.dirty.preset_confirm": {
    en: "Unsaved changes in preset {presetId}. Discard them and switch preset, or stay?",
    ja: "プリセット {presetId} に未保存の変更があります。破棄して切り替えますか？",
    zh: "预设卡组 {presetId} 有未保存的修改。是否放弃修改并切换，或留在当前预设？",
  },
  "packs.dirty.stay_btn": {
    en: "Stay",
    ja: "留まる",
    zh: "留下",
  },
  "packs.dirty.discard_btn": {
    en: "Discard & Switch",
    ja: "破棄して切替",
    zh: "放弃并切换",
  },
  "packs.format.saved_banner": {
    en: "Saved format '{formatId}' to manifest.json and re-validated all presets.",
    ja: "フォーマット '{formatId}' を manifest.json に保存し、全プリセットを再検証しました。",
    zh: "已将赛制 '{formatId}' 保存到 manifest.json 并重新校验全部预设。",
  },
  "packs.format.invalid_json": {
    en: "Format JSON is invalid: {error}",
    ja: "フォーマット JSON が不正です: {error}",
    zh: "赛制 JSON 无效: {error}",
  },
  "packs.board.saved_banner": {
    en: "Saved board topology ({count} zones) to {file}.",
    ja: "盤面トポロジー ({count} ゾーン) を {file} に保存しました。",
    zh: "已将棋盘拓扑 ({count} 个区域) 保存到 {file}。",
  },
  "packs.zone.owner_seat": {
    en: "seat",
    ja: "座席",
    zh: "席位",
  },
  "packs.zone.owner_team": {
    en: "team",
    ja: "チーム",
    zh: "队伍",
  },
  "packs.zone.owner_shared": {
    en: "shared",
    ja: "共有",
    zh: "共享",
  },
  "packs.zone.vis_public": {
    en: "public",
    ja: "公開",
    zh: "公开",
  },
  "packs.zone.vis_team": {
    en: "team",
    ja: "チーム",
    zh: "队伍",
  },
  "packs.zone.vis_owner_only": {
    en: "owner_only",
    ja: "所有者のみ",
    zh: "仅所有者",
  },
  "packs.zone.vis_hidden": {
    en: "hidden",
    ja: "非公開",
    zh: "隐藏",
  },
  "packs.pagination.nav_aria": {
    en: "Table pagination",
    ja: "テーブルページ移動",
    zh: "表格分页",
  },
  "packs.pagination.prev": {
    en: "Prev Page",
    ja: "前のページ",
    zh: "上一页",
  },
  "packs.pagination.next": {
    en: "Next Page",
    ja: "次のページ",
    zh: "下一页",
  },
  "packs.pagination.page_status": {
    en: "Page {page} / {total}",
    ja: "{page} / {total} ページ",
    zh: "第 {page} / {total} 页",
  },
  "nakama.room_code_label": {
    en: "Room Code:",
    ja: "ルームコード:",
    zh: "房间代码:",
  },
  "packs.board.json_label": {
    en: "Edit Board Topology JSON ({file})",
    ja: "盤面トポロジー JSON を編集 ({file})",
    zh: "编辑棋盘拓扑 JSON ({file})",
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
  "nakama.offline_hint": {
    en: "Nakama is offline at {url}. Verify the local or remote NAS Nakama stack is running, or update the endpoint in Studio Settings.",
    ja: "Nakama ({url}) がオフラインです。ローカルまたはリモート NAS の Nakama 稼働状況を確認するか、設定で接続先を変更してください。",
    zh: "无法连接 {url} 处的 Nakama。请确认本地或远程 NAS 上的 Nakama 服务已启动，或在设置中调整服务地址。",
  },
  "nakama.console_internal": {
    en: "Nakama Console (internal: {url})",
    ja: "Nakama コンソール (内部: {url})",
    zh: "Nakama 控制台 (内部地址: {url})",
  },
  "nakama.checking": {
    en: "Checking...",
    ja: "確認中...",
    zh: "检查中...",
  },
  "nakama.retry_connection": {
    en: "Retry Connection",
    ja: "再接続",
    zh: "重试连接",
  },
  "nakama.open_console": {
    en: "Open Nakama Console ({url}) ↗",
    ja: "Nakama コンソールを開く ({url}) ↗",
    zh: "打开 Nakama 控制台 ({url}) ↗",
  },
  "nakama.clipboard_unavailable": {
    en: "Clipboard unavailable — copy the value directly from the banner.",
    ja: "クリップボードを利用できません。バナーから直接コピーしてください。",
    zh: "剪贴板不可用，请直接从横幅复制内容。",
  },
  "nakama.title": {
    en: "Live Nakama Authoritative Server",
    ja: "Nakama 権威サーバー稼働状況",
    zh: "Nakama 权威服务器状态",
  },
  "nakama.stats.http_api": {
    en: "HTTP API",
    ja: "HTTP API",
    zh: "HTTP 接口",
  },
  "nakama.stats.protocol": {
    en: "Protocol",
    ja: "プロトコル",
    zh: "协议版本",
  },
  "nakama.stats.mounted_packs": {
    en: "Mounted Packs",
    ja: "マウント済みパック",
    zh: "已挂载卡包",
  },
  "nakama.stats.pack_versions": {
    en: "Pack Versions",
    ja: "パックバージョン",
    zh: "卡包版本",
  },
  "nakama.launcher.title": {
    en: "One-Click Room Launcher",
    ja: "ワンクリック・ルーム作成",
    zh: "一键创建房间",
  },
  "nakama.launcher.subtitle": {
    en: "Hotseat / Practice Bot / Multiplayer",
    ja: "ホットシート / ボット対戦 / マルチプレイ",
    zh: "本地热座 / 人机练习 / 多人联机",
  },
  "nakama.launcher.pack": {
    en: "Mounted Pack",
    ja: "対象パック",
    zh: "已挂载卡包",
  },
  "nakama.launcher.no_packs": {
    en: "No packs mounted on Nakama",
    ja: "Nakama にマウント済みパックがありません",
    zh: "Nakama 未挂载任何卡包",
  },
  "nakama.launcher.format": {
    en: "Format",
    ja: "フォーマット",
    zh: "赛制",
  },
  "nakama.launcher.no_formats": {
    en: "No formats available",
    ja: "利用可能なフォーマットがありません",
    zh: "无可用赛制",
  },
  "nakama.launcher.mode": {
    en: "Room Mode",
    ja: "ルームモード",
    zh: "房间模式",
  },
  "nakama.launcher.mode_hotseat": {
    en: "Hotseat (Local All-Seats)",
    ja: "ホットシート (ローカル全席操作)",
    zh: "本地热座（控制全部席位）",
  },
  "nakama.launcher.mode_bot": {
    en: "Practice Bot",
    ja: "プラクティスボット",
    zh: "人机练习",
  },
  "nakama.launcher.mode_multiplayer": {
    en: "Multiplayer Room Code",
    ja: "マルチプレイ用ルームコード",
    zh: "多人联机房间码",
  },
  "nakama.launcher.preset": {
    en: "Host Preset Deck",
    ja: "ホスト用プリセットデッキ",
    zh: "房主预设卡组",
  },
  "nakama.launcher.default_preset": {
    en: "Default Preset",
    ja: "デフォルトプリセット",
    zh: "默认预设",
  },
  "nakama.launcher.launch_btn": {
    en: "Launch {mode} Room",
    ja: "{mode} ルームを起動",
    zh: "启动 {mode} 房间",
  },
  "nakama.inspector.title": {
    en: "Room & Team Series Inspector",
    ja: "ルーム・チームシリーズ調査",
    zh: "房间与团队系列赛检查器",
  },
  "nakama.inspector.room_aria": {
    en: "Room Code",
    ja: "ルームコード",
    zh: "房间码",
  },
  "nakama.inspector.room_placeholder": {
    en: "Room Code (e.g. ABC123)",
    ja: "ルームコード (例: ABC123)",
    zh: "房间码（例如 ABC123）",
  },
  "nakama.inspector.inspect_room": {
    en: "Inspect Room",
    ja: "ルームを調査",
    zh: "查看房间",
  },
  "nakama.inspector.series_aria": {
    en: "Team Series Code",
    ja: "チームシリーズコード",
    zh: "团队系列赛代码",
  },
  "nakama.inspector.series_placeholder": {
    en: "Team Series Code",
    ja: "チームシリーズコード",
    zh: "团队系列赛代码",
  },
  "nakama.inspector.inspect_series": {
    en: "Inspect Series",
    ja: "シリーズを調査",
    zh: "查看系列赛",
  },
  "nakama.mounted.title": {
    en: "Mounted Pack Inspector",
    ja: "マウント済みパック検査",
    zh: "已挂载卡包检查器",
  },
  "nakama.mounted.subtitle": {
    en: "Inspect the live client-pack JSON served by Nakama for any mounted pack.",
    ja: "Nakama が配信中の client-pack JSON を確認できます。",
    zh: "检查 Nakama 当前提供服务的 client-pack JSON 数据。",
  },
  "nakama.mounted.group_aria": {
    en: "Mounted Nakama Packs",
    ja: "Nakama マウント済みパック",
    zh: "Nakama 已挂载卡包",
  },
  "nakama.mounted.inspect_btn": {
    en: "Inspect {packId}",
    ja: "{packId} を確認",
    zh: "检查 {packId}",
  },
  "nakama.replays.title": {
    en: "Studio Device Replays ({count})",
    ja: "スタジオ端末リプレイ ({count})",
    zh: "工坊设备录像 ({count})",
  },
  "nakama.replays.reload": {
    en: "Reload Replays",
    ja: "リプレイ再読込",
    zh: "刷新录像",
  },
  "nakama.replays.table_aria": {
    en: "Studio Device Replays",
    ja: "スタジオ端末リプレイ一覧",
    zh: "工坊设备录像列表",
  },
  "nakama.replays.th_id": {
    en: "Replay ID",
    ja: "リプレイ ID",
    zh: "录像 ID",
  },
  "nakama.replays.th_pack_format": {
    en: "Pack / Format",
    ja: "パック / フォーマット",
    zh: "卡包 / 赛制",
  },
  "nakama.replays.th_actions": {
    en: "Actions",
    ja: "アクション数",
    zh: "操作数",
  },
  "nakama.replays.inspect_sr": {
    en: "Inspect",
    ja: "詳細",
    zh: "查看",
  },
  "nakama.replays.inspect_btn": {
    en: "Inspect JSON",
    ja: "JSON を表示",
    zh: "查看 JSON",
  },
  "nakama.replays.empty_online": {
    en: "No replays recorded for the studio device yet.",
    ja: "このスタジオ端末のリプレイはまだ記録されていません。",
    zh: "此工坊设备尚无录像记录。",
  },
  "nakama.replays.empty_offline": {
    en: "Connect to Nakama to load studio device replays.",
    ja: "Nakama に接続するとリプレイを読み込みます。",
    zh: "请连接 Nakama 以加载工坊设备录像。",
  },
  "nakama.replays.json_aria": {
    en: "Selected Replay JSON",
    ja: "選択されたリプレイ JSON",
    zh: "已选录像 JSON",
  },
  "nakama.replays.empty_json": {
    en: "Select a replay to inspect its deterministic seed and action stream.",
    ja: "リプレイを選択してシードとアクション列を確認できます。",
    zh: "选择一条录像以查看其随机种子与操作序列。",
  },
  "nakama.copy_code": {
    en: "Copy Code",
    ja: "コードをコピー",
    zh: "复制房间码",
  },
  "nakama.copy_code_aria": {
    en: "Copy Room Code {code}",
    ja: "ルームコード {code} をコピー",
    zh: "复制房间码 {code}",
  },
  "nakama.copy_match_id": {
    en: "Copy Match ID",
    ja: "マッチ ID をコピー",
    zh: "复制对局 ID",
  },
  "nakama.copy_match_id_aria": {
    en: "Copy Match ID {matchId}",
    ja: "マッチ ID {matchId} をコピー",
    zh: "复制对局 ID {matchId}",
  },
  "nakama.checking_endpoint": {
    en: "Checking Nakama endpoint status...",
    ja: "Nakama エンドポイントの状態を確認中...",
    zh: "正在检查 Nakama 服务端状态...",
  },
  "nakama.inspector.room_json_aria": {
    en: "Room Inspection JSON",
    ja: "ルーム調査 JSON",
    zh: "房间检查 JSON",
  },
  "nakama.inspector.series_json_aria": {
    en: "Team Series Inspection JSON",
    ja: "チームシリーズ調査 JSON",
    zh: "团队系列赛检查 JSON",
  },
  "nakama.mounted.json_aria": {
    en: "Mounted Pack JSON",
    ja: "マウント済みパック JSON",
    zh: "已挂载卡包 JSON",
  },
  "nakama.replays.filter_pack_aria": {
    en: "Filter replays by pack",
    ja: "パックでリプレイを絞り込み",
    zh: "按卡包筛选录像",
  },
  "nakama.replays.all_packs": {
    en: "All Packs",
    ja: "すべてのパック",
    zh: "全部卡包",
  },
  "nakama.replays.filter_format_aria": {
    en: "Filter replays by format",
    ja: "フォーマットでリプレイを絞り込み",
    zh: "按赛制筛选录像",
  },
  "nakama.replays.all_formats": {
    en: "All Formats",
    ja: "すべてのフォーマット",
    zh: "全部赛制",
  },
  "nakama.replays.reset_filters": {
    en: "Reset Filters",
    ja: "フィルタをリセット",
    zh: "重置筛选",
  },
  "nakama.replays.delete_btn": {
    en: "Delete",
    ja: "削除",
    zh: "删除",
  },
  "nakama.replays.delete_aria": {
    en: "Delete replay {replayId}",
    ja: "リプレイ {replayId} を削除",
    zh: "删除录像 {replayId}",
  },
  "nakama.replays.delete_confirm": {
    en: "Delete replay {replayId} ({packId} / {formatId})? This cannot be undone.",
    ja: "リプレイ {replayId} ({packId} / {formatId}) を削除しますか？この操作は取り消せません。",
    zh: "确定删除录像 {replayId} ({packId} / {formatId}) 吗？此操作无法撤销。",
  },
  "nakama.replays.delete_confirm_btn": {
    en: "Confirm Delete",
    ja: "削除を実行",
    zh: "确认删除",
  },
  "nakama.announced.replay_deleted": {
    en: "Deleted replay {replayId}.",
    ja: "リプレイ {replayId} を削除しました。",
    zh: "已删除录像 {replayId}。",
  },
  "nakama.metrics.strip_aria": {
    en: "Nakama runtime metrics and caches",
    ja: "Nakama ランタイムメトリクス・キャッシュ",
    zh: "Nakama 运行时指标与缓存",
  },
  "nakama.metrics.active_matches": {
    en: "Active Matches: {count}",
    ja: "稼働マッチ: {count}",
    zh: "进行中对局: {count}",
  },
  "nakama.metrics.initialized_completed": {
    en: "Matches: {init} init / {done} done",
    ja: "マッチ: {init} 開始 / {done} 完了",
    zh: "对局: {init} 初始化 / {done} 已完成",
  },
  "nakama.metrics.loop_max": {
    en: "Loop Max: {ms} ms",
    ja: "ループ最大: {ms} ms",
    zh: "循环峰值: {ms} ms",
  },
  "nakama.metrics.timeouts_retries": {
    en: "Forfeits: {forfeits} · CAS Retries: {cas} · Rate-Limited: {rateLimited} · Persist Errs: {failures}",
    ja: "不戦敗: {forfeits} · CAS再試行: {cas} · 制限: {rateLimited} · 保存エラー: {failures}",
    zh: "超时判负: {forfeits} · CAS 重试: {cas} · 限流: {rateLimited} · 写入错误: {failures}",
  },
  "nakama.metrics.recoveries": {
    en: "Recoveries: {launch} launch / {restart} restart",
    ja: "復旧: {launch} 起動 / {restart} 再開",
    zh: "恢复次数: {launch} 启动 / {restart} 重启",
  },
  "nakama.metrics.cache_hits_misses": {
    en: "Pack Cache H/M: {hits}/{misses}",
    ja: "パックキャッシュ H/M: {hits}/{misses}",
    zh: "卡包缓存 命中/未中: {hits}/{misses}",
  },
  "nakama.metrics.pack_cache": {
    en: "Packs Cached: {count}/{max} (evict {evictions})",
    ja: "キャッシュ済パック: {count}/{max} (退避 {evictions})",
    zh: "卡包缓存: {count}/{max} (淘汰 {evictions})",
  },
  "nakama.metrics.checkpoint_cache": {
    en: "Checkpoints: {count}/{max}",
    ja: "チェックポイント: {count}/{max}",
    zh: "检查点缓存: {count}/{max}",
  },
  "nakama.inspector.recover_series": {
    en: "Recover Series",
    ja: "シリーズを復旧",
    zh: "恢复系列赛",
  },
  "nakama.announced.recovered_series": {
    en: "Recovered series {code}.",
    ja: "シリーズ {code} を復旧しました。",
    zh: "已恢复系列赛 {code}。",
  },
  "nakama.replays.filter_outcome_aria": {
    en: "Filter replays by outcome",
    ja: "勝敗結果でリプレイを絞り込む",
    zh: "按胜负结果筛选录像",
  },
  "nakama.replays.all_outcomes": {
    en: "All Outcomes",
    ja: "すべての結果",
    zh: "全部结果",
  },
  "nakama.replays.outcome_win": {
    en: "Win",
    ja: "勝利",
    zh: "胜利",
  },
  "nakama.replays.outcome_loss": {
    en: "Loss",
    ja: "敗北",
    zh: "失败",
  },
  "nakama.replays.outcome_draw": {
    en: "Draw",
    ja: "引き分け",
    zh: "平局",
  },
  "nakama.replays.filter_since_aria": {
    en: "Filter replays since timestamp",
    ja: "開始日時でリプレイを絞り込む",
    zh: "按起始时间筛选录像",
  },
  "nakama.replays.filter_until_aria": {
    en: "Filter replays until timestamp",
    ja: "終了日時でリプレイを絞り込む",
    zh: "按截止时间筛选录像",
  },
  "nakama.replays.since_label": {
    en: "Since",
    ja: "開始",
    zh: "起始",
  },
  "nakama.replays.until_label": {
    en: "Until",
    ja: "終了",
    zh: "截止",
  },
  "nakama.replays.invalid_time_range": {
    en: "Invalid time range: Since must be before or equal to Until.",
    ja: "時間範囲が不正です: 開始日時は終了日時以前である必要があります。",
    zh: "时间范围无效: 起始时间必须早于或等于截止时间。",
  },
  "nakama.replays.select_row_aria": {
    en: "Select replay {replayId} for batch delete",
    ja: "一括削除用にリプレイ {replayId} を選択",
    zh: "选择录像 {replayId} 用于批量删除",
  },
  "nakama.replays.select_visible": {
    en: "Select Visible (max {max})",
    ja: "表示中を選択 (最大 {max})",
    zh: "选择当前可见 (最多 {max})",
  },
  "nakama.replays.clear_selection": {
    en: "Clear Selection",
    ja: "選択をクリア",
    zh: "清空选择",
  },
  "nakama.replays.selected_count": {
    en: "{count} / {max} selected",
    ja: "{count} / {max} 件選択",
    zh: "已选 {count} / {max}",
  },
  "nakama.replays.batch_limit_hint": {
    en: "Max {max} replays per batch delete reached.",
    ja: "一括削除の上限 ({max}件) に達しました。",
    zh: "已达单次批量删除上限 ({max} 条)。",
  },
  "nakama.replays.batch_delete_btn": {
    en: "Delete Selected ({count})",
    ja: "選択を削除 ({count})",
    zh: "删除所选 ({count})",
  },
  "nakama.replays.batch_delete_aria": {
    en: "Confirm deleting {count} selected replays",
    ja: "選択した {count} 件のリプレイ削除の確認",
    zh: "确认删除所选的 {count} 条录像",
  },
  "nakama.replays.batch_delete_confirm": {
    en: "Permanently delete {count} selected replay(s)? This cannot be undone.",
    ja: "選択した {count} 件のリプレイを完全に削除しますか？この操作は取り消せません。",
    zh: "确定永久删除所选的 {count} 条录像吗？此操作无法撤销。",
  },
  "nakama.replays.batch_delete_confirm_btn": {
    en: "Confirm Batch Delete",
    ja: "一括削除を実行",
    zh: "确认批量删除",
  },
  "nakama.announced.replays_batch_deleted": {
    en: "Deleted {deleted} replay(s) ({missing} already missing).",
    ja: "{deleted} 件のリプレイを削除しました（{missing} 件は既に存在しません）。",
    zh: "已删除 {deleted} 条录像（{missing} 条已不存在）。",
  },
  "nakama.metrics.checkpoints_io": {
    en: "Checkpoint H/M/E: {hits}/{misses}/{evictions}",
    ja: "チェックポイント H/M/E: {hits}/{misses}/{evictions}",
    zh: "检查点 命中/未中/淘汰: {hits}/{misses}/{evictions}",
  },
  "nakama.metrics.pack_reloads": {
    en: "Hot Reloads: {reloads} (fail {failures})",
    ja: "ホットリロード: {reloads} (失敗 {failures})",
    zh: "热重载: {reloads} (失败 {failures})",
  },
  "nakama.metrics.loop_avg": {
    en: "Loop Avg: {avgMs} ms ({count} ticks)",
    ja: "ループ平均: {avgMs} ms ({count} 回)",
    zh: "循环均值: {avgMs} ms ({count} 次)",
  },
  "nakama.metrics.abandons_watchdogs": {
    en: "Abandons: {abandons} · Watchdogs: {watchdogs}",
    ja: "放置終了: {abandons} · ウォッチドッグ: {watchdogs}",
    zh: "空房关闭: {abandons} · 看门狗终止: {watchdogs}",
  },
  "nakama.metrics.ops_pruned": {
    en: "Pruned: {rooms} rooms / {series} series",
    ja: "整理済: ルーム {rooms} / シリーズ {series}",
    zh: "已清理: 房间 {rooms} / 系列赛 {series}",
  },
  "nakama.ops.prune_rooms_btn": {
    en: "Prune Stale Rooms",
    ja: "期限切れルームを整理",
    zh: "清理过期房间",
  },
  "nakama.ops.prune_rooms_confirm": {
    en: "Prune up to 100 finished/abandoned rooms and series now?",
    ja: "終了・放置されたルームとシリーズを最大100件整理しますか？",
    zh: "立即清理最多 100 个已结束或废弃的房间与系列赛？",
  },
  "nakama.ops.prune_rooms_done": {
    en: "Pruned {rooms} room(s) and {series} series (scanned {scanned}).",
    ja: "{rooms} 件のルームと {series} 件のシリーズを整理しました（走査 {scanned} 件）。",
    zh: "已清理 {rooms} 个房间与 {series} 个系列赛（扫描 {scanned} 项）。",
  },
  "nakama.ops.prune_replays_btn": {
    en: "Prune Orphan Replays",
    ja: "孤立リプレイを整理",
    zh: "清理孤立录像",
  },
  "nakama.ops.prune_replays_confirm": {
    en: "Prune up to 100 orphaned/expired replay records now?",
    ja: "孤立・期限切れのリプレイ記録を最大100件整理しますか？",
    zh: "立即清理最多 100 条孤立或过期录像记录？",
  },
  "nakama.ops.prune_replays_done": {
    en: "Pruned {deleted} replay(s) (scanned {scanned}).",
    ja: "{deleted} 件のリプレイを整理しました（走査 {scanned} 件）。",
    zh: "已清理 {deleted} 条录像（扫描 {scanned} 项）。",
  },
  "nakama.replays.page_nav_aria": {
    en: "Replay table pagination",
    ja: "リプレイテーブルページ移動",
    zh: "录像表格分页",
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
  "studio.readonly_banner": {
    en: "This pack is mounted read-only. Card edits, draft saves, inbox uploads, batch writes, and code emission are disabled, while catalog search, localization preview, and audit inspection remain available.",
    ja: "このパックは読み取り専用でマウントされています。編集・保存・アップロード・コード生成は無効ですが、検索・プレビュー・監査閲覧は利用できます。",
    zh: "此卡包以只读方式挂载。卡牌编辑、草稿保存、收件箱上传、批量写入与代码生成已禁用，仍可浏览目录、切换语言预览及查看审计。",
  },
  "studio.readonly_action_hint": {
    en: "Disabled because this pack is mounted read-only.",
    ja: "読み取り専用マウントのため無効です。",
    zh: "卡包以只读方式挂载，此操作已禁用。",
  },
  "studio.preview_locale_announced": {
    en: "Card preview locale switched to {locale}.",
    ja: "カード表示言語を {locale} に切り替えました。",
    zh: "卡牌预览语言已切换为 {locale}。",
  },
  "studio.catalog.search_aria": {
    en: "Search Cards",
    ja: "カードを検索",
    zh: "搜索卡牌",
  },
  "studio.catalog.search_placeholder": {
    en: "Search ID, name (EN/JA/ZH), text, traits, keywords...",
    ja: "ID・名前(EN/JA/ZH)・テキスト・特性・キーワードで検索...",
    zh: "按 ID、名称(EN/JA/ZH)、文本、特征、关键词搜索...",
  },
  "studio.catalog.clear_search": {
    en: "Clear search",
    ja: "検索をクリア",
    zh: "清空搜索",
  },
  "studio.catalog.filter_set": {
    en: "Filter by Set",
    ja: "セットで絞り込み",
    zh: "按系列筛选",
  },
  "studio.catalog.all_sets": {
    en: "All Sets",
    ja: "すべてのセット",
    zh: "全部系列",
  },
  "studio.catalog.filter_type": {
    en: "Filter by Type",
    ja: "種別で絞り込み",
    zh: "按类型筛选",
  },
  "studio.catalog.all_types": {
    en: "All Types",
    ja: "すべての種別",
    zh: "全部类型",
  },
  "studio.catalog.filter_color": {
    en: "Filter by Color",
    ja: "色で絞り込み",
    zh: "按颜色筛选",
  },
  "studio.catalog.all_colors": {
    en: "All Colors",
    ja: "すべての色",
    zh: "全部颜色",
  },
  "studio.catalog.filter_status": {
    en: "Filter by Review Status",
    ja: "レビュー状態で絞り込み",
    zh: "按审核状态筛选",
  },
  "studio.catalog.all_statuses": {
    en: "All Statuses",
    ja: "すべての状態",
    zh: "全部状态",
  },
  "studio.catalog.filter_flag": {
    en: "Filter by Attention Flag",
    ja: "注目フラグで絞り込み",
    zh: "按关注标记筛选",
  },
  "studio.catalog.all_flags": {
    en: "All Flags",
    ja: "すべてのフラグ",
    zh: "全部标记",
  },
  "studio.catalog.flag_proposals": {
    en: "Has Proposals",
    ja: "提案あり",
    zh: "有待处理建议",
  },
  "studio.catalog.flag_stale": {
    en: "Stale Digest",
    ja: "ダイジェスト古い",
    zh: "摘要已过期",
  },
  "studio.catalog.flag_locked": {
    en: "Locked Fields",
    ja: "ロック済み",
    zh: "有锁定字段",
  },
  "studio.catalog.reset": {
    en: "Reset",
    ja: "リセット",
    zh: "重置",
  },
  "studio.catalog.compile_hook": {
    en: "Compile Hook ({count})",
    ja: "コンパイルフック ({count})",
    zh: "编译钩子 ({count})",
  },
  "studio.catalog.compile_builtin": {
    en: "Deterministic Compile ({count})",
    ja: "決定的コンパイル ({count})",
    zh: "确定性编译 ({count})",
  },
  "studio.catalog.llm_generate": {
    en: "LLM Generate",
    ja: "LLM 生成",
    zh: "LLM 生成",
  },
  "studio.catalog.llm_settings": {
    en: "LLM Settings",
    ja: "LLM 設定",
    zh: "LLM 设置",
  },
  "studio.catalog.export_batch": {
    en: "Export Agent Batch",
    ja: "エージェント一括出力",
    zh: "导出代理批量",
  },
  "studio.catalog.import_batch": {
    en: "Import Agent Batch",
    ja: "エージェント一括読込",
    zh: "导入代理批量",
  },
  "studio.catalog.mark_verified": {
    en: "Mark Verified",
    ja: "検証済みにする",
    zh: "标记已校验",
  },
  "studio.catalog.emit_code": {
    en: "Emit Pack Code",
    ja: "コードを生成",
    zh: "生成卡包代码",
  },
  "studio.catalog.showing_summary": {
    en: "Showing {range} of {filtered} matching ({total} total · {selected} selected)",
    ja: "{filtered}件中 {range} を表示 ({total}件中 · {selected}件選択)",
    zh: "显示匹配 {filtered} 张中的 {range} (共 {total} 张 · 已选 {selected} 张)",
  },
  "studio.catalog.select_page": {
    en: "Select Page ({count})",
    ja: "ページを選択 ({count})",
    zh: "选择本页 ({count})",
  },
  "studio.catalog.select_filtered": {
    en: "Select All Filtered ({count})",
    ja: "一致分をすべて選択 ({count})",
    zh: "全选筛选结果 ({count})",
  },
  "studio.catalog.selecting_progress": {
    en: "Selecting {loaded} / {total}...",
    ja: "選択中 {loaded} / {total}...",
    zh: "正在选择 {loaded} / {total}...",
  },
  "studio.catalog.cancel_select": {
    en: "Cancel Select",
    ja: "選択を中止",
    zh: "取消全选",
  },
  "studio.catalog.off_filter_notice": {
    en: "{selected} card(s) remain selected across active filters.",
    ja: "現在のフィルタ外を含め {selected} 件が選択されたままです。",
    zh: "已保留 {selected} 张已选卡牌（可能包含当前筛选之外的卡牌）。",
  },
  "studio.catalog.large_batch_confirm": {
    en: "Run {action} on {count} selected cards? Large batches may take a moment.",
    ja: "選択中の {count} 件に対して「{action}」を実行しますか？件数が多いため時間がかかる場合があります。",
    zh: "确定对已选的 {count} 张卡牌执行“{action}”吗？大批量操作可能需要较长时间。",
  },
  "studio.catalog.large_batch_proceed": {
    en: "Proceed ({count})",
    ja: "続行 ({count})",
    zh: "继续执行 ({count})",
  },
  "studio.catalog.clear": {
    en: "Clear",
    ja: "解除",
    zh: "清空",
  },
  "studio.catalog.table_aria": {
    en: "Pack Card Catalog",
    ja: "パックカードカタログ",
    zh: "卡包卡牌目录",
  },
  "studio.catalog.select_page_aria": {
    en: "Toggle Select Current Page",
    ja: "現在のページを全選択切替",
    zh: "切换选中当前页",
  },
  "studio.catalog.th_card": { en: "Card", ja: "カード", zh: "卡牌" },
  "studio.catalog.th_type_color": {
    en: "Type / Color",
    ja: "種別 / 色",
    zh: "类型 / 颜色",
  },
  "studio.catalog.th_status_flags": {
    en: "Status & Flags",
    ja: "状態・フラグ",
    zh: "状态与标记",
  },
  "studio.catalog.loading_rows": {
    en: "Loading pack catalog and authoring drafts...",
    ja: "カードカタログと下書きを読み込み中...",
    zh: "正在加载卡牌目录与编写草稿...",
  },
  "studio.catalog.empty_pack": {
    en: "This pack has no cards defined yet.",
    ja: "このパックにはまだカードが定義されていません。",
    zh: "此卡包尚未定义任何卡牌。",
  },
  "studio.catalog.empty_filtered": {
    en: "No cards match the current filter.",
    ja: "現在のフィルタに一致するカードがありません。",
    zh: "没有卡牌匹配当前筛选条件。",
  },
  "studio.catalog.reset_filters": {
    en: "Reset Filters",
    ja: "フィルタをリセット",
    zh: "重置筛选",
  },
  "studio.catalog.nav_aria": {
    en: "Card catalog pagination",
    ja: "カードカタログページ切り替え",
    zh: "卡牌目录分页",
  },
  "studio.catalog.first": { en: "First", ja: "最初", zh: "首页" },
  "studio.catalog.prev": { en: "Prev", ja: "前へ", zh: "上一页" },
  "studio.catalog.next": { en: "Next", ja: "次へ", zh: "下一页" },
  "studio.catalog.last": { en: "Last", ja: "最後", zh: "末页" },
  "studio.catalog.page_jump_aria": {
    en: "Jump to page (1 to {total})",
    ja: "ページ指定 (1〜{total})",
    zh: "跳转到页码 (1 至 {total})",
  },
  "studio.catalog.page_of": {
    en: "/ {total}",
    ja: "/ {total}",
    zh: "/ {total}",
  },
  "studio.catalog.per_page_aria": {
    en: "Cards per page",
    ja: "1ページあたりの件数",
    zh: "每页卡牌数量",
  },
  "studio.catalog.per_page_option": {
    en: "{size} / page",
    ja: "{size}件 / ページ",
    zh: "{size} 张 / 页",
  },
  "studio.catalog.tooltip.no_targets": {
    en: "No target cards available",
    ja: "対象カードがありません",
    zh: "没有可用的目标卡牌",
  },
  "studio.catalog.tooltip.trust_compile": {
    en: "Trust pack scripts to run hooks.compile",
    ja: "hooks.compile を実行するにはパックスクリプトを信頼してください",
    zh: "请先信任卡包脚本以运行 hooks.compile",
  },
  "studio.catalog.tooltip.uses_compile_hook": {
    en: "Uses hooks.compile ({command})",
    ja: "hooks.compile ({command}) を使用",
    zh: "使用 hooks.compile ({command})",
  },
  "studio.catalog.tooltip.uses_builtin_compiler": {
    en: "Uses built-in deterministic compiler scaffold",
    ja: "組み込みの決定論的コンパイラスキャフォールドを使用",
    zh: "使用内置确定性编译器模板",
  },
  "studio.catalog.tooltip.llm_ready": {
    en: "Using {provider}/{model}",
    ja: "使用中: {provider}/{model}",
    zh: "当前模型: {provider}/{model}",
  },
  "studio.catalog.tooltip.llm_missing_key": {
    en: "Configure LLM API key in Settings",
    ja: "設定で LLM API キーを構成してください",
    zh: "请在设置中配置 LLM API 密钥",
  },
  "studio.import_modal.invalid_json_fallback": {
    en: "Invalid JSON",
    ja: "不正な JSON です",
    zh: "无效的 JSON",
  },
  "studio.reviewer.loading_placeholder": {
    en: "Loading card reviewer...",
    ja: "カードレビュー画面を読み込み中...",
    zh: "正在加载卡牌审核视图...",
  },
  "studio.reviewer.empty_placeholder": {
    en: "Select a card from the list to inspect artwork, localization, and hybrid rules.",
    ja: "左の一覧からカードを選択してアート・多言語テキスト・ハイブリッドルールを確認してください。",
    zh: "请从左侧列表选择一张卡牌以查看卡图、多语言文本与混合规则。",
  },
  "studio.reviewer.tooltip.run_test_untrusted": {
    en: "Trust pack scripts to run card tests",
    ja: "カードテストを実行するにはパックスクリプトを信頼してください",
    zh: "请先信任卡包脚本以运行单卡测试",
  },
  "studio.reviewer.tooltip.run_test": {
    en: "Run targeted tests for this card",
    ja: "このカードの個別テストを実行",
    zh: "运行此卡牌的定向测试",
  },
  "studio.select_pack_prompt": {
    en: "Select or mount a pack from the top bar to open Card Studio.",
    ja: "上部バーからパックを選択またはマウントしてカードスタジオを開いてください。",
    zh: "请从顶部栏选择或挂载卡包以打开卡牌工坊。",
  },
  "studio.draft.no_changes": {
    en: "No draft changes to save.",
    ja: "保存する下書きの変更がありません。",
    zh: "没有需要保存的草稿修改。",
  },
  "studio.row.select_aria": {
    en: "Select {cardId}",
    ja: "{cardId} を選択",
    zh: "选择 {cardId}",
  },
  "studio.row.cost": {
    en: "Cost {cost}",
    ja: "コスト {cost}",
    zh: "费用 {cost}",
  },
  "studio.row.level": {
    en: "Lv {level}",
    ja: "Lv {level}",
    zh: "等级 {level}",
  },
  "studio.row.locked_title": {
    en: "Locked manual overrides",
    ja: "手動上書きロック",
    zh: "手动覆盖已锁定",
  },
  "studio.row.lock_badge": {
    en: "lock:{count}",
    ja: "ロック:{count}",
    zh: "锁定:{count}",
  },
  "studio.row.stale_badge": {
    en: "stale",
    ja: "古い",
    zh: "过期",
  },
  "studio.row.proposals_badge": {
    en: "+{count} prop",
    ja: "+{count} 提案",
    zh: "+{count} 建议",
  },
  "studio.status.unparsed": {
    en: "unparsed",
    ja: "未解析",
    zh: "未解析",
  },
  "studio.status.draft": {
    en: "draft",
    ja: "下書き",
    zh: "草稿",
  },
  "studio.status.needs_review": {
    en: "needs_review",
    ja: "要確認",
    zh: "待审核",
  },
  "studio.status.verified": {
    en: "verified",
    ja: "検証済み",
    zh: "已校验",
  },
  "studio.status.blocked": {
    en: "blocked",
    ja: "ブロック",
    zh: "已阻塞",
  },
  "studio.hook.cancel_btn": {
    en: "Cancel Hook",
    ja: "フックを中止",
    zh: "取消钩子",
  },
  "studio.hook.output_aria": {
    en: "Hook Job Output",
    ja: "フックジョブ出力",
    zh: "钩子任务输出",
  },
  "studio.import_modal.desc": {
    en: "Import an edited batch file from authoring/agent-batches/ or paste Agent JSON directly. Locked fields remain protected and become pendingProposals.",
    ja: "authoring/agent-batches/ の編集済みバッチファイルを選択するか、Agent JSON を直接貼り付けてください。ロック済みフィールドは pendingProposals として保護されます。",
    zh: "从 authoring/agent-batches/ 选择已编辑的批量文件，或直接粘贴代理 JSON。锁定字段会受到保护并生成 pendingProposals。",
  },
  "studio.import_modal.batch_label": {
    en: "Existing Batch File",
    ja: "既存バッチファイル",
    zh: "已有批量文件",
  },
  "studio.import_modal.batch_placeholder": {
    en: "Select exported batch...",
    ja: "エクスポート済みバッチを選択...",
    zh: "选择已导出的批量文件...",
  },
  "studio.import_modal.batch_option": {
    en: "{batchId} ({count} cards)",
    ja: "{batchId} ({count}枚)",
    zh: "{batchId} ({count} 张卡牌)",
  },
  "studio.import_modal.json_label": {
    en: "Or Paste Reviewed Agent JSON Payload",
    ja: "またはレビュー済み Agent JSON を貼り付け",
    zh: "或直接粘贴已审阅的代理 JSON 载荷",
  },
  "studio.import_modal.large_banner": {
    en: "Large JSON payload ({kb} KB) — live preview paused for typing responsiveness.",
    ja: "大きな JSON ペイロード ({kb} KB) — 入力応答性のためライブプレビューを一時停止中。",
    zh: "大型 JSON 载荷 ({kb} KB) — 为保持输入流畅已暂停实时预览。",
  },
  "studio.import_modal.preview_btn": {
    en: "Preview JSON",
    ja: "JSON をプレビュー",
    zh: "预览 JSON",
  },
  "studio.import_modal.preview_valid": {
    en: "Preview: {total} item(s) — {locked} targeting loaded locked/verified cards (will queue pendingProposals){unknownSuffix}.",
    ja: "プレビュー: {total}件 — ロック/検証済みカード対象 {locked}件 (pendingProposals へ登録){unknownSuffix}。",
    zh: "预览: 共 {total} 项 — 其中 {locked} 项针对已锁定/已校验卡牌 (将进入 pendingProposals){unknownSuffix}。",
  },
  "studio.import_modal.preview_unknown_suffix": {
    en: ", {count} unknown cardId(s)",
    ja: "、不明な cardId {count}件",
    zh: "，以及 {count} 个未知 cardId",
  },
  "studio.import_modal.preview_invalid": {
    en: "JSON preview invalid: {error}",
    ja: "JSON プレビューが無効です: {error}",
    zh: "JSON 预览无效: {error}",
  },
  "studio.import_modal.err_expected_array": {
    en: "Expected a JSON array or { items: [...] } object.",
    ja: "JSON 配列または { items: [...] } オブジェクトが必要です。",
    zh: "需要 JSON 数组或 { items: [...] } 对象。",
  },
  "studio.import_modal.submit_btn": {
    en: "Import into drafts.json",
    ja: "drafts.json へインポート",
    zh: "导入到 drafts.json",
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
  "err.rate_limit_hint": {
    en: "Rate limited; retry after {seconds}s.",
    ja: "レート制限中です。{seconds}秒後に再試行してください。",
    zh: "触发限流，请在 {seconds} 秒后重试。",
  },
  "err.rate_limit_generic": {
    en: "Rate limited by upstream provider; wait a moment and retry.",
    ja: "上流プロバイダーでレート制限中です。しばらくしてから再試行してください。",
    zh: "上游提供商触发限流，请稍后再试。",
  },
  "err.circuit_open_hint": {
    en: "Upstream LLM circuit breaker open; retry after {seconds}s.",
    ja: "上流 LLM サーキットブレーカーが開いています。{seconds}秒後に再試行してください。",
    zh: "上游 LLM 熔断器已开启，请在 {seconds} 秒后重试。",
  },
  "err.circuit_open_generic": {
    en: "Upstream LLM circuit breaker open; wait briefly and retry.",
    ja: "上流 LLM サーキットブレーカーが開いています。少し待ってから再試行してください。",
    zh: "上游 LLM 熔断器已开启，请稍后再试。",
  },
  "studio.inbox.title": {
    en: "Card Inbox ({count})",
    ja: "カード受信箱 ({count})",
    zh: "卡牌收件箱 ({count})",
  },
  "studio.inbox.scan": {
    en: "Scan",
    ja: "スキャン",
    zh: "扫描",
  },
  "studio.inbox.uploading": {
    en: "Uploading file(s) to pack inbox...",
    ja: "受信箱へアップロード中...",
    zh: "正在上传文件到收件箱...",
  },
  "studio.inbox.drop_hint": {
    en: "Drop JSON / PDF / image files into pack inbox",
    ja: "JSON / PDF / 画像ファイルを受信箱へドロップ",
    zh: "将 JSON / PDF / 图片文件拖入卡包收件箱",
  },
  "studio.inbox.upload_aria": {
    en: "Upload files to pack inbox",
    ja: "パック受信箱へファイルをアップロード",
    zh: "上传文件到卡包收件箱",
  },
  "studio.inbox.empty": {
    en: "Inbox folder is empty.",
    ja: "受信箱フォルダは空です。",
    zh: "收件箱文件夹为空。",
  },
  "studio.hooks.title": {
    en: "Plugin Fetch & Art Hooks",
    ja: "プラグイン取得・画像抽出フック",
    zh: "插件拉取与卡图钩子",
  },
  "studio.hooks.no_config": {
    en: "No studio.config.json",
    ja: "studio.config.json なし",
    zh: "无 studio.config.json",
  },
  "studio.hooks.both": {
    en: "Fetch & Art Hooks",
    ja: "取得・画像フック対応",
    zh: "支持拉取与卡图钩子",
  },
  "studio.hooks.fetch_only": {
    en: "Fetch Hook Only",
    ja: "取得フックのみ",
    zh: "仅拉取钩子",
  },
  "studio.hooks.art_only": {
    en: "Art Extract Only",
    ja: "画像抽出フックのみ",
    zh: "仅卡图提取钩子",
  },
  "studio.hooks.none": {
    en: "Optional Hooks Omitted",
    ja: "任意フック未設定",
    zh: "未配置可选钩子",
  },
  "studio.hooks.all_sets": {
    en: "All sets",
    ja: "すべてのセット",
    zh: "全部系列",
  },
  "studio.hooks.sets_aria": {
    en: "Fetch Set Filter",
    ja: "取得セット絞り込み",
    zh: "拉取系列筛选",
  },
  "studio.hooks.sets_input_aria": {
    en: "Sets to Fetch",
    ja: "取得対象セット",
    zh: "要拉取的系列",
  },
  "studio.hooks.sets_placeholder": {
    en: "Sets (comma-separated)",
    ja: "セット名（カンマ区切り）",
    zh: "系列代码（逗号分隔）",
  },
  "studio.hooks.fetch_set": {
    en: "Fetch Set",
    ja: "セット取得",
    zh: "拉取系列",
  },
  "studio.hooks.check_updates": {
    en: "Check Updates",
    ja: "更新確認",
    zh: "检查更新",
  },
  "studio.hooks.extract_art": {
    en: "Extract PDF Art",
    ja: "PDF画像抽出",
    zh: "提取 PDF 卡图",
  },
  "studio.audit.title": {
    en: "Pack Audit Summary",
    ja: "パック監査サマリー",
    zh: "卡包审计摘要",
  },
  "studio.audit.run_btn": {
    en: "Run Audit",
    ja: "監査を実行",
    zh: "运行审计",
  },
  "studio.audit.inspect_json": {
    en: "Inspect Custom Audit JSON",
    ja: "カスタム監査 JSON を確認",
    zh: "查看自定义审计 JSON",
  },
  "studio.audit.cards": {
    en: "Cards: {count}",
    ja: "カード数: {count}",
    zh: "卡牌数: {count}",
  },
  "studio.audit.verified": {
    en: "Verified: {count}",
    ja: "検証済み: {count}",
    zh: "已验证: {count}",
  },
  "studio.audit.review": {
    en: "Review: {count}",
    ja: "要レビュー: {count}",
    zh: "待审核: {count}",
  },
  "studio.audit.draft": {
    en: "Draft: {count}",
    ja: "下書き: {count}",
    zh: "草稿: {count}",
  },
  "studio.audit.unparsed": {
    en: "Unparsed: {count}",
    ja: "未解析: {count}",
    zh: "未解析: {count}",
  },
  "studio.audit.illegal_presets": {
    en: "Illegal Presets: {count}",
    ja: "不正プリセット: {count}",
    zh: "不合法预设: {count}",
  },
  "studio.audit.missing_loc": {
    en: "Missing JA/ZH: {ja}/{zh}",
    ja: "JA/ZH 未翻訳: {ja}/{zh}",
    zh: "缺少 JA/ZH: {ja}/{zh}",
  },
  "studio.audit.loading": {
    en: "Loading audit...",
    ja: "監査を読み込み中...",
    zh: "正在加载审计...",
  },
  "studio.reviewer.run_test": {
    en: "Run Card Test",
    ja: "カードテスト実行",
    zh: "运行单卡测试",
  },
  "studio.reviewer.loc_title": {
    en: "EN / JA / ZH Localization",
    ja: "EN / JA / ZH ローカライズ",
    zh: "EN / JA / ZH 多语言本地化",
  },
  "studio.reviewer.save_text": {
    en: "Save Card Text",
    ja: "カードテキスト保存",
    zh: "保存卡牌文本",
  },
  "studio.reviewer.name_en": {
    en: "Name (EN)",
    ja: "カード名 (EN)",
    zh: "名称 (EN)",
  },
  "studio.reviewer.name_ja": {
    en: "Name (JA)",
    ja: "カード名 (JA)",
    zh: "名称 (JA)",
  },
  "studio.reviewer.name_zh": {
    en: "Name (ZH)",
    ja: "カード名 (ZH)",
    zh: "名称 (ZH)",
  },
  "studio.reviewer.text_en": {
    en: "Printed Text (EN)",
    ja: "効果テキスト (EN)",
    zh: "效果文本 (EN)",
  },
  "studio.reviewer.text_ja": {
    en: "Text (JA)",
    ja: "テキスト (JA)",
    zh: "文本 (JA)",
  },
  "studio.reviewer.text_zh": {
    en: "Text (ZH)",
    ja: "テキスト (ZH)",
    zh: "文本 (ZH)",
  },
  "studio.reviewer.pending_title": {
    en: "Pending Proposals ({count}) — Protected by manualOverrides",
    ja: "保留中の提案 ({count}) — manualOverrides で保護中",
    zh: "待处理提案 ({count}) — 受 manualOverrides 保护",
  },
  "studio.reviewer.accept": {
    en: "Accept Proposal",
    ja: "提案を承認",
    zh: "接受提案",
  },
  "studio.reviewer.dismiss": {
    en: "Dismiss",
    ja: "却下",
    zh: "忽略",
  },
  "studio.reviewer.hybrid_title": {
    en: "Hybrid Rules Authoring",
    ja: "ハイブリッドルール編集",
    zh: "混合规则编写",
  },
  "studio.reviewer.ack_source": {
    en: "Acknowledge Source Change",
    ja: "元データの変更を承認",
    zh: "确认源数据变更",
  },
  "studio.reviewer.compile_card": {
    en: "Compile Card",
    ja: "カードをコンパイル",
    zh: "编译卡牌",
  },
  "studio.reviewer.llm_draft_card": {
    en: "LLM Draft Card",
    ja: "LLM 下書き生成",
    zh: "LLM 生成草稿",
  },
  "studio.reviewer.save_draft": {
    en: "Save Draft",
    ja: "下書きを保存",
    zh: "保存草稿",
  },
  "studio.reviewer.review_status": {
    en: "Review Status",
    ja: "レビューステータス",
    zh: "审核状态",
  },
  "studio.reviewer.engine_mode": {
    en: "Engine Mode",
    ja: "エンジンモード",
    zh: "引擎模式",
  },
  "studio.reviewer.spec_json": {
    en: "Declarative Spec (JSON)",
    ja: "宣言的スペック (JSON)",
    zh: "声明式规范 (JSON)",
  },
  "studio.reviewer.script_hatch": {
    en: "TypeScript Script Escape Hatch",
    ja: "TypeScript スクリプトエスケープハッチ",
    zh: "TypeScript 脚本逃生舱",
  },
  "studio.reviewer.script_placeholder": {
    en: "// Optional custom TypeScript handler snippet when declarativeSpec is insufficient",
    ja: "// declarativeSpec で不足する場合の任意 TypeScript ハンドラ",
    zh: "// 当 declarativeSpec 不足时的可选自定义 TypeScript 处理器",
  },
  "studio.reviewer.review_notes": {
    en: "Review Notes",
    ja: "レビューメモ",
    zh: "审核备注",
  },
  "studio.reviewer.review_notes_placeholder": {
    en: "Edge-case timing notes, QA status, etc.",
    ja: "タイミングの注意点や QA ステータスなど",
    zh: "边界时机说明、QA 状态等",
  },
  "studio.reviewer.llm_preview_title": {
    en: "LLM Dry-Run Preview",
    ja: "LLM ドライランプレビュー",
    zh: "LLM 试运行预览",
  },
  "studio.reviewer.unsaved_badge": {
    en: "Unsaved",
    ja: "未保存",
    zh: "未保存",
  },
  "studio.dirty.banner": {
    en: "You have unsaved edits on {cardId}. Discard them and switch, or stay to keep editing?",
    ja: "{cardId} に未保存の変更があります。破棄して切り替えますか？",
    zh: "{cardId} 有未保存的修改。是否放弃修改并切换，或留在此卡继续编辑？",
  },
  "studio.dirty.stay_btn": {
    en: "Stay & Keep Edits",
    ja: "編集を続ける",
    zh: "保留修改",
  },
  "studio.dirty.discard_btn": {
    en: "Discard & Switch",
    ja: "破棄して切替",
    zh: "放弃并切换",
  },
  "studio.import_modal.partial_page_hint": {
    en: "Preview checks the current catalog page only; full manualOverrides lock protection is enforced on server import.",
    ja: "プレビューは現在のページのみ検査します。全体のロック保護はサーバー側インポート時に検証されます。",
    zh: "预览仅检查当前列表页；完整的锁定字段保护会在服务端导入时严格校验。",
  },
  "studio.reviewer.review_diff_btn": {
    en: "Review Unsaved Diff",
    ja: "未保存差分を確認",
    zh: "查看未保存差异",
  },
  "studio.reviewer.diff_region_aria": {
    en: "Unsaved card changes diff",
    ja: "未保存のカード変更差分",
    zh: "未保存的卡牌改动差异",
  },
  "studio.reviewer.diff_empty": {
    en: "No unsaved field differences.",
    ja: "未保存の変更差分はありません。",
    zh: "没有未保存的字段差异。",
  },
  "studio.reviewer.diff_saved_label": {
    en: "Saved",
    ja: "保存済み",
    zh: "已保存",
  },
  "studio.reviewer.diff_unsaved_label": {
    en: "Unsaved",
    ja: "未保存",
    zh: "未保存",
  },
  "studio.reviewer.reset_to_saved_btn": {
    en: "Reset to Saved",
    ja: "保存済みへ戻す",
    zh: "重置为已保存",
  },
  "studio.reviewer.undo_reset_btn": {
    en: "Undo Reset",
    ja: "リセットを元に戻す",
    zh: "撤销重置",
  },
  "studio.reviewer.announced_reset": {
    en: "Reset card edits to saved baseline.",
    ja: "カードの編集内容を保存済み状態に戻しました。",
    zh: "已将卡牌编辑重置为已保存基线。",
  },
  "studio.reviewer.announced_undo_reset": {
    en: "Restored unsaved card edits.",
    ja: "未保存のカード編集内容を復元しました。",
    zh: "已恢复未保存的卡牌编辑。",
  },
  "studio.reviewer.diff_field.name_en": {
    en: "Name (EN)",
    ja: "名前 (EN)",
    zh: "名称 (EN)",
  },
  "studio.reviewer.diff_field.name_ja": {
    en: "Name (JA)",
    ja: "名前 (JA)",
    zh: "名称 (JA)",
  },
  "studio.reviewer.diff_field.name_zh": {
    en: "Name (ZH)",
    ja: "名前 (ZH)",
    zh: "名称 (ZH)",
  },
  "studio.reviewer.diff_field.text_en": {
    en: "Text (EN)",
    ja: "テキスト (EN)",
    zh: "文本 (EN)",
  },
  "studio.reviewer.diff_field.text_ja": {
    en: "Text (JA)",
    ja: "テキスト (JA)",
    zh: "文本 (JA)",
  },
  "studio.reviewer.diff_field.text_zh": {
    en: "Text (ZH)",
    ja: "テキスト (ZH)",
    zh: "文本 (ZH)",
  },
  "studio.reviewer.diff_field.status": {
    en: "Review Status",
    ja: "レビューステータス",
    zh: "审核状态",
  },
  "studio.reviewer.diff_field.engine_mode": {
    en: "Engine Mode",
    ja: "エンジンモード",
    zh: "引擎模式",
  },
  "studio.reviewer.diff_field.spec_json": {
    en: "Declarative Spec JSON",
    ja: "宣言的スペック JSON",
    zh: "声明式规格 JSON",
  },
  "studio.reviewer.diff_field.script_snippet": {
    en: "Script Hatch",
    ja: "スクリプト補足",
    zh: "脚本补充",
  },
  "studio.reviewer.diff_field.review_notes": {
    en: "Review Notes",
    ja: "レビューメモ",
    zh: "审核备注",
  },
  "studio.reviewer.diff_field.locked_fields": {
    en: "Locked Fields",
    ja: "ロック項目",
    zh: "锁定字段",
  },
  "studio.reviewer.diff_field.ack_source": {
    en: "Acknowledge Source Digest",
    ja: "ソースダイジェスト確認",
    zh: "确认源码摘要变更",
  },
  "app.openapi_button": {
    en: "API Docs",
    ja: "API ドキュメント",
    zh: "API 文档",
  },
  "app.settings_modal.readonly_hint": {
    en: "Settings file or directory is not writable (for example read-only rootfs or host UID/GID mismatch). Config changes cannot be persisted.",
    ja: "設定ファイルまたはディレクトリに書き込み権限がありません（read-only rootfs やホスト UID/GID 不一致など）。変更を保存できません。",
    zh: "设置文件或目录不可写（例如只读根文件系统或宿主机 UID/GID 不匹配），无法持久化保存更改。",
  },
  "doctor.runtime.settings_readonly_hint": {
    en: "Studio settings directory is read-only. Saving settings will fail with EACCES until volume ownership matches the container user.",
    ja: "スタジオ設定ディレクトリが読み取り専用です。ボリューム所有権をコンテナユーザーに合わせるまで設定保存は EACCES で失敗します。",
    zh: "工坊设置目录当前为只读，在卷权限与容器用户匹配前保存设置将返回 EACCES 错误。",
  },
  "doctor.runtime.oldest_job_age": {
    en: "Oldest job {seconds}s",
    ja: "最長ジョブ {seconds}秒",
    zh: "最长任务 {seconds}秒",
  },
  "openapi.title": {
    en: "Offline OpenAPI 3.1 Explorer",
    ja: "オフライン OpenAPI 3.1 エクスプローラー",
    zh: "离线 OpenAPI 3.1 接口浏览器",
  },
  "openapi.subtitle": {
    en: "Inspect server OpenAPI routes and schemas offline, or probe parameterless GET endpoints.",
    ja: "サーバーの OpenAPI ルートとスキーマをオフラインで確認し、引数なしの GET エンドポイントを試行します。",
    zh: "离线查看服务端 OpenAPI 路由与数据结构，或探测无参数 GET 只读端点。",
  },
  "openapi.reload": {
    en: "Reload Spec",
    ja: "仕様を再読込",
    zh: "重新加载规范",
  },
  "openapi.loading": {
    en: "Loading OpenAPI specification...",
    ja: "OpenAPI 仕様を読み込み中...",
    zh: "正在加载 OpenAPI 规范...",
  },
  "openapi.search_label": {
    en: "Filter path or summary",
    ja: "パスまたは概要で絞り込み",
    zh: "按路径或摘要筛选",
  },
  "openapi.search_placeholder": {
    en: "/api/nakama/replays",
    ja: "/api/nakama/replays",
    zh: "/api/nakama/replays",
  },
  "openapi.tag_label": {
    en: "Tag",
    ja: "タグ",
    zh: "分组标签",
  },
  "openapi.tag_all": {
    en: "All Tags",
    ja: "すべてのタグ",
    zh: "全部分组",
  },
  "openapi.method_label": {
    en: "Method",
    ja: "メソッド",
    zh: "请求方法",
  },
  "openapi.method_all": {
    en: "All Methods",
    ja: "すべてのメソッド",
    zh: "全部方法",
  },
  "openapi.routes_heading": {
    en: "Endpoints ({count})",
    ja: "エンドポイント ({count})",
    zh: "接口列表 ({count})",
  },
  "openapi.empty_routes": {
    en: "No routes match the current filters.",
    ja: "現在のフィルタに一致するルートがありません。",
    zh: "没有符合当前筛选条件的接口。",
  },
  "openapi.schema_label": {
    en: "Operation & Schema",
    ja: "オペレーションとスキーマ",
    zh: "接口定义与模式",
  },
  "openapi.probe_button": {
    en: "Test Read-Only GET",
    ja: "読み取り専用 GET をテスト",
    zh: "测试只读 GET",
  },
  "openapi.probing": {
    en: "Testing...",
    ja: "テスト中...",
    zh: "请求中...",
  },
  "openapi.probe_guard_hint": {
    en: "Direct test execution is restricted to safe parameterless GET endpoints.",
    ja: "直接テスト実行は安全な引数なし GET エンドポイントのみ許可されています。",
    zh: "仅允许直接测试安全的无参数 GET 只读端点。",
  },
  "openapi.probe_result_label": {
    en: "GET Probe Response ({status})",
    ja: "GET プローブ応答 ({status})",
    zh: "GET 探测响应 ({status})",
  },
  "packs.compare.title": {
    en: "Cross-Pack Format & Preset Diff",
    ja: "パック間フォーマット・プリセット差分",
    zh: "跨卡包赛制与预设卡组对比",
  },
  "packs.compare.target_label": {
    en: "Compare against pack",
    ja: "比較対象パック",
    zh: "对比目标卡包",
  },
  "packs.compare.select_placeholder": {
    en: "Select another mounted pack...",
    ja: "別のマウント済みパックを選択...",
    zh: "选择另一个已挂载卡包...",
  },
  "packs.compare.loading": {
    en: "Loading comparison pack details...",
    ja: "比較対象パックの詳細を読み込み中...",
    zh: "正在加载对比卡包详情...",
  },
  "packs.compare.empty": {
    en: "Select another mounted pack to compare FormatPolicy banlists, deck limits, and preset deck card-count deltas.",
    ja: "別のマウント済みパックを選択すると、FormatPolicy の禁止カード・デッキ制限・プリセット構成の差分を比較できます。",
    zh: "选择另一个已挂载卡包，对比 FormatPolicy 禁限表、卡组限制与预设卡组张数差异。",
  },
  "packs.compare.format_table": {
    en: "Format Policy Differences",
    ja: "フォーマット規定の差分",
    zh: "赛制规则差异",
  },
  "packs.compare.preset_table": {
    en: "Preset Deck Card Deltas",
    ja: "プリセットデッキ枚数差分",
    zh: "预设卡组张数差异",
  },
  "packs.compare.col_item": {
    en: "Format / Field",
    ja: "フォーマット / 項目",
    zh: "赛制 / 字段",
  },
  "packs.compare.col_source": {
    en: "Active ({packId})",
    ja: "現在 ({packId})",
    zh: "当前 ({packId})",
  },
  "packs.compare.col_target": {
    en: "Target ({packId})",
    ja: "比較先 ({packId})",
    zh: "目标 ({packId})",
  },
  "packs.compare.col_status": {
    en: "Delta",
    ja: "差分",
    zh: "差异状态",
  },
  "packs.compare.col_preset": {
    en: "Preset / Card",
    ja: "プリセット / カード",
    zh: "预设 / 卡牌",
  },
  "packs.compare.prefix_added": {
    en: "Added",
    ja: "追加",
    zh: "新增",
  },
  "packs.compare.prefix_removed": {
    en: "Removed",
    ja: "削除",
    zh: "移除",
  },
  "packs.compare.prefix_changed": {
    en: "Changed",
    ja: "変更",
    zh: "变更",
  },
  "packs.compare.no_diffs": {
    en: "No differences detected between selected formats or presets.",
    ja: "選択したフォーマットとプリセット間に差分はありません。",
    zh: "所选卡包的赛制与预设卡组之间没有差异。",
  },
  "packs.compare.banlist_delta": {
    en: "Banlist +{added} / -{removed} ({summary})",
    ja: "禁止カード +{added} / -{removed} ({summary})",
    zh: "禁限表 +{added} / -{removed} ({summary})",
  },
  "packs.compare.deck_limits": {
    en: "Deck min {min}, max {max}, maxCopies {copies}, seats {seats}",
    ja: "最小 {min} / 最大 {max} / 同名上限 {copies} / 席数 {seats}",
    zh: "最小 {min} / 最大 {max} / 同名上限 {copies} / 座位数 {seats}",
  },
  "nakama.replays.scrubber_title": {
    en: "Delta Replay Step Scrubber",
    ja: "差分リプレイステップスクラバー",
    zh: "增量录像单步检视器",
  },
  "nakama.replays.scrubber_step_status": {
    en: "Step {step} / {total}",
    ja: "ステップ {step} / {total}",
    zh: "第 {step} / {total} 步",
  },
  "nakama.replays.scrubber_step_aria": {
    en: "Timeline step ({step} / {total})",
    ja: "タイムライン移動 ({step} / {total})",
    zh: "时间线步进 ({step} / {total})",
  },
  "nakama.replays.prev_step": {
    en: "Prev Step",
    ja: "前のステップ",
    zh: "上一步",
  },
  "nakama.replays.next_step": {
    en: "Next Step",
    ja: "次のステップ",
    zh: "下一步",
  },
  "nakama.replays.raw_delta_toggle": {
    en: "Raw Delta",
    ja: "生デルタ表示",
    zh: "原始增量",
  },
  "nakama.replays.changed_zones": {
    en: "Changed Zones ({count})",
    ja: "変更ゾーン ({count})",
    zh: "变更区域 ({count})",
  },
  "nakama.replays.removed_zones": {
    en: "Removed Zones ({count})",
    ja: "削除ゾーン ({count})",
    zh: "移除区域 ({count})",
  },
  "nakama.replays.seats_teams_changed": {
    en: "Seats changed: {seats} · Teams changed: {teams}",
    ja: "席変更: {seats} · チーム変更: {teams}",
    zh: "座位变更: {seats} · 队伍变更: {teams}",
  },
  "nakama.replays.truncated_notice": {
    en: "Chunk truncated at maxFrames or byte cap (nextStartStep: {next}).",
    ja: "チャンクは maxFrames またはバイト上限で切り詰められました (nextStartStep: {next})。",
    zh: "分块已受 maxFrames 或字节上限截断 (nextStartStep: {next})。",
  },
  "nakama.replays.no_frames": {
    en: "No timeline frames available in chunk.",
    ja: "チャンク内にタイムラインフレームがありません。",
    zh: "当前分块不包含时间线帧。",
  },
  "nakama.replays.non_delta_hint": {
    en: "Showing full anchor frame (deltaFrames unavailable for this step).",
    ja: "アンカーフレーム全体を表示中（このステップには deltaFrames がありません）。",
    zh: "正在显示完整锚点帧（此步骤无增量 deltaFrames）。",
  },
  "nakama.replays.import_chunk_json": {
    en: "Import Chunk JSON",
    ja: "チャンク JSON 読込",
    zh: "导入分块 JSON",
  },
  "nakama.replays.import_chunk_placeholder": {
    en: "Paste a ReplayTimelineChunk JSON payload for offline scrubbing...",
    ja: "オフライン検証用の ReplayTimelineChunk JSON を貼り付け...",
    zh: "粘贴 ReplayTimelineChunk JSON 数据进行离线单步检视...",
  },
  "nakama.replays.import_chunk_file": {
    en: "Load Chunk File",
    ja: "チャンクファイル読込",
    zh: "读取分块文件",
  },
  "nakama.replays.import_chunk_invalid": {
    en: "Invalid ReplayTimelineChunk JSON (requires frames[] array).",
    ja: "不正な ReplayTimelineChunk JSON です（frames[] 配列が必要）。",
    zh: "ReplayTimelineChunk JSON 格式无效（需要包含 frames[] 数组）。",
  },
  "nakama.replays.viewer_kind_label": {
    en: "Frame Viewer",
    ja: "視点モード",
    zh: "帧视角",
  },
  "nakama.replays.viewer_seat_label": {
    en: "Seat Index",
    ja: "席番号",
    zh: "座位索引",
  },
  "nakama.replays.fetch_frames": {
    en: "Load Delta Frames",
    ja: "差分フレーム読込",
    zh: "加载增量帧",
  },
  "nakama.replays.loading_frames": {
    en: "Loading replay frames...",
    ja: "リプレイフレームを読み込み中...",
    zh: "正在加载录像帧...",
  },
  "nakama.replays.frame_preview_label": {
    en: "Step {step} Frame Payload",
    ja: "ステップ {step} フレーム内容",
    zh: "第 {step} 步帧数据",
  },
  "nakama.series.reason_label": {
    en: "Outcome Reasons",
    ja: "終了理由",
    zh: "结束原因",
  },
  "nakama.series.reason.waiting_forfeit": {
    en: "Waiting Forfeit ({reason})",
    ja: "待機タイムアウト敗北 ({reason})",
    zh: "等待超时判负 ({reason})",
  },
  "nakama.series.reason.clock_timeout": {
    en: "Clock Timeout ({reason})",
    ja: "持ち時間切れ ({reason})",
    zh: "计时超时 ({reason})",
  },
  "nakama.series.reason.watchdog": {
    en: "Match Lifetime Limit ({reason})",
    ja: "対局時間上限終了 ({reason})",
    zh: "对局时长上限结束 ({reason})",
  },
  "nakama.series.reason.abandoned": {
    en: "Abandoned ({reason})",
    ja: "放棄終了 ({reason})",
    zh: "弃局结束 ({reason})",
  },
  "nakama.series.reason.ko": {
    en: "Knockout ({reason})",
    ja: "決着 ({reason})",
    zh: "击倒结束 ({reason})",
  },
  "nakama.series.reason.other": {
    en: "Board Result ({reason})",
    ja: "対戦結果 ({reason})",
    zh: "对局结果 ({reason})",
  },
  "studio.inbox.file_too_large": {
    en: 'File "{name}" exceeds the {maxMb} MiB upload limit.',
    ja: 'ファイル "{name}" はアップロード上限 ({maxMb} MiB) を超えています。',
    zh: '文件 "{name}" 超出了 {maxMb} MiB 上传上限。',
  },
  "packs.dirty.board_confirm": {
    en: "Discard unsaved board topology edits?",
    ja: "未保存の盤面トポロジー編集を破棄しますか？",
    zh: "要放弃未保存的棋盘拓扑编辑吗？",
  },
  "packs.dirty.pack_confirm": {
    en: "Discard unsaved pack edits for {packId}?",
    ja: "パック {packId} の未保存の編集を破棄しますか？",
    zh: "要放弃卡包 {packId} 中未保存的编辑吗？",
  },
  "packs.presets.validate_active_btn": {
    en: "Validate Active Preset",
    ja: "選択中プリセットを検証",
    zh: "校验当前预设",
  },
  "packs.diag.jump_label": {
    en: "Jump to {target} ({path})",
    ja: "{target} ({path}) へ移動",
    zh: "跳转至 {target} ({path})",
  },
  "packs.diag.target_formats": {
    en: "Formats JSON",
    ja: "フォーマット JSON",
    zh: "赛制 JSON",
  },
  "packs.diag.target_presets": {
    en: "Presets JSON",
    ja: "プリセット JSON",
    zh: "预设 JSON",
  },
  "packs.diag.target_board": {
    en: "Board JSON",
    ja: "盤面 JSON",
    zh: "棋盘 JSON",
  },
  "doctor.matrix.restage_btn": {
    en: "Re-stage",
    ja: "再ステージ",
    zh: "重新分发",
  },
  "doctor.matrix.restage_aria": {
    en: "Re-stage {packId}",
    ja: "{packId} を再ステージ",
    zh: "重新分发 {packId}",
  },
  "doctor.copy_json_btn": {
    en: "Copy Diagnostics JSON",
    ja: "診断 JSON をコピー",
    zh: "复制诊断 JSON",
  },
  "doctor.copied_json": {
    en: "Copied diagnostics JSON",
    ja: "診断 JSON をコピーしました",
    zh: "已复制诊断 JSON",
  },
  "doctor.runtime.card_cache_mb": {
    en: "Card Cache: {mb} MB ({dist} dist)",
    ja: "カードキャッシュ: {mb} MB (dist {dist})",
    zh: "卡牌缓存: {mb} MB (dist {dist})",
  },
  "doctor.runtime.pack_mutex": {
    en: "Pack Mutex: {active} active / {waiting} waiting",
    ja: "パックMutex: {active} 実行 / {waiting} 待機",
    zh: "卡包互斥锁: {active} 占用 / {waiting} 等待",
  },
  "doctor.runtime.job_cleanup": {
    en: "Job Cleanup: {truncated} truncated / {reaped} reaped",
    ja: "ジョブ整理: {truncated} 切り詰め / {reaped} 回収",
    zh: "任务清理: {truncated} 截断 / {reaped} 回收",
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
  FORBIDDEN: {
    en: "Operation is not permitted for the current credentials.",
    ja: "現在の認証情報ではこの操作は許可されていません。",
    zh: "当前凭据无权执行此操作。",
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
  INVALID_CURSOR: {
    en: "Pagination cursor token is invalid.",
    ja: "ページネーションカーソルが無効です。",
    zh: "分页游标令牌无效。",
  },
  INVALID_DELTA_ENCODE: {
    en: "deltaEncode query parameter must be a boolean.",
    ja: "deltaEncode パラメータは真偽値である必要があります。",
    zh: "deltaEncode 参数必须为布尔值。",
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
  INVALID_LIMIT: {
    en: "Requested page limit or count is out of allowed bounds.",
    ja: "指定された上限または件数が許容範囲外です。",
    zh: "请求的页大小或数量超出允许范围。",
  },
  INVALID_MANIFEST: {
    en: "Pack manifest JSON failed validation.",
    ja: "パックマニフェストJSONの検証に失敗しました。",
    zh: "卡包清单 JSON 校验失败。",
  },
  INVALID_MAX_AGE_MS: {
    en: "Maximum age timestamp threshold must be a non-negative integer.",
    ja: "最大保持期間 (ms) は 0 以上の整数である必要があります。",
    zh: "最大保留时长 (ms) 必须为非负整数。",
  },
  INVALID_MAX_DELETES: {
    en: "maxDeletes must be an integer between 1 and 100.",
    ja: "maxDeletes は 1〜100 の整数である必要があります。",
    zh: "maxDeletes 必须为 1 到 100 之间的整数。",
  },
  INVALID_MAX_FRAMES: {
    en: "maxFrames must be an integer between 1 and 200.",
    ja: "maxFrames は 1〜200 の整数である必要があります。",
    zh: "maxFrames 必须为 1 到 200 之间的整数。",
  },
  INVALID_MAX_RESPONSE_BYTES: {
    en: "Requested response byte cap is outside allowed bounds.",
    ja: "レスポンスバイト上限が許容範囲外です。",
    zh: "请求的响应字节上限超出允许范围。",
  },
  INVALID_MAX_SCAN_PAGES: {
    en: "maxScanPages is outside allowed bounds.",
    ja: "maxScanPages が許容範囲外です。",
    zh: "maxScanPages 超出允许范围。",
  },
  INVALID_OUTCOME: {
    en: "Replay outcome filter must be win, loss, or draw.",
    ja: "リプレイ勝敗フィルタは win / loss / draw のいずれかを指定してください。",
    zh: "录像胜负筛选必须为 win、loss 或 draw。",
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
  INVALID_REPLAY_IDS: {
    en: "Batch delete requires 1 to 25 valid replay IDs.",
    ja: "一括削除には有効なリプレイIDを 1〜25 件指定してください。",
    zh: "批量删除需要 1 到 25 个有效的录像 ID。",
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
  INVALID_SINCE_MS: {
    en: "Since timestamp must be a valid non-negative integer and <= Until.",
    ja: "開始タイムスタンプは 0 以上の整数かつ終了日時以前である必要があります。",
    zh: "起始时间戳必须为有效的非负整数且不晚于截止时间。",
  },
  INVALID_START_STEP: {
    en: "startStep must be a non-negative integer.",
    ja: "startStep は 0 以上の整数である必要があります。",
    zh: "startStep 必须为非负整数。",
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
  INVALID_UNTIL_MS: {
    en: "Until timestamp must be a valid non-negative integer and >= Since.",
    ja: "終了タイムスタンプは 0 以上の整数かつ開始日時以降である必要があります。",
    zh: "截止时间戳必须为有效的非负整数且不早于起始时间。",
  },
  INVALID_VIEWER_KIND: {
    en: "viewerKind must be spectator or seat.",
    ja: "viewerKind は spectator または seat を指定してください。",
    zh: "viewerKind 必须为 spectator 或 seat。",
  },
  INVALID_VIEWER_SEAT: {
    en: "viewerSeat must be a valid non-negative integer seat index.",
    ja: "viewerSeat は 0 以上の整数席番号である必要があります。",
    zh: "viewerSeat 必须为非负整数座位索引。",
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
  LLM_CIRCUIT_OPEN: {
    en: "Upstream LLM circuit breaker is temporarily open after repeated failures.",
    ja: "連続エラーのため上流 LLM サーキットブレーカーが一時的に開放されています。",
    zh: "由于连续请求失败，上游 LLM 熔断器已暂时开启。",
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
  LLM_RATE_LIMITED: {
    en: "LLM provider rate-limited this request. Wait briefly and retry.",
    ja: "LLM プロバイダーでレート制限が発生しました。少し待ってから再試行してください。",
    zh: "LLM 提供商触发限流，请稍等后重试。",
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
  RATE_LIMITED: {
    en: "Too many requests in a short window. Retry shortly.",
    ja: "短時間にリクエストが集中しました。少し待ってから再試行してください。",
    zh: "短时间内请求过于频繁，请稍后重试。",
  },
  READ_ONLY_PACK: {
    en: "This pack is mounted read-only and cannot be modified.",
    ja: "このパックは読み取り専用でマウントされているため変更できません。",
    zh: "此卡包以只读方式挂载，无法修改。",
  },
  REPLAY_BUILD_FAILED: {
    en: "Failed to simulate or build replay frames upstream.",
    ja: "上流でリプレイフレームの構築に失敗しました。",
    zh: "上游构建录像帧失败。",
  },
  REPLAY_NOT_FOUND: {
    en: "Requested replay was not found or is no longer accessible.",
    ja: "指定されたリプレイが見つからないか、アクセスできません。",
    zh: "未找到指定的录像或无权访问。",
  },
  REPLAY_TOO_LARGE: {
    en: "Replay response exceeds byte limit. Lower maxFrames or enable deltaEncode.",
    ja: "リプレイ応答がサイズ上限を超えました。maxFrames を減らすか deltaEncode を有効にしてください。",
    zh: "录像响应超出大小上限，请减少 maxFrames 或启用 deltaEncode。",
  },
  REQUEST_ABORTED: {
    en: "Request was aborted before completion.",
    ja: "リクエストは完了前に中断されました。",
    zh: "请求在完成前已中止。",
  },
  REQUEST_TIMEOUT: {
    en: "Request to studio server timed out.",
    ja: "スタジオサーバーへのリクエストがタイムアウトしました。",
    zh: "请求工坊服务端超时。",
  },
  REVISION_CONFLICT: {
    en: "Draft revision conflict. Reload latest drafts before saving.",
    ja: "下書きのリビジョン競合が発生しました。最新の下書きを再読込してください。",
    zh: "草稿版本冲突，请先重新加载最新草稿再保存。",
  },
  SERIES_ALREADY_STARTED: {
    en: "Series next match has already started or series has finished.",
    ja: "シリーズの次戦は既に開始されているか、シリーズが終了しています。",
    zh: "系列赛下一局已开始或系列赛已结束。",
  },
  SERIES_NOT_FOUND: {
    en: "Requested series code was not found.",
    ja: "指定されたシリーズコードが見つかりません。",
    zh: "未找到指定的系列赛代码。",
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
  SSE_CLIENT_LIMIT: {
    en: "Maximum active job stream connections reached. Close another tab and reconnect.",
    ja: "同時ライブストリーム接続数の上限に達しました。他のタブを閉じて再接続してください。",
    zh: "已达到并发日志流连接上限，请关闭其他标签页后重连。",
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
  VERSION_CONFLICT: {
    en: "Concurrent storage version conflict. Reload and try again.",
    ja: "保存データのバージョン競合が発生しました。再読込して再試行してください。",
    zh: "存储版本发生并发冲突，请重新加载后再试。",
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
