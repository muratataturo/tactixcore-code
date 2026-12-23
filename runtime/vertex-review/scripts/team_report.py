"""Standalone team match reports. Only media and the local 3D viewers need sibling files."""
from __future__ import annotations

import base64
import hashlib
import html
import json
import math
import re
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from review_evidence import CONFIDENCE, SHOT_OUTCOMES, event_title, indexed_annotations, kick_time, number, prepare_review, rows, shot_status
from sn_loading_ux import SN_LOADING_UX_SNIPPET
from team_board import ROLE_PLACES, pattern_diagram, pitch, position_board, role_key

BRAND = (
    '<svg viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="kit" x2="1" y2="1">'
    '<stop stop-color="#0c0608"/><stop offset=".46" stop-color="#300306"/><stop offset=".71" stop-color="#940608"/>'
    '<stop offset="1" stop-color="#200305"/></linearGradient></defs><rect width="32" height="32" rx="7" fill="url(#kit)"/>'
    '<g stroke="#fff" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.45" fill="none">'
    '<path d="M22.4 10.3 16 6.3l-6.4 4v8.5l6.4 5 6.4-5v-5.2L16 17.7l-6.4-4.1m6.4 4.1v6.1M13.8 12l4.3-2.6"/>'
    '<circle cx="22.4" cy="10.3" r="1" fill="white"/></g></svg>'
)

TEMPLATE = Path(__file__).resolve().parents[1] / "templates" / "team_report.html"
PHASES = {"match": "試合中", "shootout": "PK戦", "non_play": "プレー外", "unclear": "判定保留"}
ROLES = {"ゴールキーパー": "gk", "左サイドバック": "lsb", "左センターバック": "lcb",
         "右センターバック": "rcb", "右サイドバック": "rsb", "左ボランチ": "ldm", "右ボランチ": "rdm",
         "トップ下": "omf", "左ウイング": "lwg", "右ウイング": "rwg", "センターフォワード": "cf"}


def esc(value: Any) -> str:
    return html.escape(str(value) if value is not None else "", quote=True)


def script_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).replace("<", "\\u003c")


def first_sentence(value: Any) -> str:
    return esc(re.split(r"(?<=[。！？])", str(value or "").strip(), maxsplit=1)[0])


def field(label: str, text: Any) -> str:
    return f'<div class="field"><b>{label}</b><p>{esc(text)}</p></div>' if text else ""


def items(values: list[str]) -> str:
    if isinstance(values, str):
        values = [values]
    return "<ul>" + "".join(f"<li>{esc(line)}</li>" for line in values if line) + "</ul>" if isinstance(values, list) and values else ""


def empty(message: str) -> str:
    return f'<p class="empty">{message}</p>'


def refs_of(row: dict) -> list[str]:
    return row.get("evidence_clip_ids") or row.get("clip_ids") or []


def shot_point(row: dict) -> tuple[float, float, float] | None:
    """Approximation for explicit, attack-normalized pitch positions only."""
    x, y = row.get("shot_x_pct"), row.get("shot_y_pct")
    if row.get("shot_coordinate_frame") != "attacking_right":
        return None
    if not (number(x) and number(y) and 0 <= x <= 100 and 0 <= y <= 100):
        return None
    x, y = x * 1.05, y * 0.68
    d = max(0.5, 105 - x)
    angle = abs(math.degrees(math.atan2(37.66 - y, d) - math.atan2(30.34 - y, d)))
    estimate = 1 / (1 + math.exp(1.35 - 0.055 * angle + 0.11 * math.hypot(d, y - 34)))
    return round(x, 2), round(y, 2), round(max(0.02, min(0.65, estimate)), 2)


def shot_result(shot: dict) -> str:
    if shot["shot_outcome"] == "saved":
        return "相手GKがセーブ" if shot["shot_team"] == "own" else "自チームGKがセーブ"
    return SHOT_OUTCOMES[shot["shot_outcome"]]


def describe_clip(clip: dict, audit: dict, anno: dict) -> dict:
    duration = clip.get("duration_sec")
    clock = audit.get("timestamp_mmss") or clip.get("mmss") or "—"
    event = kick_time(clip, audit)
    if audit.get("play_context") not in ("match", "shootout") or audit.get("polarity") == "unverified":
        anno = {}
    return {
        "id": clip["id"], "ts": clock, "title": event_title(audit), "event": event,
        "eventLabel": "PK戦" if audit.get("play_context") == "shootout" else "シュート",
        "dur": f"{round(duration)}秒" if number(duration) else "",
        "seconds": duration if number(duration) and duration > 0 else None,
        "context": "試合中・再開前" if audit.get("restart_setup_only") else PHASES.get(audit.get("play_context"), "未確認"),
        "observation": audit.get("observation") or "この映像に対応する観察記録がありません。",
        "interpretation": audit.get("interpretation"), "practice": audit.get("practice"),
        "annotation": anno or None,
    }


def growth_sources(role: str, sheets: dict) -> str:
    key = role_key(role, ROLES)
    entry = sheets.get(key) or {}
    cards = ""
    for stage in rows(entry.get("stages")):
        links = ""
        for prop, label in (("yt", "映像検索"), ("web", "記事検索")):
            url = stage.get(prop)
            if isinstance(url, str) and url.startswith("https://") and urlsplit(url).hostname in ("www.youtube.com", "www.google.com"):
                links += f'<a href="{esc(url)}" target="_blank" rel="noopener noreferrer">{label} ↗</a> '
        cards += (f'<section><h4>{esc(stage.get("player"))}　{esc(stage.get("club"))}</h4>'
                  f'<p>{esc(stage.get("reason"))}</p>{items(stage.get("watch") or [])}'
                  f'{field("試す練習", stage.get("drill"))}{links}</section>')
    return f'<details><summary>{esc(entry.get("theme") or "参考選手")}</summary>{cards}</details>' if cards else ""


def sheet_text(value: Any) -> str:
    """Keep both the setup and the suggested response when they fit on a card."""
    text = str(value or "").strip()
    return esc(text) if len(text) <= 118 else first_sentence(text)


def space_labels(annotation: dict):
    for n, shape in enumerate((s for s in annotation["shapes"] if s["type"] == "space"), 1):
        color = str(shape.get("color") or "")
        if not re.fullmatch(r"#[a-fA-F0-9]{6}", color):
            color = "#38bdf8"
        yield n, (f'<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="9" fill="{color}"/>'
                  f'<text x="10" y="14">{n}</text></svg>{esc(shape.get("label") or f"スペース {n}")}')


class TeamReport:
    def __init__(self, data, clips, mode, scenes, annotations):
        self.data, self.quality = prepare_review(data, clips, mode)
        self.own = mode == "own"
        self.has_viewer = False
        self.has_meeting_sheet = False
        self.has_print = False
        self.source = {c["id"]: c for c in clips}
        self.audit = {row["clip_id"]: row for row in self.data["clip_audits"]}
        annos = indexed_annotations(clips, annotations)
        ordered = sorted(clips, key=lambda c: (c.get("video_index") or 1, c["start_sec"] if number(c.get("start_sec")) else math.inf))
        self.clips = {c["id"]: describe_clip(c, self.audit.get(c["id"], {}), annos.get(c["id"], {})) for c in ordered}
        self.scenes = [s for s in scenes if s["clipId"] in self.audit and
                       self.audit[s["clipId"]]["play_context"] in ("match", "shootout") and
                       self.audit[s["clipId"]].get("polarity") != "unverified"]
        self.stills = {
            s["clipId"]: f'blender_3d/reconstruction/{s["clipId"]}/comparison.jpg'
            for s in self.scenes if s.get("waitForScene") and number(s.get("stillTime"))
            and self.clips[s["clipId"]]["annotation"]
            and self.clips[s["clipId"]]["annotation"]["timeSec"] == s["stillTime"]
        }
        self.kicks = {
            s["clipId"]: f'blender_3d/reconstruction/{s["clipId"]}/kick.jpg'
            for s in self.scenes if s.get("waitForScene") and number(s.get("kickTime"))
            and self.clips[s["clipId"]]["event"] == s["kickTime"]
        }
        self.findings = (self.data["tactical_findings"] if self.own else
                         [{**r, "category": "weapon"} for r in self.data["neutralize_weapons"]] +
                         [{**r, "category": "weakness"} for r in self.data["exploit_weaknesses"]])
        self.actions = self.data["next_match_actions" if self.own else "training_menus"]
        self.focus = next((row for row in self.actions + self.findings if refs_of(row) and row.get("title")), None)
        self.regular = [self.audit[cid] for cid in self.clips if cid in self.audit
                        and self.audit[cid]["play_context"] == "match" and shot_status(self.audit[cid]) == "counted"]
        # Let the coach go from a moment to its suggested practice without
        # implying links by keyword proximity or by the ordering of the model text.
        for i, action in enumerate(self.actions):
            for cid in refs_of(action):
                self.clips[cid].setdefault("actions", []).append({"id": i, "title": action.get("title")})
        # One stop per supported training plan, in report order. A clip can
        # support multiple plans, each with a different cue and success test.
        self.meeting = []
        for i, action in enumerate(self.actions):
            refs = refs_of(action)
            if refs and action.get("title"):
                self.meeting.append({
                    "action": i, "refs": refs, "title": action["title"], "cue": action.get("coaching_cue"),
                    "drill": action.get("drill_name") or action.get("focus"), "goal": action.get("success_criteria"),
                    "label": f'優先度 {action.get("priority") or i+1}' if self.own else action.get("day") or f"練習 {i+1}",
                })
        self.labels = ({"strength": "強み", "issue": "課題"} if self.own else {"weapon": "抑える武器", "weakness": "狙いどころ"})

    def meeting_button(self) -> str:
        if not self.meeting or not self.has_viewer:
            return ""
        return (f'<button class="ms-jump meeting-start" type="button" data-meeting="0">'
                f'<span aria-hidden="true">▶</span> {len(self.meeting)}テーマ<span class="meeting-suffix">を映像で振り返る</span></button>')

    def buttons(self, row: dict, limit: int | None = None) -> str:
        buttons = ""
        for cid in refs_of(row)[:limit]:
            clip = self.clips[cid]
            buttons += (f'<button type="button" class="clip-chip" data-clip-id="{cid}">'
                        f'<span>▶ {esc(clip["ts"])}</span> {esc(clip["title"])}</button>')
        if not buttons:
            buttons = '<span class="held">根拠映像の対応を要確認</span>'
        extra = ""
        if not limit:
            for cid in row.get("context_clip_ids", []):
                clip = self.clips[cid]
                extra += (f'<button class="clip-chip context" data-clip-id="{cid}">'
                          f'参考映像　{esc(clip["ts"])}・{esc(clip["title"])}（{clip["context"]}）</button>')
        return f'<div class="chips">{buttons}{extra}</div>'

    def media(self, cid: str, show_note: bool = False, *, shot: bool = False, eager: bool = False) -> str:
        clip = self.clips[cid]
        marked = self.has_viewer and show_note and cid in self.stills
        path = self.stills[cid] if marked else f"thumbs/{cid}.jpg"
        kind = "media marked" if marked else "media"
        loading = "eager" if eager else "lazy"
        badge = clip["dur"]
        if self.has_viewer and shot and cid in self.kicks:
            kind, path = "media kick", self.kicks[cid]
            badge = f'キック +{clip["event"]:g}秒'
        return (f'<button type="button" class="{kind}" data-clip-id="{cid}" aria-label="{esc(clip["ts"])} {esc(clip["title"])}を再生">'
                f'<img loading="{loading}" src="{path}" alt=""><span class="play" aria-hidden="true">▶</span>'
                f'<span class="clock">{esc(clip["ts"])}</span><span class="duration">{badge}</span></button>')

    def hero(self) -> str:
        focus = self.focus
        if not focus:
            return empty("根拠映像と結び付いた優先課題はありません。映像一覧と分析の範囲を確認してください。")
        cid = refs_of(focus)[0]
        clip = self.clips[cid]
        goal = focus.get("success_criteria") or focus.get("coaching_rule") or focus.get("counter_rule") or focus.get("attack_rule")
        label = "練習の成功条件" if focus.get("success_criteria") else "プレーの合図"
        name = "次戦への最優先課題" if self.own else "対策練習のポイント"
        if focus in self.actions:
            jump = f'<button class="ghost" data-action="{self.actions.index(focus)}">練習プランへ →</button>'
        else:
            name = "最初に確認する場面"
            jump = '<button class="ghost" data-jump-tab="insights">戦術の詳細へ →</button>'
        return (
            f'<section class="hero"><div><div class="eyebrow">{name}</div><h2>{esc(focus.get("title"))}</h2>'
            f'{field("練習メニュー", focus.get("drill_name") or focus.get("focus"))}{field(label, goal)}'
            f'<div class="chips"><button class="primary" data-clip-id="{cid}">▶ {esc(clip["ts"])} の映像を見る</button>'
            f'{jump}</div></div>'
            f'<div class="lead-media">{self.media(cid, eager=True)}<p>{esc(clip["title"])}　·　{esc(clip["context"])}</p></div></section>'
        )

    def scope(self, meta: dict, cost: dict) -> str:
        q = self.quality
        seconds = q["reviewed_seconds"]
        time = f'　{int(round(seconds))//60}分{int(round(seconds))%60:02d}秒（重複除外）' if seconds is not None else ""
        clips = f'{q["reviewed_count"]} / {q["clip_count"]}本'
        flags = []
        for key, label in (("missing_audits", "観察記録を照合できない映像"), ("duplicate_audits", "重複した観察記録"),
                           ("unknown_audits", "映像がない観察記録"), ("invalid_references", "除外した参照"),
                           ("repeated_references", "重複した参照"), ("unlinked_items", "根拠未照合の項目"),
                           ("held_candidates", "集計を保留した候補")):
            if q[key]:
                flags.append(f"{label} {q[key]}件")
        if meta.get("annotation_failures"):
            flags.append(f"注釈を生成できなかった映像 {meta['annotation_failures']}本")
        limits = list(self.data.get("limitations") or [])
        kits = [f"{label}　{esc(meta[k])}" for k, label in (("own_kit", "自チーム"), ("opponent_kit", "相手"))
                if (meta.get(k) or "").strip() and "指定なし" not in meta[k]]
        team_note = "" if kits else '<p class="notice">ユニフォームの指定がありません。どちらのチームのプレーか、映像で確認してください。</p>'
        note = " / ".join(f"{label} {q['contexts'][k]}本" for k, label in PHASES.items())
        if q["restart_setups"]:
            note += f'。試合中のうち{q["restart_setups"]}本は再開前の配置や声かけを示す参考映像です。再開後のプレーの評価には使いません。'
        fee = f'　映像分析・文章生成の概算（注釈を除く） ¥{esc(cost.get("total_jpy"))}' if cost.get("estimated") and cost.get("total_jpy") is not None else ""
        if meta.get("rerender"):
            fee += "　保存データから再生成（追加の推論なし）"
        print_button = '<button class="home-btn-sub screen-only" id="print-report" hidden>レポートを印刷</button>' if self.has_print else ""
        totals = f'試合中のシュート {q["match_shots"]}本　／　PK戦 {q["shootout_kicks"]}本'
        return (
            f'<div class="scope"><div class="scope-head"><b>観察した映像　{clips}{time}</b>'
            f'<button class="link" data-jump-tab="analytics">{totals} →</button>{print_button}</div>'
            f'{self.timeline()}<details><summary>分析の範囲と限界　<span>抽出した映像のみを集計</span></summary>'
            f'<p>{note}</p><p>{"　／　".join(kits)}</p>{items(limits)}'
            f'<p class="meta">Vertex AI · {esc(meta.get("model_version") or meta.get("model"))}{fee}</p></details>'
            f'{team_note}' + (f'<p class="notice">{"　／　".join(flags)}</p>' if flags else "") + '</div>'
        )

    def timeline(self) -> str:
        marks = []
        for cid, clip in self.clips.items():
            audit = self.audit.get(cid, {})
            phase = audit.get("play_context", "unclear")
            if phase == "match" and shot_status(audit) == "counted":
                phase = "shot"
            label = esc(f'{clip["ts"]}　{clip["context"]}　{clip["title"]}')
            marks.append(f'<button class="mark {phase}" data-clip-id="{cid}" title="{label}" aria-label="{label}">'
                         f'<span>{esc(clip["ts"])}</span></button>')
        if not marks:
            return ""
        legend = "".join(f'<span class="{key}">{label}</span>' for key, label in
                         (("match", "試合中"), ("shot", "シュート"), ("shootout", "PK戦"), ("other", "プレー外・保留")))
        return (f'<div class="timeline" role="group" aria-label="映像を撮影順に再生">{"".join(marks)}</div>'
                f'<div class="legend">{legend}</div>')

    def nav_actions(self, lab_path: str) -> str:
        q = self.quality
        links = f'<span class="nav-score-pill">映像 {q["reviewed_count"]} / {q["clip_count"]}本</span>'
        if self.scenes:
            links += '<button class="nav-ghost-btn" data-expand="3d">3D 全画面 ↗</button>'
            if lab_path:
                links += '<button class="nav-3d-cta" data-expand="lab">Tactical Lab ↗</button>'
        return f'<div class="nav-actions">{links}</div>'

    def lead(self, names: str, meta: dict) -> str:
        q = self.quality
        kind = "自チーム分析" if self.own else "対戦相手分析"
        cue = f'最優先　{esc(self.focus["title"])}' if self.focus else "各映像の観察記録と集計範囲を確認してください。"

        def team(label, key):
            kit = str(meta.get(key) or "").strip()
            return f'<span class="ms-team">{label}' + (f' · {esc(kit)}' if kit and "指定なし" not in kit else "") + '</span>'

        # The kit strip identifies the sides. A clip sample cannot establish the final score.
        long_title = ' data-long-name' if len(names) > 50 else ''
        sides = team("自チーム", "own_kit") + '<span class="ms-num">vs</span>' + team("相手", "opponent_kit")
        jumps = ""
        for shot in sorted(self.regular, key=lambda s: s["shot_outcome"] != "goal")[:4]:
            who = "自チーム" if shot["shot_team"] == "own" else "相手"
            what = "得点" if shot["shot_outcome"] == "goal" else "シュート"
            jumps += (f'<button class="ms-jump" data-clip-id="{shot["clip_id"]}">'
                      f'▶ {esc(shot["timestamp_mmss"])}　{who}{what}</button>')
        seconds = q["reviewed_seconds"]
        duration = f'{round(seconds)//60}分{round(seconds)%60:02d}秒' if seconds is not None else "未確認"
        ctx = q["contexts"]
        breakdown = " · ".join(f'{PHASES[k]} {ctx[k]}本' for k in ("match", "non_play", "shootout", "unclear") if ctx[k])
        own = sum(s["shot_team"] == "own" for s in self.regular)
        stats = [
            ("clips", "確認した映像", f'{q["reviewed_count"]}本', breakdown or "観察記録なし"),
            ("analytics", "試合中のシュート", f'{len(self.regular)}本', f'自チーム {own}本 · 相手 {len(self.regular)-own}本'),
            ("3d" if self.scenes else "", "3D空間ビュー", f'{len(self.scenes)}場面',
             "原映像と推定配置を比較" if self.scenes else "3Dデータなし"),
            ("", "観察時間", duration, "重複を除いた映像の合計" if seconds is not None else "記録なし"),
        ]
        tiles = ""
        for key, label, value, detail in stats:
            tag = "button" if key else "div"
            jump = f' data-jump-tab="{key}"' if key else ""
            tint = " v-green" if key == "analytics" else ""
            tiles += (f'<{tag} class="kpi"{jump}><span class="kpi-k">{label}</span>'
                      f'<span class="kpi-v{tint}"><strong>{value}</strong></span><span class="kpi-s">{detail}</span></{tag}>')
        return (
            '<div class="report-lead"><section class="match-strip" aria-label="試合サマリー"><div class="match-strip-left">'
            f'<div class="match-strip-meta">Vertex AI · {kind} · 抽出した映像のみを集計</div>'
            f'<h1 class="match-strip-title"{long_title}>{names}</h1><p class="match-strip-sub">{cue}</p></div>'
            f'<div class="match-strip-right"><div class="ms-score-box">{sides}</div>'
            f'<div class="ms-jumps">{jumps}</div>{self.meeting_button()}</div></section><div class="stats kpi-grid">{tiles}</div></div>'
        )

    def audited_stats(self) -> str:
        """Compare only shots with a known shooting team and outcome. Saves belong to the other side."""
        q = self.quality
        def totals(team):
            outcomes = [s["shot_outcome"] for s in self.regular if s["shot_team"] == team]
            return (len(outcomes), outcomes.count("saved") + outcomes.count("goal"), outcomes.count("off_target"),
                    sum(s["shot_outcome"] == "saved" and s["shot_team"] != team for s in self.regular))
        bars = ""
        for label, a, b in zip(("シュート", "枠内シュート", "枠外シュート", "GKセーブ"), totals("own"), totals("opp")):
            total = max(1, a+b)
            bars += (
                f'<div class="hs-row"><div class="hs-head"><span class="hs-l">{a}</span>'
                f'<span class="hs-m">{label}</span><span class="hs-r">{b}</span></div>'
                f'<div class="hs-bar{"" if a and b else " solo"}" aria-hidden="true"><svg class="hs-bar-own" width="{100*a/total:.4f}%"></svg>'
                f'<svg class="hs-bar-opp" width="{100*b/total:.4f}%"></svg></div></div>'
            )
        extras = [("試合中", q["contexts"]["match"]), ("うち再開前", q["restart_setups"]),
                  ("PK戦 · 別集計", q["shootout_kicks"]), ("集計保留", q["held_candidates"])]
        pills = "".join(f'<span class="home-ext-pill">{key} <strong>{value}本</strong></span>' for key, value in extras)
        return (
            '<div class="home-card"><div class="home-kicker metric-legend">STRICTLY AUDITED METRICS'
            '<span><b>自チーム</b><b>相手</b></span></div>'
            f'<h2 class="home-h2">試合スタッツ比較（{q["reviewed_count"]}本を確認）</h2>'
            '<div class="home-stat-rows" role="group" aria-label="左が自チーム、右が相手">'
            f'{bars}</div><div class="home-ext-pills">{pills}</div></div>'
        )

    def briefing(self, lab_path: str) -> str:
        """Only cited findings and practice plans can lead the page."""
        verdicts = columns = ""
        for cat, label in self.labels.items():
            tone = "is-issue" if cat in ("issue", "weapon") else ""
            picks = [f for f in self.findings if f.get("category") == cat and refs_of(f) and f.get("title")]
            if not picks:
                continue
            kicker, heading = {
                "strength": ("STRENGTHS · 再現する強み", "試合で発揮した強み"),
                "issue": ("ISSUES · 改善する課題", "次に改善したいこと"),
                "weapon": ("THREATS · 警戒するプレー", "相手の武器を抑える"),
                "weakness": ("OPPORTUNITIES · 狙いどころ", "自チームが狙える場面"),
            }[cat]
            listing = ""
            for i, row in enumerate(picks):
                cid = refs_of(row)[0]
                cue = first_sentence(row.get("coaching_rule") or row.get("counter_rule") or row.get("attack_rule")
                                     or row.get("counter_plan") or row.get("attack_plan"))
                title = esc(row["title"])
                if not i:
                    verdicts += (f'<li><span class="hv-tag {tone}">{label}</span>'
                                 f'<button class="verdict" data-clip-id="{cid}"><mark class="hl-t">{title}</mark>　{cue}</button></li>')
                listing += (f'<div class="home-item"><div><div class="home-item-title">{title}</div>'
                            f'<div class="home-item-sub">{cue}</div></div><button class="home-item-btn {tone}" '
                            f'data-clip-id="{cid}">▶ {esc(self.clips[cid]["ts"])}</button></div>')
            columns += (f'<div class="home-card"><div class="home-kicker">{kicker}</div><h2 class="home-h2">'
                        f'<button data-finding-filter="{cat}" title="所見の詳細">{heading}（{len(picks)}件）</button></h2>'
                        f'<div class="home-list">{listing}</div></div>')
        if self.focus and self.focus in self.actions:
            cue = first_sentence(self.focus.get("success_criteria") or self.focus.get("drill_name") or self.focus.get("focus"))
            verdicts += ('<li><span class="hv-tag is-next">次戦へ</span>'
                         f'<button class="verdict" data-action="{self.actions.index(self.focus)}">'
                         f'<mark class="hl-t">{esc(self.focus["title"])}</mark>　{cue}</button></li>')
        summary = (f'<ul class="home-verdict-list">{verdicts}</ul>' if verdicts else
                   empty("映像に結び付く所見がありません。分析の範囲と個別の観察記録を確認してください。"))
        links = ""
        if self.scenes:
            links += f'<button class="home-btn-primary" data-jump-tab="3d" data-view="3d">3D空間で{len(self.scenes)}シーンを見る</button>'
            if lab_path:
                links += '<button class="home-btn-sub" data-jump-tab="3d" data-view="lab">Tactical Lab</button>'
        if self.own and self.data["position_evaluations"]:
            links += (f'<button class="home-btn-sub" data-jump-tab="growth">'
                      f'{len(self.data["position_evaluations"])}ポジション成長階段</button>')
        else:
            links += '<button class="home-btn-sub" data-jump-tab="insights">戦術の詳細を見る</button>'
        split = f'<div class="home-split briefing">{columns}</div>' if columns else ""
        heading = "30秒で把握する試合の全体像" if self.own else "30秒で把握する相手の特徴"
        return (
            '<div class="home-bento"><div class="home-card"><div class="home-kicker">EXECUTIVE SUMMARY</div>'
            f'<h2 class="home-h2">{heading}</h2>{summary}<div class="home-cta-bar">{links}</div></div>'
            f'{self.audited_stats()}</div>{split}'
        )

    def featured(self) -> str:
        # Rank actual cited plays first. Keep restarts available in the viewer as context only.
        candidates = [refs_of(r)[0] for r in self.actions + self.findings if refs_of(r)]
        candidates.extend(s["clip_id"] for s in self.regular)
        candidates.extend(cid for r in self.findings for cid in refs_of(r))
        scene_ids = {s["clipId"]: s["id"] for s in self.scenes}
        featured = ""
        picks = [cid for cid in dict.fromkeys(candidates) if not self.scenes or cid in scene_ids][:4]
        if not picks:
            return ""
        for cid in picks:
            clip = self.clips[cid]
            attr = f'data-feature="{esc(scene_ids[cid])}"' if self.scenes else f'data-clip-id="{cid}"'
            badge = "3D" if self.scenes else "▶"
            featured += (
                f'<button class="hf-card" {attr}><span class="hf-thumb"><img loading="eager" src="{self.stills.get(cid, f"thumbs/{cid}.jpg")}" alt="">'
                f'<span class="hf-badge">{esc(clip["ts"])}</span><span class="hf-3d-chip">{badge}</span></span>'
                f'<span class="hf-body"><b class="hf-title">{esc(clip["title"])}</b>'
                f'<span class="hf-sub">{first_sentence(clip["observation"])}</span></span></button>'
            )
        target, title, count = ("3d", "FEATURED 3D SCENES", len(self.scenes)) if self.scenes else ("clips", "FEATURED CLIPS", len(self.clips))
        hint = "3D空間を起動" if self.scenes else "映像を再生"
        return (f'<section class="home-card"><div class="feature-heading"><div><div class="home-kicker">{title}</div>'
                f'<h2 class="home-h2">まず見るべき注目{len(picks)}シーン<span class="screen-only">（クリックで{hint}）</span></h2></div>'
                f'<button class="home-btn-sub" data-jump-tab="{target}" data-view="3d">全{count}シーンを見る →</button></div>'
                f'<div class="home-feat-grid">{featured}</div></section>')


    def shortcuts(self) -> str:
        links = [
            ("3d", "SPATIAL VIEW", "3D空間・Tactical Lab", f"{len(self.scenes)}場面の配置を確認"),
            ("clips", "VIDEO REVIEW", "映像一覧・比較", "2場面を並べて再生" if len(self.clips) > 1 else "抽出した映像を見る"),
            ("analytics", "SHOT ANALYSIS", "シュート・PK戦", "試合中とPK戦を別々に集計"),
            ("actions", "PRACTICE PLAN", "次戦の練習", "練習メニューと成功条件"),
        ]
        buttons = "".join(
            f'<button data-jump-tab="{key}"><span><small>{sub}</small><b>{title}</b><span>{subtitle}</span></span>'
            f'<i aria-hidden="true">→</i></button>'
            for key, sub, title, subtitle in links if not (key == "3d" and not self.scenes)
        )
        return f'<div class="shortcuts">{buttons}</div>'

    def overview(self) -> str:
        key = "home_summary_3pillars" if self.own else "blueprint_3pillars"
        summary = ""
        for i, p in enumerate(self.data[key], 1):
            links = self.buttons(p) if "clip_ids" in p else '<p class="meta">旧版の要約・個別の映像指定なし</p>'
            summary += (f'<article><div class="kicker">{i:02d}　{esc(p.get("tag"))}</div>'
                        f'<h3>{esc(p.get("headline"))}</h3><p>{esc(p.get("body"))}</p>{links}</article>')
        return ('<details class="scope"><summary>分析のまとめ</summary>'
                f'<div class="grid summary">{summary}</div></details>') if summary else ""

    def findings_html(self) -> str:
        cards = ""
        counts = {key: 0 for key in self.labels}
        for row in self.findings:
            cat = str(row.get("category"))
            if cat not in counts:
                continue
            counts[cat] += 1
            refs = refs_of(row)
            badge = f"根拠 {len(refs)}本" if len(refs) > 1 else "単一場面" if refs else "要確認"
            rule = row.get("coaching_rule") or row.get("counter_rule") or row.get("attack_rule") or row.get("counter_plan") or row.get("attack_plan")
            media = self.media(refs[0]) if refs else ""
            related = "".join(
                f'<button class="link" data-action="{i}">同じ映像の練習案　{esc(action.get("title"))} →</button>'
                for i, action in enumerate(self.actions) if set(refs).intersection(refs_of(action))
            )
            cards += (f'<article class="finding" data-category="{cat}"><div>'
                      f'<div class="badge">{self.labels[cat]}　·　{badge}</div><h3>{esc(row.get("title"))}</h3>'
                      f'{items(row.get("bullets") or [])}{field("コーチングのポイント", rule)}{self.buttons(row)}{related}</div>{media}</article>')
        if not cards:
            return empty("この映像から戦術所見は得られませんでした。")
        filters = f'<button data-filter="all" aria-pressed="true">すべて {sum(counts.values())}</button>' + "".join(
            f'<button data-filter="{cat}" aria-pressed="false">{label} {counts[cat]}</button>' for cat, label in self.labels.items())
        return f'<div class="chips filters">{filters}</div>{cards}'

    def meeting_sheet(self, root: Path, names: str) -> str:
        """A separate, script-free printout. Never put photo bytes in the main HTML."""
        template = TEMPLATE.with_name("meeting_sheet.html").read_text(encoding="utf-8")
        cards = []
        base = root.resolve()
        for plan in self.meeting:
            cid = plan["refs"][0]
            if cid not in self.stills or not plan["drill"] or not plan["goal"]:
                continue
            path = base / self.stills[cid]
            if path.resolve() != path or not path.is_file() or path.stat().st_size > 2 * 1024 * 1024:
                continue
            raw = path.read_bytes()
            if not raw.startswith(b"\xff\xd8\xff") or not raw.endswith(b"\xff\xd9"):
                continue
            photo = base64.b64encode(raw).decode("ascii")
            clip = self.clips[cid]
            anno = clip["annotation"]
            diagram = pattern_diagram(self.source[cid], self.audit[cid], anno)
            tags = "".join(f'<span>{pin}</span>' for _, pin in space_labels(anno))
            moments = [(anno["timeSec"], "注釈")]
            if clip["event"] is not None:
                moments.append((clip["event"], clip["eventLabel"]))
            timing = "　".join(f'{name} +{t:g}秒' for t, name in sorted(moments))
            observation = anno.get("note") or clip["observation"]
            comment = '<h2>映像で確認すること</h2><p>' + sheet_text(observation) + '</p>'
            if clip["interpretation"]:
                comment += '<h2>判断のポイント</h2><p>' + sheet_text(clip["interpretation"]) + '</p>'
            cue = f'<p><b>声かけ</b><span>{esc(plan["cue"])}</span></p>' if plan["cue"] else ""
            times = " ／ ".join(esc(self.clips[c]["ts"]) for c in plan["refs"])
            mark = BRAND.replace("kit", "kit" + str(len(cards)+1))
            cards.append((
                f'<article><header><div class="brand">{mark}Strategy Navigator</div><div class="team">{names}</div></header>'
                f'<div><div class="phase"><b>{esc(plan["label"])}</b>チームミーティング</div>'
                f'<h1>{esc(plan["title"])}</h1></div>'
                f'<figure><div class="screen"><div><time>{esc(clip["ts"])}</time>{esc(clip["title"])}</div>'
                f'<small>クリップ開始から　{timing}</small></div>'
                f'<img src="data:image/jpeg;base64,{photo}" alt="{esc(clip["ts"])}の注釈フレーム">'
                f'<div class="tags">{tags}</div></figure>'
                f'<div class="review"><div>{diagram}<div class="caption">注釈を基にした練習用の仮配置です。青は自チーム、赤は相手です。</div></div>'
                f'<div>{comment}</div></div>'
                f'<div class="drill"><h2>次の練習<strong>{esc(plan["drill"])}</strong></h2>{cue}'
                f'<p><b>成功条件</b><span>{esc(plan["goal"])}</span></p></div>',
                f'<footer><span>根拠映像　{times}</span>'
            ))
        if not cards:
            return ""
        content = "".join(body + foot + f'<strong>{n:02d} / {len(cards):02d}</strong></footer></article>'
                          for n, (body, foot) in enumerate(cards, 1))
        return re.sub(r"@@(TEAMS|CARDS)@@", lambda m: names if m[1] == "TEAMS" else content, template)


    def practice_sheet(self, meta: dict) -> str:
        # A local, script-free handout without clips, technical IDs or private audit metadata.
        plans = []
        for i, row in enumerate(self.actions, 1):
            menu = row.get("drill_name") or row.get("focus")
            if not (refs_of(row) and row.get("title") and menu and row.get("success_criteria")):
                continue
            label = f'優先度 {esc(row.get("priority") or i)}' if self.own else esc(row.get("day"))
            times = " ／ ".join(esc(self.clips[cid]["ts"]) for cid in refs_of(row))
            cue = f'<dt>声かけ</dt><dd>{esc(row["coaching_cue"])}</dd>' if row.get("coaching_cue") else ""
            plans.append(
                f'<article><div class="line"><b>{label}</b><small>映像　{times}</small></div>'
                f'<h2>{esc(row["title"])}</h2><dl><dt>メニュー</dt><dd>{esc(menu)}</dd>'
                f'{cue}<dt>成功条件</dt><dd>{esc(row["success_criteria"])}</dd></dl>'
                '<div class="record">成功 <i></i> 回 ／ 実施 <i></i> 回　　 メモ <i class="notes"></i></div></article>'
            )
        if not plans:
            return ""
        values = {
            "TEAMS": esc(meta.get("team_name") or "自チーム") + "　vs　" + esc(meta.get("opponent_name") or "対戦相手"),
            "PLANS": "".join(plans),
        }
        template = TEMPLATE.with_name("practice_sheet.html").read_text(encoding="utf-8")
        content = re.sub(r"@@(TEAMS|PLANS)@@", lambda m: values[m[1]], template)
        url = "data:text/html;charset=utf-8;base64," + base64.b64encode(content.encode()).decode("ascii")
        return (f'<div class="sheet"><a href="{url}" download="practice-sheet.html">練習シートを保存 ↓</a>'
                f'<span>記録用 · 練習{len(plans)}件 · A4</span></div>')

    def actions_html(self, meta: dict) -> str:
        out = self.practice_sheet(meta)
        if self.has_meeting_sheet:
            out += ('<div class="meeting-save"><a href="meeting-sheet.html" download="meeting-sheet.html">'
                    '図解シートを保存 ↓</a><span>注釈付き写真・戦術図 · A4</span></div>')
        if out:
            out = f'<div class="plan-bar">{self.meeting_button()}{out}</div>'
        if self.actions:
            out += '<div class="actions-grid">'
        for i, row in enumerate(self.actions, 1):
            label = f'優先度 {esc(row.get("priority") or i)}' if self.own else esc(row.get("day") or f"練習 {i}")
            refs = refs_of(row)
            media = self.media(refs[0], show_note=True) if refs else ""
            fields = (field("練習メニュー", row.get("drill_name") or row.get("focus"))
                      + field("選手への声かけ", row.get("coaching_cue")))
            if row.get("success_criteria"):
                fields += f'<div class="criterion">{field("成功条件", row["success_criteria"])}</div>'
            linked = self.buttons(row) if "clip_ids" in row or "evidence_clip_ids" in row else ""
            compare = ""
            if self.has_viewer and len(refs) > 1:
                compare = (f'<button class="plan-compare" data-compare-clips="{refs[0]} {refs[1]}">'
                           f'{esc(self.clips[refs[0]]["ts"])} と {esc(self.clips[refs[1]]["ts"])} を並べて比較 →</button>')
            out += (f'<article class="action" id="action-{i-1}" tabindex="-1"><div class="plan-title">'
                    f'<span class="badge plan">{label}</span><h3>{esc(row.get("title"))}</h3></div>'
                    f'<div class="practice">{media}<div>{fields}{linked}</div></div>{compare}</article>')
        if self.actions:
            out += "</div>"
        keywords = items(self.data.get("coaching_keywords") or [])
        if keywords:
            out += f'<article><h3>ベンチからの声かけ</h3>{keywords}</article>'
        if out:
            return (out + '<div class="home-card"><div class="home-kicker">MATCH PROGRESSION</div>'
                    f'<h2 class="home-h2">練習の根拠を試合の流れから確認</h2>{self.timeline()}</div>')
        return empty("練習プランを作るための記録が不足しています。")

    @staticmethod
    def rating(label: str, value: Any, row: dict) -> str:
        if number(value) and 1 <= value <= 5 and refs_of(row):
            return (f'<div class="rating"><span>{label}　{value} / 5</span>'
                    f'<meter aria-label="{label}" min="0" max="5" value="{value}"></meter></div>')
        return ""

    def positions(self, growth: bool, sheets: dict) -> str:
        roles = self.data["position_evaluations"]
        if not roles:
            return empty("評価できる役割の記録がありません。")
        switcher = cards = matrix = ""
        board = position_board(roles, ROLES) if not growth else ""
        for i, row in enumerate(roles):
            role = str(row.get("position") or "役割不明")
            rating = self.rating("映像内の参考評価", row.get("rating_1to5"), row)
            refs = refs_of(row)
            code = role_key(role, ROLES)
            name = code.upper() if code in ROLE_PLACES else role
            switcher += (f'<button data-role-index="{i}" aria-pressed="{str(i == 0).lower()}" '
                         f'title="{esc(role)}" aria-label="{esc(role)}">{esc(name)}</button>')
            if growth:
                clip_button = (f'<button class="clip-chip" data-clip-id="{refs[0]}">▶ {esc(self.clips[refs[0]]["ts"])}</button>'
                               if refs else "要確認")
                matrix += (f'<tr><th scope="row"><button class="link" data-open-growth="{i}">{esc(name)}</button></th>'
                           f'<td>{first_sentence(row.get("strength"))}</td><td>{first_sentence(row.get("issue"))}</td>'
                           f'<td>{clip_button}</td></tr>')
                steps = ""
                for n, cid in enumerate(refs, 1):
                    clip = self.clips[cid]
                    if not clip.get("practice"):
                        continue
                    steps += (f'<article class="growth-step"><div class="home-kicker">PRACTICE · {n:02}</div>'
                              f'{self.media(cid)}{field("試す練習", clip["practice"])}</article>')
                steps = f'<div class="grid growth-steps">{steps}</div>' if steps else ""
                detail = (f'<div class="grid split role-focus">{field("生かす強み", row.get("strength"))}'
                          f'{field("次に伸ばす点", row.get("issue"))}</div>{self.buttons(row)}'
                          f'{steps}{growth_sources(role, sheets)}')
            else:
                media = self.media(refs[0]) if refs else ""
                detail = (f'{rating}{field("続けること", row.get("strength"))}{field("改善すること", row.get("issue"))}'
                          f'{self.buttons(row)}<button class="link" data-open-growth="{i}">成長シートを開く →</button>{media}')
            cards += (f'<div class="role-card home-card" data-role-card="{i}" {"" if not i else "hidden"}>'
                      f'<h3>{esc(role)}</h3>{detail}</div>')
        chooser = f'<div class="role-picks" role="group" aria-label="ポジションを選択">{switcher}</div>'
        if growth:
            return ('<div class="growth-head home-card"><div><div class="home-kicker">FUTURE GROWTH ROADMAP</div>'
                    f'<h2 class="home-h2">{len(roles)}ポジション別 成長階段（現在の強みと次の練習）</h2></div>'
                    f'{chooser}</div><div class="growth-list">{cards}</div>'
                    f'<details class="scope growth-matrix"><summary>全{len(roles)}ポジションの早見表を開く（コーチ用）</summary>'
                    '<div tabindex="0" role="region" aria-label="各ポジションの強みと課題"><table><thead><tr>'
                    '<th scope="col">役割</th><th scope="col">生かす強み</th><th scope="col">次に伸ばす点</th>'
                    f'<th scope="col">代表映像</th></tr></thead><tbody>{matrix}</tbody></table></div></details>')
        layout = "field-grid" if board else "grid"
        return (f'<div class="{layout}"><div class="home-card role-map">{board}{chooser}</div>'
                f'<div class="role-list">{cards}</div></div>')

    def patterns(self) -> str:
        if not self.own:
            content = "".join(
                f'<article><h3>{esc(row.get("type"))}</h3>{field("観察", row.get("observation"))}'
                f'{field("対応", row.get("counter_plan"))}{self.buttons(row)}</article>' for row in self.data["set_pieces"])
            return f'<div class="grid split patterns">{content}</div>' if content else empty("該当する場面の記録がありません。")

        phases = {"attack": "攻撃", "defense": "守備", "transition": "攻守の切り替え"}
        plays = [r for r in self.data["attack_defense_linkages"] if r.get("phase") in phases]
        if not plays:
            return empty("該当する場面の記録がありません。")
        tabs = f'<button data-pattern-filter="all" aria-pressed="true">すべて　{len(plays)}</button>'
        for k, label in phases.items():
            count = sum(p["phase"] == k for p in plays)
            if count:
                tabs += f'<button data-pattern-filter="{k}" aria-pressed="false">{label}　{count}</button>'
        details = options = ""
        for i, row in enumerate(plays):
            phase = row["phase"]
            refs = refs_of(row)
            title = esc(row.get("title"))
            stamp = diagram = evidence = figure = note = launch = ""
            if refs:
                cid = next((cid for cid in refs if self.clips[cid]["annotation"]), refs[0])
                clip = self.clips[cid]
                stamp = esc(clip["ts"])
                diagram = pattern_diagram(self.source[cid], self.audit[cid], clip["annotation"])
                if diagram:
                    note = '<p class="meta">注釈から推定したスペースと動き方の案です。選手は練習用の仮配置です。</p>'
                    evidence = self.media(cid, show_note=True)
                    if self.has_viewer:
                        keys = "".join(f'<button data-zone="{n}" data-clip-id="{cid}">{pin}</button>'
                                       for n, pin in space_labels(clip["annotation"]))
                        if keys:
                            note = f'<div class="pattern-key" role="group" aria-label="原映像で注目箇所を確認">{keys}</div>' + note
                figure = diagram or self.media(cid)
                scene = next((s for s in self.scenes if s["clipId"] == cid), None)
                if scene:
                    launch = f'<button class="home-btn-primary" data-feature="{esc(scene["id"])}">3D空間で見る</button>'
            else:
                figure = empty("確認できる根拠映像がないため、配置図は表示していません。")
            preview = f'<span class="pattern-preview">{diagram}</span>' if diagram else ""
            options += (f'<button class="pattern-option" data-pattern="{i}" data-sequence="{phase}" aria-pressed="{str(i == 0).lower()}">'
                        f'<span class="badge">{phases[phase]}</span><small>{stamp}</small>{preview}<b>{title}</b></button>')
            details += (f'<div class="field-grid home-card pattern-detail" tabindex="-1" data-pattern-card="{i}" {"" if not i else "hidden"}>'
                        f'<div><div class="board-caption"><b>{phases[phase]}　{stamp}</b>{launch}</div>{figure}{note}</div>'
                        f'<div><h3>{title}</h3><p>{esc(row.get("summary"))}</p>{self.buttons(row)}{evidence}</div></div>')
        return (f'<div class="chips filters" role="group" aria-label="攻守を絞り込む">{tabs}</div>'
                f'<div class="pattern-detail-wrap">{details}</div><div class="pattern-options">{options}</div>')


    def opponents(self, players: bool) -> str:
        out = ""
        for row in self.data["key_players" if players else "unit_matchups"]:
            if players:
                title = esc(row.get("label") or row.get("role"))
                threat = row.get("threat_1to5")
                body = (self.rating("映像内の脅威度", threat, row) + field("役割", row.get("role"))
                        + items(row.get("traits") or []) + field("対応", row.get("counter_rule")))
            else:
                title = esc(row.get("zone"))
                risk = {"high_alert": "要警戒", "balanced": "互角", "target_weakness": "狙いどころ"}.get(row.get("risk_level"))
                body = field("見立て", risk) + field("対応", row.get("counter_action"))
            out += f'<article class="role-card"><h3>{title}</h3>{body}{self.buttons(row)}</article>'
        return f'<div class="grid split">{out}</div>' if out else empty("該当する根拠がありません。")

    def analytics(self) -> str:
        regular = self.regular
        shootout = [s for s in self.audit.values() if s["play_context"] == "shootout" and shot_status(s) == "counted"]
        held = [s for s in self.audit.values() if shot_status(s) not in ("none", "counted")]
        dots = ""
        for shot in regular:
            point = shot_point(shot)
            if point:
                x, y, estimate = point
                dots += (f'<circle cx="{x}" cy="{y}" r="1.65" class="{shot["shot_team"]}" role="button" tabindex="0" '
                         f'aria-label="{esc(shot["timestamp_mmss"])} のシュートを見る" data-clip-id="{shot["clip_id"]}">'
                         f'<title>{esc(shot["timestamp_mmss"])}　参考xG {estimate:.2f}</title></circle>')
        if dots:
            visual = pitch(dots, "シュート位置の概略図", True)
            caption = ("緑は自チーム、橙は相手。両チームとも右向きに統一。位置を識別できた場面のみ表示。"
                       "参考xGは距離と角度だけを使った簡易推定で、守備者やGKの位置は考慮しません。")
            heading = "2Dシュートマップ"
        elif regular:
            # Older reviews only have image coordinates. Show the plays instead of inventing locations.
            visual = ""
            for team, label in (("own", "自チーム"), ("opp", "相手")):
                side = [s for s in regular if s["shot_team"] == team]
                if not side:
                    continue
                first = side[0]
                outcome = shot_result(first)
                visual += (f'<div><h4 class="side-{team}">{label}のシュート　·　{outcome}</h4>'
                           f'{self.media(first["clip_id"], shot=True, eager=True)}<p>{first_sentence(first.get("observation"))}</p></div>')
            visual = f'<div class="shot-stills">{visual}</div>'
            caption = "位置または座標の向きが不明のため、マップと参考xGは省略しています。"
            heading = "両チームの最初のシュート" if len({s["shot_team"] for s in regular}) > 1 else "最初のシュート"
        else:
            visual = empty("試合中のシュートとして集計できる映像はありません。")
            caption = "PK戦、判定保留の場面は試合中の集計に含めません。"
            heading = "試合中のシュート"
        out = (f'<div class="home-bento"><div class="home-card"><div class="home-kicker">SHOT ANALYSIS</div>'
               f'<h2 class="home-h2">{heading}</h2>{visual}<p class="shot-caption">{caption}</p></div>'
               f'{self.audited_stats()}</div><div class="scope"><div class="scope-head">'
               '<b>イベント根拠ログ</b><span class="meta">抽出した映像のうち、チームと結果が分かり、'
               '確信度が中以上のシュートを集計しています。1クリップにつき代表の1本が対象です。</span>'
               f'</div>{self.timeline()}</div>')
        for title, group in (("試合中のシュート", regular), ("PK戦のキック（別集計）", shootout), ("判定保留・集計対象外", held)):
            if not group:
                continue
            out += f'<article><h3>{title}　{len(group)}件</h3>'
            for s in group:
                status = shot_status(s)
                text = {"own": "自チーム", "opp": "相手"}.get(str(s.get("shot_team")), "")
                text += "　" + (shot_result(s) if status == "counted" else status)
                point = shot_point(s) if group is regular else None
                if point:
                    text += f"　参考xG {point[2]:.2f}"
                confidence = CONFIDENCE.get(str(s.get("shot_confidence")), "不明")
                out += (f'<section class="shot-row">{self.media(s["clip_id"], shot=True)}<div><h4>{text}　<small>確信度 {confidence}</small></h4>'
                        f'<p>{esc(s.get("observation"))}</p>{self.buttons({"clip_ids": [s["clip_id"]]})}</div></section>')
            out += "</article>"
        return out


    def comparison(self) -> str:
        if len(self.clips) < 2:
            return ""
        return (
            '<details class="compare" id="compare"><summary>2つの場面を比較する'
            '<span>映像ごとに場面を選択し、同時に再生</span></summary>'
            '<div class="compare-layout"><div class="compare-tools">'
            '<button class="primary" id="play-pair">2画面同時再生</button>'
            '<label>速度 <select id="pair-speed"><option value="1">1.0倍</option>'
            '<option value=".75">0.75倍</option><option value=".5">0.5倍</option></select></label>'
            '<button id="pair-mark" hidden>注釈で揃える</button>'
            '<button id="pair-shot" hidden>シュートで揃える</button>'
            '<button id="reset-pair">先頭へ戻す</button>'
            '<span id="pair-status" class="meta" role="status"></span></div>'
            '<div class="pair-grid" id="pair-grid"></div></div></details>'
        )

    def gallery(self, clips: list[dict], studio: bool) -> str:
        cards = ""
        filters = '<button data-phase="all" aria-pressed="true">すべて</button>'
        counts = {key: 0 for key in PHASES}
        for cid, clip in self.clips.items():
            phase = self.audit.get(cid, {}).get("play_context", "unclear")
            counts[phase] += 1
            pair = (f'<button class="link" data-pair="{cid}" aria-label="{esc(clip["ts"])}の映像を比較に追加">比較に追加</button>'
                    if len(self.clips) > 1 else "")
            edit = f'<button class="link" data-edit="{cid}">編集</button>' if studio else ""
            cards += (f'<article class="clip-card" data-context="{phase}">{self.media(cid)}'
                      f'<div class="clip-info"><div class="clip-line"><span class="badge">{clip["context"]}</span>{edit}{pair}</div>'
                      f'<h3>{esc(clip["title"])}</h3><p>{esc(clip["observation"])}</p></div></article>')
        filters += "".join(f'<button data-phase="{k}" aria-pressed="false">{name} {counts[k]}</button>'
                           for k, name in {"match": "試合中", "shootout": "PK戦", "non_play": "プレー外", "unclear": "保留・未確認"}.items() if counts[k])
        if not cards:
            return empty("利用できる映像がありません。")
        editor = ""
        if studio:
            # Bind local comments to the ordered evidence, without exporting the media or source paths.
            hashes = {c["id"]: c.get("clip_sha256") for c in clips}
            source = [(cid, hashes[cid], clip["ts"], clip["seconds"]) for cid, clip in self.clips.items()]
            fingerprint = hashlib.sha256(script_json(source).encode()).hexdigest()
            editor = TEMPLATE.with_name("video_studio.html").read_text(encoding="utf-8").replace("@@SOURCE@@", fingerprint)
        return (editor + self.comparison() + f'<div class="chips filters">{filters}</div>'
                f'<div class="grid clips">{cards}</div>')

    def spatial(self, note: str, lab_path: str) -> str:
        if not self.scenes:
            return empty("このレポートには3Dデータがありません。映像一覧から各場面を確認できます。")
        options = strip = cards = ""
        for scene in self.scenes:
            sid = esc(scene["id"])
            cid = scene["clipId"]
            clip = self.clips[cid]
            time, title = esc(clip["ts"]), esc(clip["title"])
            options += f'<option value="{sid}">{time}　{title}</option>'
            strip += f'<button data-scene-id="{sid}" aria-pressed="false">{time} · {title}</button>'
            cards += (
                f'<div class="scene-card" data-card="{sid}">{self.media(cid, show_note=True)}<div class="scene-info">'
                f'<div class="clip-line"><span class="badge">{clip["context"]}</span><small>{time} · {clip["dur"]}</small></div>'
                f'<h3>{title}</h3><p>{first_sentence(clip["observation"])}</p></div><div class="scene-links">'
                f'<button data-feature="{sid}">3D空間で見る</button>'
                + (f'<button data-feature="{sid}" data-view="lab">Tactical Lab</button>' if lab_path else "")
                + '</div></div>'
            )
        lab = ('<button data-mode="lab" aria-pressed="false">Tactical Lab</button>' if lab_path else "")
        lab_stage = ('<div class="stage" hidden><iframe name="vertex-review" title="Tactical Lab" '
                     'id="rep-lab-iframe" allowfullscreen></iframe></div>') if lab_path else ""
        more = '<button data-expand="lab">Tactical Lab 全画面 ↗</button>' if lab_path else ""
        return (
            '<div class="spatial-note"><strong>リサーチプレビュー</strong>'
            f'<span>{esc(note) or "3D空間の表現や精度を検証中です。原映像とあわせて確認してください。"}</span></div>'
            '<div class="rep3d-stage"><div class="rep3d-bar"><div class="scene-modes">'
            f'<button data-mode="3d" aria-pressed="true">3D空間</button>{lab}</div>'
            '<div class="scene-picker">'
            '<button type="button" id="scene-prev" aria-label="前の場面">←</button>'
            f'<select id="scene" aria-label="場面">{options}</select>'
            '<button type="button" id="scene-next" aria-label="次の場面">→</button></div>'
            '<div class="scene-tools"><button id="source-clip">原映像</button>'
            f'<button data-expand="3d">3D 全画面 ↗</button>{more}<button id="collapse" hidden>全画面を終了</button></div></div>'
            f'<div class="scene-strip" role="group" aria-label="場面を切り替える">{strip}</div>'
            '<div class="stage"><iframe name="vertex-review" title="3D空間" id="rep3d-iframe" allowfullscreen></iframe></div>'
            f'{lab_stage}</div><div class="scene-cards">{cards}</div>'
        )



def render_team_html(data, clips, meta, mode, scenes, note, lab_path, cost_info=None, grounded_growth=None, seeded_annos=None, *, still_root=None, handouts=None):
    report = TeamReport(data, clips, mode, scenes, seeded_annos)
    own = report.own
    sheets = grounded_growth or {}
    template = Path(meta["template_file"]) if meta.get("template_file") else TEMPLATE
    source = template.read_text(encoding="utf-8")
    studio = "@@STUDIO_JS@@" in source and "@@STUDIO_CSS@@" in source
    report.has_viewer = "@@MATCH_VIEWER_JS@@" in source
    report.has_print = "@@MATCH_PRINT_CSS@@" in source
    title = "自チーム分析" if own else "対戦相手スカウティング"
    names = f'{esc(meta.get("team_name") or "自チーム")} vs {esc(meta.get("opponent_name") or "対戦相手")}'
    if report.has_viewer and report.stills and still_root and handouts is not None:
        sheet = report.meeting_sheet(still_root, names)
        if sheet:
            handouts["meeting-sheet.html"] = sheet
            report.has_meeting_sheet = True
    home = (report.lead(names, meta) + report.briefing(lab_path) + report.featured() + report.hero()
            + report.scope(meta, cost_info or {}) + report.shortcuts() + report.overview())
    nroles = len(report.data["position_evaluations"]) if own else 0
    npatterns = len(report.data["attack_defense_linkages" if own else "set_pieces"])
    nshots = len(report.regular)
    shot_label = "xG・マップ" if any(shot_point(s) for s in report.regular) else "シュート・PK戦"
    role_label = f"{nroles}ポジション" if nroles else "ポジション"
    tabs = [
        ("home", "ホーム", None, home),
        ("3d", "3D・Lab", len(report.scenes), report.spatial(note, lab_path)),
        ("insights", "戦術示唆" if own else "武器と弱点", len(report.findings), report.findings_html()),
        ("analytics", shot_label, nshots, report.analytics()),
        ("positions", role_label if own else "エリア別対応", None,
         report.positions(False, sheets) if own else report.opponents(False)),
        ("growth", "成長階段" if own else "注目選手", nroles if own else len(report.data["key_players"]),
         report.positions(True, sheets) if own else report.opponents(True)),
        ("patterns", "攻守連動" if own else "セットプレー", npatterns, report.patterns()),
        ("actions", "次戦アクション" if own else "対策練習", None, report.actions_html(meta)),
        ("clips", "動画編集" if studio else "映像一覧", len(clips), report.gallery(clips, studio)),
    ]
    buttons = panels = ""
    headings = {
        "3d": f"代表{len(report.scenes)}シーン · 3D空間 ＆ Tactical Lab" if lab_path else "3D空間ビューア",
        "insights": f'{"戦術示唆" if own else "相手の武器・弱点"}と根拠クリップ（全{len(report.findings)}件）',
        "analytics": "シュートマップと参考xG" if shot_label == "xG・マップ" else "試合中のシュートとPK戦",
        "positions": f"{role_label}別 フィールド配置 ＆ 連動マップ" if own else "エリア別の対応",
        "growth": f"{role_label}別 成長階段" if own else "注目選手と対策",
        "patterns": f"攻撃・守備のフィールド連動ボード（全{npatterns}型）" if own else "セットプレーの対応",
        "actions": "次戦に向けた優先アクション" if own else "相手に合わせた練習プラン",
        "clips": f"動画編集スタジオ ＆ 全{len(clips)}クリップ" if studio else "映像一覧",
    }
    for key, label, count, content in tabs:
        badge = f' <span class="rtab-count">{count}</span>' if count is not None else ""
        if key == "3d" and report.scenes:
            badge += '<span class="preview-tag">リサーチプレビュー</span>'
        buttons += (f'<button class="rtab" type="button" role="tab" id="tab-{key}" data-tab="{key}" aria-controls="panel-{key}" '
                    f'aria-selected="{str(key=="home").lower()}" tabindex="{0 if key=="home" else -1}">{label}{badge}</button>')
        extras = ""
        if key == "3d" and report.scenes:
            caption = "Tactical Lab 切替対応" if lab_path else "3D空間"
            extras = f'<span class="badge">{caption} · {len(report.scenes)}場面収録</span>'
        if key == "analytics":
            extras = f'<span class="badge plan">試合中 {nshots}本　PK戦 {report.quality["shootout_kicks"]}本</span>'
        if key == "clips" and studio and len(clips)>1:
            extras = '<button id="compare-switch">2画面で比較する</button>'
        head = f'<div class="section-head"><h2 class="section-title">{headings[key]}</h2>{extras}</div>' if key in headings else ""
        if key == "growth" and own and nroles:
            head = ""
        panels += (f'<section role="tabpanel" class="tab-panel" data-tab-panel="{key}" id="panel-{key}" '
                   f'aria-labelledby="tab-{key}" {"" if key=="home" else "hidden"}>{head}{content}</section>')

    values = {
        "TITLE": title, "NAMES": names, "TABS": buttons, "PANELS": panels,
        "SCENES": script_json(report.scenes), "CLIPS": script_json(list(report.clips.values())),
        "LAB_PATH": script_json(lab_path), "LOADING": SN_LOADING_UX_SNIPPET,
    }
    if report.has_print:
        values["MATCH_PRINT_CSS"] = TEMPLATE.with_name("match_print.css").read_text(encoding="utf-8")
    if report.has_viewer:
        values["MEETING"] = script_json(report.meeting)
        values["FRAME_INK"] = TEMPLATE.with_name("frame_ink.js").read_text(encoding="utf-8")
        for suffix in ("html", "css", "js"):
            values["MATCH_VIEWER_" + suffix.upper()] = TEMPLATE.with_name("match_viewer." + suffix).read_text(encoding="utf-8")
    if studio:
        for suffix in ("css", "js"):
            values["STUDIO_" + suffix.upper()] = TEMPLATE.with_name("video_studio." + suffix).read_text(encoding="utf-8")
    slots = r"@@([A-Z_]+)@@"
    if "@@NAV_ACTIONS@@" in source:
        values["NAV_ACTIONS"] = report.nav_actions(lab_path)
    if "@@BRAND@@" in source:  # Earlier custom templates supply their own mark.
        values["BRAND"] = BRAND
    if set(re.findall(slots, source)) != values.keys():
        raise ValueError("Expected the Vertex team report template bindings")
    return re.sub(slots, lambda match: values[match[1]], source)
