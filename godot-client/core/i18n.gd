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
	if val is String:
		return val
	if val is Dictionary:
		var d: Dictionary = val
		if current_locale == "ja" and d.has("ja") and str(d["ja"]) != "":
			return str(d["ja"])
		if current_locale == "zh" and d.has("zh") and str(d["zh"]) != "":
			return str(d["zh"])
		if d.has("en"):
			return str(d["en"])
	return str(val)
