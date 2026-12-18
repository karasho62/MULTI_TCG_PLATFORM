class_name TcgI18n
extends RefCounted

## Runtime localization manager: English primary -> Japanese secondary -> Chinese tertiary.

const LOCALES: PackedStringArray = ["en", "ja", "zh"]

var current_locale: String = "en"

const UI_STRINGS: Dictionary = {
	"app.title": {"en": "MULTI-TCG TABLETOP", "ja": "マルチTCGテーブルトップ", "zh": "多TCG桌面平台"},
	"nav.lobby": {"en": "Lobby", "ja": "ロビー", "zh": "大厅"},
	"nav.tabletop": {"en": "Tabletop", "ja": "対戦テーブル", "zh": "对战桌"},
	"nav.deck_lab": {"en": "Deck Lab", "ja": "デッキラボ", "zh": "组牌实验室"},
	"nav.replays": {"en": "Replays", "ja": "リプレイ", "zh": "战局回放"},
	"nav.cosmetics": {"en": "Cosmetics", "ja": "カスタマイズ", "zh": "外观定制"},
	"lobby.connect": {"en": "Connect Server", "ja": "サーバー接続", "zh": "连接服务器"},
	"lobby.connected": {"en": "Connected", "ja": "接続済み", "zh": "已连接"},
	"lobby.create_room": {"en": "Create Private Room", "ja": "ルーム作成", "zh": "创建私密房"},
	"lobby.join_room": {"en": "Join Room Code", "ja": "ルーム参加", "zh": "输入房号加入"},
	"lobby.waiting": {"en": "Waiting for players…", "ja": "参加者を待っています…", "zh": "等待玩家加入…"},
	"lobby.leave_room": {"en": "Leave Room", "ja": "ルームを退出", "zh": "离开房间"},
	"lobby.join_series": {"en": "Join Team Series", "ja": "団体戦に参加", "zh": "加入团体赛"},
	"lobby.hotseat": {"en": "Hotseat Self-Test", "ja": "一人複数席テスト", "zh": "单窗多视角自测"},
	"lobby.practice_bot": {"en": "Solo vs Practice Bot", "ja": "AI練習対戦", "zh": "单人陪练 Bot"},
	"lobby.spectate": {"en": "Spectate Match", "ja": "観戦する", "zh": "观战对局"},
	"lobby.team_series": {"en": "Team Series (2on2 / 3on3)", "ja": "団体戦 (2on2 / 3on3)", "zh": "并行团体赛 (2on2 / 3on3)"},
	"table.end_phase": {"en": "End Phase", "ja": "フェイズ終了", "zh": "结束阶段"},
	"table.pass": {"en": "Pass Priority", "ja": "パス", "zh": "让过优先权"},
	"table.concede": {"en": "Concede", "ja": "投了", "zh": "认输"},
	"table.cancel": {"en": "Cancel", "ja": "キャンセル", "zh": "取消"},
	"table.rematch": {"en": "Rematch", "ja": "再戦", "zh": "再来一局"},
	"table.auto_pay": {"en": "Smart Auto-Pay", "ja": "自動コスト支払", "zh": "智能自动付资源"},
	"table.square_cards": {"en": "Square Cards", "ja": "スクエア表示", "zh": "方形卡紧凑视图"},
	"table.teammate_hand": {"en": "Teammate Hand", "ja": "味方の手札", "zh": "队友手牌"},
	"table.target_team": {"en": "Target team", "ja": "チームを対象にする", "zh": "选择该队为目标"},
	"table.attack_shield_base": {"en": "⚔ Attack Shield/Base", "ja": "⚔ シールド/ベースを攻撃", "zh": "⚔ 攻击护盾/基地"},
	"table.inspector": {"en": "Card Inspector", "ja": "カード詳細", "zh": "卡牌检视"},
	"table.waiting_opponent": {"en": "Waiting for opponent / bot…", "ja": "相手 / Botの行動を待っています…", "zh": "等待对手 / Bot 行动…"},
	"table.pass_device": {"en": "Pass device to P%d — loading seat view…", "ja": "端末を P%d に渡してください — 視点を切替中…", "zh": "请将设备交给 P%d — 正在切换视角…"},
	"cosmetics.title": {"en": "COSMETICS & LOCAL ASSET PACKS", "ja": "カスタマイズ & ローカル素材パック", "zh": "外观定制与本地资源包"},
	"cosmetics.playmat": {"en": "Tabletop Playmat Theme", "ja": "プレイマットテーマ", "zh": "桌面牌垫主题"},
	"cosmetics.sleeve": {"en": "Card Sleeve Design", "ja": "カードスリーブデザイン", "zh": "卡背保护套样式"},
	"cosmetics.mute_sfx": {"en": "Mute Tabletop Procedural Audio SFX", "ja": "効果音（SFX）をミュート", "zh": "静音桌面程序化音效"},
	"cosmetics.art_dir": {"en": "Local Card Artwork Directory (Zero Bundled IP Art)", "ja": "ローカルカード画像ディレクトリ", "zh": "本地卡图目录（零内置版权图）"},
	"cosmetics.reload_art": {"en": "Apply & Reload Art", "ja": "設定を適用して画像を再読込", "zh": "应用并重新加载卡图"},
	"art.local": {"en": "Local image", "ja": "ローカル画像", "zh": "本地图片"},
	"art.enlarge": {"en": "Enlarge image", "ja": "画像を拡大", "zh": "查看大图"},
	"art.text": {"en": "Text-only image", "ja": "テキストのみの画像", "zh": "文字占位图"},
	"art.unavailable": {"en": "Image unavailable", "ja": "画像なし", "zh": "暂无可用图片"},
	"table.action_log": {"en": "Match Log", "ja": "対戦ログ", "zh": "对局日志"},
	"replay.play": {"en": "Play", "ja": "再生", "zh": "播放"},
	"replay.pause": {"en": "Pause", "ja": "一時停止", "zh": "暂停"},
	"replay.step_back": {"en": "◀ Rewind", "ja": "◀ 1手戻る", "zh": "◀ 上一步"},
	"replay.step_fwd": {"en": "Next ▶", "ja": "1手進む ▶", "zh": "下一步 ▶"},
	"deck.save": {"en": "Save Deck", "ja": "デッキ保存", "zh": "保存卡组"},
	"deck.delete": {"en": "Delete Deck", "ja": "デッキを削除", "zh": "删除卡组"},
	"deck.export": {"en": "Export JSON", "ja": "JSON出力", "zh": "导出 JSON"},
	"deck.import": {"en": "Import JSON", "ja": "JSON読込", "zh": "导入 JSON"},
	"deck.test_bot": {"en": "Test vs Bot", "ja": "Botと試運転", "zh": "立即对战 Bot"},
	"deck.legal": {"en": "LEGAL", "ja": "使用可能", "zh": "合法卡组"},
	"deck.draft": {"en": "DRAFT / INCOMPLETE", "ja": "下書き / 未完成", "zh": "草稿 / 未满足构筑"},
	"deck.title": {"en": "DECK BUILDER", "ja": "デッキビルダー", "zh": "卡组构筑器"},
	"deck.search_placeholder": {"en": "Search card name, ID, trait, or effect text (EN/JA/ZH)...", "ja": "カード名・ID・特徴・効果テキストを検索 (EN/JA/ZH)…", "zh": "搜索卡牌名称、ID、特征或效果文本 (EN/JA/ZH)…"},
	"deck.all_colors": {"en": "All Colors", "ja": "すべての色", "zh": "全部颜色"},
	"deck.all_types": {"en": "All Types", "ja": "すべてのタイプ", "zh": "全部类型"},
	"deck.prev": {"en": "Prev", "ja": "前へ", "zh": "上一页"},
	"deck.next": {"en": "Next", "ja": "次へ", "zh": "下一页"},
	"deck.default_name": {"en": "New Custom Deck", "ja": "新規カスタムデッキ", "zh": "新自定义卡组"},
	"deck.name_placeholder": {"en": "Deck Name", "ja": "デッキ名", "zh": "卡组名称"},
	"deck.select_pack_hint": {"en": "Select a pack in Lobby to begin", "ja": "ロビーでパックを選択して開始してください", "zh": "请先在大厅选择扩展包"},
	"deck.clear": {"en": "Clear", "ja": "クリア", "zh": "清空"},
	"deck.test_hotseat": {"en": "Test Hotseat", "ja": "ホットシート試運転", "zh": "单窗自测"},
	"deck.saved_decks": {"en": "SAVED DECKS", "ja": "保存済みデッキ", "zh": "已保存卡组"},
	"deck.json_title": {"en": "Deck JSON", "ja": "デッキ JSON", "zh": "卡组 JSON"},
	"deck.export_title": {"en": "Export Deck JSON (Copy)", "ja": "デッキ JSON エクスポート（コピー）", "zh": "导出卡组 JSON（复制）"},
	"deck.import_title": {"en": "Import Deck JSON (Paste & Confirm)", "ja": "デッキ JSON インポート（貼付して確定）", "zh": "导入卡组 JSON（粘贴并确认）"},
	"deck.section_option": {"en": "Section: %s (%d-%d)", "ja": "セクション: %s (%d-%d)", "zh": "分区: %s (%d-%d)"},
	"deck.err_type_not_allowed": {"en": "%s: card type not allowed", "ja": "%s: 使用できないカードタイプです", "zh": "%s: 该分区不允许此卡牌类型"},
	"deck.err_copy_limit": {"en": "%s: copy limit %d", "ja": "%s: 上限枚数は %d 枚です", "zh": "%s: 同名卡上限为 %d 张"},
	"deck.err_section_count": {"en": "%s requires %d–%d cards", "ja": "%s は %d–%d 枚必要です", "zh": "%s 需要 %d–%d 张卡牌"},
	"deck.unsaved_draft": {"en": "Unsaved draft", "ja": "未保存の下書き", "zh": "未保存草稿"},
	"deck.err_unknown_section": {"en": "Unknown section: %s", "ja": "不明なセクション: %s", "zh": "未知分区: %s"},
	"deck.err_section_full": {"en": "Section full: %s", "ja": "セクションの上限に達しました: %s", "zh": "分区已满: %s"},
	"deck.err_invalid_json": {"en": "Invalid deck JSON format.", "ja": "デッキ JSON の形式が不正です。", "zh": "卡组 JSON 格式无效。"},
	"deck.err_pack_mismatch": {"en": "Import rejected: packId mismatch (%s != %s)", "ja": "インポート拒否: packId 不一致 (%s != %s)", "zh": "拒绝导入: packId 不匹配 (%s != %s)"},
	"deck.section_header": {"en": "[%s] (%d cards)", "ja": "[%s] (%d 枚)", "zh": "[%s] (%d 张)"},
	"deck.cost_curve": {"en": "Cost Curve (Total %d): C0:%d | C1:%d | C2:%d | C3:%d | C4:%d | C5+:%d", "ja": "コストカーブ (計 %d): C0:%d | C1:%d | C2:%d | C3:%d | C4:%d | C5+:%d", "zh": "费用曲线 (共 %d 张): C0:%d | C1:%d | C2:%d | C3:%d | C4:%d | C5+:%d"},
	"deck.saved_status": {"en": "Saved [%s] — %s", "ja": "保存済み [%s] — %s", "zh": "已保存 [%s] — %s"},
	"deck.saved_draft_status": {"en": "Saved — %s", "ja": "保存済み — %s", "zh": "已保存 — %s"},
	"deck.incomplete": {"en": "Incomplete", "ja": "未完成", "zh": "未完成"},
	"deck.deleted_status": {"en": "Deck deleted · Unsaved draft", "ja": "デッキを削除しました · 未保存の下書き", "zh": "已删除卡组 · 未保存草稿"},
	"common.face_down_card": {"en": "Face-Down Card", "ja": "伏せカード", "zh": "里侧盖放卡牌"},
	"common.hidden": {"en": "Hidden", "ja": "非公開", "zh": "隐藏"},
	"status.offline": {"en": "Offline", "ja": "オフライン", "zh": "离线"},
	"status.disconnected": {"en": "Disconnected", "ja": "切断済み", "zh": "已断开"},
	"status.reconnecting": {"en": "Reconnecting...", "ja": "再接続中…", "zh": "正在重连…"},
	"status.refreshed": {"en": "Refreshed", "ja": "更新済み", "zh": "已刷新"},
	"status.session": {"en": "Session", "ja": "セッション", "zh": "会话"},
	"status.auth_failed": {"en": "Auth Failed", "ja": "認証失敗", "zh": "认证失败"},
	"lobby.col_server": {"en": "1. SERVER & GAME PACK", "ja": "1. サーバー & ゲームパック", "zh": "1. 服务器与游戏扩展包"},
	"lobby.col_play": {"en": "2. PLAY & SELF-TEST", "ja": "2. 対戦 & セルフテスト", "zh": "2. 对战与自测"},
	"lobby.col_series": {"en": "3. TEAM SERIES (2on2 / 3on3)", "ja": "3. 団体戦 (2on2 / 3on3)", "zh": "3. 团体赛 (2on2 / 3on3)"},
	"lobby.endpoint_placeholder": {"en": "Nakama Endpoint URL", "ja": "Nakama エンドポイント URL", "zh": "Nakama 服务器地址"},
	"lobby.server_key_placeholder": {"en": "Server Key", "ja": "サーバーキー", "zh": "服务器密钥"},
	"lobby.room_code_placeholder": {"en": "Enter 6-char room code...", "ja": "6桁のルームコードを入力…", "zh": "输入6位房间号…"},
	"lobby.spectate_placeholder": {"en": "Match ID to spectate...", "ja": "観戦する対戦 ID を入力…", "zh": "输入要观战的对局 ID…"},
	"lobby.series_code_placeholder": {"en": "Series code...", "ja": "団体戦コード…", "zh": "输入团体赛代码…"},
	"lobby.left_room": {"en": "Left waiting room.", "ja": "待機ルームを退出しました。", "zh": "已离开等待房间。"},
	"lobby.series_board_count": {"en": "%don%d (%d Boards)", "ja": "%don%d (%d 卓)", "zh": "%don%d (%d 桌)"},
	"lobby.inspect_series": {"en": "Inspect", "ja": "状況確認", "zh": "查看"},
	"lobby.series_hint": {"en": "Create a Team Series, or enter a code and click Join Team Series first (Inspect requires membership).", "ja": "団体戦を作成するか、コードを入力して先に「団体戦に参加」を押してください（状況確認には参加が必要です）。", "zh": "请先创建团体赛，或输入代码后点击「加入团体赛」（查看状态需先加入）。"},
	"lobby.team_label": {"en": "Team %s", "ja": "チーム %s", "zh": "%s 队"},
	"lobby.board_label": {"en": "Board %d", "ja": "第%d卓", "zh": "第 %d 桌"},
	"lobby.auth_error": {"en": "Auth error: %s", "ja": "認証エラー: %s", "zh": "认证错误: %s"},
	"lobby.series_not_member": {"en": "[%s] %s — Join Team Series first if you are not yet a member.", "ja": "[%s] %s — 未参加の場合は先に「団体戦に参加」を押してください。", "zh": "[%s] %s — 若尚未加入，请先点击「加入团体赛」。"},
	"lobby.connecting": {"en": "Connecting...", "ja": "接続中…", "zh": "正在连接…"},
	"lobby.preset_prefix": {"en": "[Preset] %s", "ja": "[プリセット] %s", "zh": "[预设] %s"},
	"lobby.my_deck_prefix": {"en": "[My Deck] %s", "ja": "[マイデッキ] %s", "zh": "[我的卡组] %s"},
	"lobby.connect_pack_first": {"en": "Connect & select a pack first.", "ja": "先に接続してパックを選択してください。", "zh": "请先连接服务器并选择扩展包。"},
	"lobby.room_matched": {"en": "Room Code: %s\nMatch ID: %s", "ja": "ルームコード: %s\n対戦 ID: %s", "zh": "房间号: %s\n对局 ID: %s"},
	"lobby.room_waiting_fmt": {"en": "%s\nRoom Code: %s\nSeats: %d/%d ready", "ja": "%s\nルームコード: %s\n準備完了: %d/%d 席", "zh": "%s\n房间号: %s\n已就绪席位: %d/%d"},
	"lobby.series_banner": {"en": "Series %s (%s) · A %d - %d B", "ja": "団体戦 %s (%s) · A %d - %d B", "zh": "团体赛 %s (%s) · A %d - %d B"},
	"lobby.series_board_row": {"en": "Board %d · A: %s · B: %s · Winner: %s", "ja": "第%d卓 · A: %s · B: %s · 勝者: %s", "zh": "第 %d 桌 · A: %s · B: %s · 胜方: %s"},
	"lobby.slot_taken": {"en": "taken", "ja": "着席", "zh": "已占"},
	"lobby.slot_open": {"en": "open", "ja": "空席", "zh": "空位"},
	"lobby.spectate_short": {"en": "Spectate", "ja": "観戦", "zh": "观战"},
	"lobby.join_short": {"en": "Join", "ja": "参加", "zh": "加入"},
	"lobby.series_banner_board": {"en": "%s · Board %d", "ja": "%s · 第%d卓", "zh": "%s · 第 %d 桌"},
	"table.waiting_match": {"en": "WAITING FOR MATCH", "ja": "対戦待機中", "zh": "等待对局开始"},
	"table.clocks_empty": {"en": "Clocks: --", "ja": "時計: --", "zh": "计时: --"},
	"table.hover_inspect": {"en": "Hover any card to inspect", "ja": "カードにカーソルを合わせて詳細表示", "zh": "悬停任意卡牌以查看详情"},
	"table.card_meta_fmt": {"en": "%s · %s · Lv.%d / Cost %d · [%s]", "ja": "%s · %s · Lv.%d / コスト %d · [%s]", "zh": "%s · %s · 等级%d / 费用%d · [%s]"},
	"table.stats_ap_hp_dmg": {"en": "\n[b]Current Stats:[/b] AP %d / HP %d (Damage: %d)", "ja": "\n[b]現在ステータス:[/b] AP %d / HP %d (ダメージ: %d)", "zh": "\n[b]当前属性:[/b] AP %d / HP %d (伤害: %d)"},
	"table.stats_hp_dmg": {"en": "\n[b]Current Stats:[/b] HP %d (Damage: %d)", "ja": "\n[b]現在ステータス:[/b] HP %d (ダメージ: %d)", "zh": "\n[b]当前属性:[/b] HP %d (伤害: %d)"},
	"table.stats_bonus": {"en": "\n[b]Bonus Stats:[/b] +%d / +%d", "ja": "\n[b]修正値:[/b] +%d / +%d", "zh": "\n[b]加成属性:[/b] +%d / +%d"},
	"table.stats_generic": {"en": "\n[b]Stats:[/b] %s", "ja": "\n[b]ステータス:[/b] %s", "zh": "\n[b]属性:[/b] %s"},
	"table.attached_fmt": {"en": "\n[color=#fde68a][b]Attached:[/b] %s[/color]", "ja": "\n[color=#fde68a][b]装着:[/b] %s[/color]", "zh": "\n[color=#fde68a][b]附着:[/b] %s[/color]"},
	"table.match_over_fmt": {"en": "MATCH OVER · %s", "ja": "対戦終了 · %s", "zh": "对局结束 · %s"},
	"table.turn_phase_fmt": {"en": "Turn %d · %s · Active: %s", "ja": "ターン %d · %s · 行動中: %s", "zh": "第 %d 回合 · %s · 行动席位: %s"},
	"table.log_token_refreshed": {"en": "Session token refreshed", "ja": "セッショントークンを更新しました", "zh": "会话令牌已刷新"},
	"table.log_socket_connected": {"en": "Socket connected", "ja": "WebSocket 接続完了", "zh": "WebSocket 已连接"},
	"table.log_socket_reconnecting": {"en": "Socket disconnected — reconnecting...", "ja": "WebSocket 切断 — 再接続中…", "zh": "WebSocket 已断开 — 正在重连…"},
	"table.log_socket_disconnected": {"en": "Socket disconnected", "ja": "WebSocket 切断", "zh": "WebSocket 已断开"},
	"table.log_ws_error": {"en": "[WS Error] %d: %s", "ja": "[WS エラー] %d: %s", "zh": "[WS 错误] %d: %s"},
	"table.log_replay_saved": {"en": "Replay saved: %s", "ja": "リプレイ保存: %s", "zh": "已保存回放: %s"},
	"table.banner_replay_saved": {"en": "MATCH FINISHED — REPLAY SAVED", "ja": "対戦終了 — リプレイを保存しました", "zh": "对局结束 — 已保存回放"},
	"table.banner_turn": {"en": "TURN %d", "ja": "ターン %d", "zh": "第 %d 回合"},
	"table.log_rejected": {"en": "[Rejected] %s", "ja": "[拒否] %s", "zh": "[已拒绝] %s"},
	"table.log_accepted": {"en": "Action accepted (rev %d)", "ja": "アクション受理 (rev %d)", "zh": "操作已受理 (rev %d)"},
	"table.log_unknown_receipt": {"en": "[Warning] Unknown receipt result: %s", "ja": "[警告] 不明な応答結果: %s", "zh": "[警告] 未知回执结果: %s"},
	"table.combat_stage": {"en": "⚔ COMBAT [%s]", "ja": "⚔ 戦闘 [%s]", "zh": "⚔ 战斗 [%s]"},
	"table.board_banner": {"en": "TURN %d · %s · %s · %s%s", "ja": "ターン %d · %s · %s · %s%s", "zh": "第 %d 回合 · %s · %s · %s%s"},
	"table.no_base": {"en": "No Base", "ja": "ベースなし", "zh": "无基地"},
	"table.base_label": {"en": "Base", "ja": "ベース", "zh": "基地"},
	"table.base_hp": {"en": "Base %d/%d", "ja": "ベース %d/%d", "zh": "基地 %d/%d"},
	"table.shields_count": {"en": "🛡 Shields: %d", "ja": "🛡 シールド: %d", "zh": "🛡 护盾: %d"},
	"table.eliminated_tag": {"en": "[ELIMINATED]", "ja": "[敗退]", "zh": "[已淘汰]"},
	"table.hand_count": {"en": "🃏 Hand:%d", "ja": "🃏 手札:%d", "zh": "🃏 手牌:%d"},
	"table.deck_count": {"en": "📚 Deck:%d", "ja": "📚 デッキ:%d", "zh": "📚 牌库:%d"},
	"table.trash_count": {"en": "🗑 Trash:%d", "ja": "🗑 トラッシュ:%d", "zh": "🗑 弃牌区:%d"},
	"table.select_target_for": {"en": "Select target for: %s", "ja": "対象を選択: %s", "zh": "选择目标: %s"},
	"table.target_team_named": {"en": "Target %s", "ja": "対象 %s", "zh": "目标 %s"},
	"table.target_seat_named": {"en": "Target P%d", "ja": "対象 P%d", "zh": "目标 P%d"},
	"table.attack_with": {"en": "Attack %s with %s", "ja": "%s で %s を攻撃", "zh": "用 %s 攻击 %s"},
	"prompt.confirm_default": {"en": "Confirm Selection", "ja": "選択を確定", "zh": "确认选择"},
	"prompt.choose_action": {"en": "Choose an action", "ja": "アクションを選択", "zh": "选择操作"},
	"prompt.order_tag": {"en": " [Order #%d]", "ja": " [順 #%d]", "zh": " [顺序 #%d]"},
	"prompt.selected_count": {"en": "Selected %d / %d..%d", "ja": "選択済み %d / %d..%d", "zh": "已选择 %d / %d..%d"},
	"prompt.confirm_skip": {"en": "Confirm (0 — Skip)", "ja": "確定 (0 — スキップ)", "zh": "确认 (0 — 跳过)"},
	"prompt.confirm_count": {"en": "Confirm (%d / %d..%d)", "ja": "確定 (%d / %d..%d)", "zh": "确认 (%d / %d..%d)"},
	"replay.title": {"en": "MATCH REPLAYS", "ja": "対戦リプレイ", "zh": "对局回放"},
	"replay.refresh": {"en": "Refresh Server Replays", "ja": "リプレイ一覧を更新", "zh": "刷新服务器回放"},
	"replay.perspective": {"en": "Perspective", "ja": "視点", "zh": "视角"},
	"replay.step_empty": {"en": "Step 0 / 0", "ja": "ステップ 0 / 0", "zh": "步骤 0 / 0"},
	"replay.select_prompt": {"en": "Select a replay to inspect", "ja": "再生するリプレイを選択", "zh": "选择一场回放以查看"},
	"replay.no_frames": {"en": "No replay frames available", "ja": "利用可能なリプレイフレームがありません", "zh": "没有可用的回放帧"},
	"replay.error_fmt": {"en": "Replay error: %s", "ja": "リプレイエラー: %s", "zh": "回放错误: %s"},
	"replay.err_invalid_list": {"en": "Invalid replay list", "ja": "リプレイ一覧の形式が不正です", "zh": "无效的回放列表"},
	"replay.err_invalid_frames": {"en": "Invalid frames", "ja": "フレームデータが不正です", "zh": "无效的帧数据"},
	"replay.spectator": {"en": "Spectator (Hidden Hands)", "ja": "観戦（手札非公開）", "zh": "观战（隐藏手牌）"},
	"replay.seat_label": {"en": "Seat P%d", "ja": "席 P%d", "zh": "席位 P%d"},
	"replay.list_item": {"en": "%s · %s (%d steps)", "ja": "%s · %s (%d 手)", "zh": "%s · %s (%d 步)"},
	"replay.loading": {"en": "Loading replay frames...", "ja": "リプレイを読み込み中…", "zh": "正在加载回放帧…"},
	"replay.step_loading": {"en": "Step %d / %d (loading %d/%d…)", "ja": "ステップ %d / %d (読込中 %d/%d…)", "zh": "步骤 %d / %d (加载中 %d/%d…)"},
	"replay.step_fmt": {"en": "Step %d / %d", "ja": "ステップ %d / %d", "zh": "步骤 %d / %d"},
	"replay.terminated_reason": {"en": "Match Terminated (%s)", "ja": "対戦強制終了 (%s)", "zh": "对局已终止 (%s)"},
	"replay.terminated": {"en": "Match Terminated", "ja": "対戦強制終了", "zh": "对局已终止"},
	"replay.system_action": {"en": "System -> %s", "ja": "システム -> %s", "zh": "系统 -> %s"},
	"replay.seat_action": {"en": "P%d -> %s", "ja": "P%d -> %s", "zh": "P%d -> %s"},
	"replay.initial_state": {"en": "Initial Match State", "ja": "初期盤面", "zh": "初始对局状态"},
	"cosmetics.save_failed": {"en": "Settings save failed: %s", "ja": "設定の保存に失敗しました: %s", "zh": "保存设置失败: %s"},
	"cosmetics.reloaded_art": {"en": "Cleared texture cache; loading art from: %s", "ja": "画像キャッシュを消去しました。読込先: %s", "zh": "已清除纹理缓存；正从此目录加载卡图: %s"},
	"cosmetics.reduced_motion": {"en": "Reduce Tabletop Motion & Animations", "ja": "テーブル演出・アニメーションを軽減", "zh": "减弱桌面动效与动画"},
	"app.dismiss_error": {"en": "Dismiss error", "ja": "エラーを閉じる", "zh": "关闭错误提示"},
	"table.choose_action": {"en": "Choose action:", "ja": "アクションを選択:", "zh": "选择操作："},
}

func set_locale(locale: String) -> void:
	if LOCALES.has(locale):
		current_locale = locale

func tr_key(key: String) -> String:
	var entry: Variant = UI_STRINGS.get(key)
	if entry is Dictionary:
		return resolve_text(entry)
	return key

func resolve_text(val: Variant) -> String:
	if val == null:
		return ""
	if val is String:
		return val
	if val is Dictionary:
		var d: Dictionary = val
		if current_locale == "ja":
			var ja_s := TcgUtils.as_nonempty_string(d.get("ja"))
			if ja_s != "":
				return ja_s
		if current_locale == "zh":
			var zh_s := TcgUtils.as_nonempty_string(d.get("zh"))
			if zh_s != "":
				return zh_s
		var en_s := TcgUtils.as_nonempty_string(d.get("en"))
		if en_s != "":
			return en_s
		var keys := d.keys()
		keys.sort()
		for k in keys:
			var fallback_s := TcgUtils.as_nonempty_string(d.get(k))
			if fallback_s != "":
				return fallback_s
		return ""
	return TcgUtils.as_string(val)
