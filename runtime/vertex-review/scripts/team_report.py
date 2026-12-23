"""Standalone team match reports. Only media and the local 3D viewers need sibling files."""
from __future__ import annotations

import base64
import html
import json
import math
import re
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from review_evidence import CONFIDENCE, SHOT_OUTCOMES, event_title, indexed_annotations, number, prepare_review, rows, shot_status
from sn_loading_ux import SN_LOADING_UX_SNIPPET

BRAND = '<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#161b19"/><g stroke="#eff9f7" stroke-width="1.2" fill="none"><rect x="5.5" y="6" width="21" height="20" rx="2"/><path d="M16 6v20"/><circle cx="16" cy="16" r="4.5"/></g><circle fill="#fff" cx="10" cy="21" r="2.2"/><path fill="none" stroke="#55d3a4" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M12 20l10-9m-5 0h5v5"/></svg>'
TEMPLATE = Path(__file__).resolve().parents[1] / "templates" / "team_report.html"
PHASES = {"match": "試合中", "shootout": "PK戦", "non_play": "プレー外", "unclear": "判定保留"}
ROLES = {"ゴールキーパー": "gk", "左サイドバック": "lsb", "左センターバック": "lcb",
         "右センターバック": "rcb", "右サイドバック": "rsb", "左ボランチ": "ldm", "右ボランチ": "rdm",
         "トップ下": "omf", "左ウイング": "lwg", "右ウイング": "rwg", "センターフォワード": "cf"}


def esc(value: Any) -> str:
    return html.escape(str(value) if value is not None else "", quote=True)


def script_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).replace("<", "\\u003c")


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


def describe_clip(clip: dict, audit: dict, anno: dict) -> dict:
    duration = clip.get("duration_sec")
    clock = audit.get("timestamp_mmss") or clip.get("mmss") or "—"
    event = audit.get("shot_sec_in_clip") if audit.get("is_shot") else None
    if not (number(event) and number(duration) and 0 <= event < duration):
        event = None
    if audit.get("play_context") not in ("match", "shootout"):
        anno = {}
    return {
        "id": clip["id"], "ts": clock, "title": event_title(audit), "event": event,
        "dur": f"{round(duration)}秒" if number(duration) else "",
        "context": "試合中・再開前" if audit.get("restart_setup_only") else PHASES.get(audit.get("play_context"), "未確認"),
        "observation": audit.get("observation") or "この映像に対応する観察記録がありません。",
        "interpretation": audit.get("interpretation"), "practice": audit.get("practice"),
        "annotation": anno or None,
    }


def growth_sources(role: str, sheets: dict) -> str:
    key = ROLES.get(role, role.lower())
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


class TeamReport:
    def __init__(self, data, clips, mode, scenes, annotations):
        self.data, self.quality = prepare_review(data, clips, mode)
        self.own = mode == "own"
        self.audit = {row["clip_id"]: row for row in self.data["clip_audits"]}
        annos = indexed_annotations(clips, annotations)
        ordered = sorted(clips, key=lambda c: (c.get("video_index") or 1, c["start_sec"] if number(c.get("start_sec")) else math.inf))
        self.clips = {c["id"]: describe_clip(c, self.audit.get(c["id"], {}), annos.get(c["id"], {})) for c in ordered}
        self.scenes = [s for s in scenes if s["clipId"] in self.audit and
                       self.audit[s["clipId"]]["play_context"] in ("match", "shootout")]
        self.findings = (self.data["tactical_findings"] if self.own else
                         [{**r, "category": "weapon"} for r in self.data["neutralize_weapons"]] +
                         [{**r, "category": "weakness"} for r in self.data["exploit_weaknesses"]])
        self.actions = self.data["next_match_actions" if self.own else "training_menus"]
        # Let the coach go from a moment to its suggested practice without
        # implying links by keyword proximity or by the ordering of the model text.
        for i, action in enumerate(self.actions):
            for cid in refs_of(action):
                self.clips[cid].setdefault("actions", []).append({"id": i, "title": action.get("title")})
        self.labels = ({"strength": "強み", "issue": "課題"} if self.own else {"weapon": "抑える武器", "weakness": "狙いどころ"})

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

    def media(self, cid: str) -> str:
        clip = self.clips[cid]
        return (f'<button type="button" class="media" data-clip-id="{cid}" aria-label="{esc(clip["ts"])} {esc(clip["title"])}を再生">'
                f'<img loading="lazy" src="thumbs/{cid}.jpg" alt=""><span class="play" aria-hidden="true">▶</span>'
                f'<span class="clock">{esc(clip["ts"])}</span><span class="duration">{clip["dur"]}</span></button>')

    def hero(self) -> str:
        focus = next((r for r in self.actions if refs_of(r) and r.get("title")), None)
        if not focus:
            focus = next((r for r in self.findings if refs_of(r) and r.get("title")), None)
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
            f'<div class="lead-media">{self.media(cid)}<p>{esc(clip["title"])}　·　{esc(clip["context"])}</p></div></section>'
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
        totals = f'試合中のシュート {q["match_shots"]}本　／　PK戦 {q["shootout_kicks"]}本'
        return (
            f'<div class="scope"><div class="scope-head"><b>観察した映像　{clips}{time}</b>'
            f'<button class="link" data-jump-tab="analytics">{totals} →</button></div>'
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

    def lead(self, names: str) -> str:
        q = self.quality
        seconds = q["reviewed_seconds"]
        duration = f'{round(seconds)//60}分{round(seconds)%60:02d}秒' if seconds is not None else "未確認"
        stats = [
            ("clips", f'{q["reviewed_count"]}本', "確認した映像"),
            ("analytics", f'{q["match_shots"]}本', "試合中のシュート"),
            ("3d" if self.scenes else "", f'{len(self.scenes)}場面', "3D空間ビュー"),
            ("", duration, "観察時間（重複除外）"),
        ]
        tiles = ""
        for key, number_text, label in stats:
            content = f'<strong>{number_text}</strong><span>{label}</span>'
            tiles += (f'<button data-jump-tab="{key}">{content}</button>' if key else f'<div>{content}</div>')
        kind = "MATCH REVIEW · 自チーム分析" if self.own else "OPPONENT SCOUTING · 対戦相手分析"
        note = ("強みと課題を映像で振り返り、次の練習で試すことを決めます。" if self.own else
                "相手の武器と狙いどころを映像で確認し、試合での対応を決めます。")
        return (
            f'<div class="report-lead"><div class="wrap lead-grid"><div><div class="eyebrow">{kind}</div>'
            f'<h1>{names}</h1><p>{note}集計は抽出した映像の範囲です。</p></div>'
            f'<div class="stats">{tiles}</div></div></div>'
        )

    def briefing(self) -> str:
        """Three independently grounded lists. Row order is never a claim that findings correspond."""
        if self.own:
            groups = [("strength", "試合で発揮した強み", "強み", "good"),
                      ("issue", "次に改善したいこと", "課題", "risk")]
        else:
            groups = [("weapon", "相手の攻撃を抑える", "要警戒", "risk"),
                      ("weakness", "自チームが狙える場面", "狙いどころ", "good")]
        groups.append(("action", "次の練習で試すこと" if self.own else "試合前に確認すること", "アクション", "plan"))
        columns = ""
        for cat, heading, label, tone in groups:
            action = cat == "action"
            source = self.actions if action else self.findings
            picks = [(i, row) for i, row in enumerate(source) if (action or row.get("category") == cat)
                     and refs_of(row) and row.get("title")]
            if not picks:
                continue
            parts = ""
            for i, row in picks[:3]:
                cid = refs_of(row)[0]
                stamp = self.clips[cid]["ts"]
                if action:
                    tag = f'優先 {row.get("priority") or i+1}' if self.own else row.get("day") or f'練習 {i+1}'
                    link = f'data-action="{i}"'
                else:
                    tag = stamp
                    link = f'data-clip-id="{cid}"'
                parts += (f'<li><button {link}><span class="brief-tag">{esc(tag)}</span>'
                          f'<span>{esc(row["title"])}</span></button></li>')
            target = 'data-jump-tab="actions"' if action else f'data-finding-filter="{cat}"'
            more = "練習の詳細" if action else "所見の詳細"
            if len(picks) > 3:
                more = f"映像で確認した{len(picks)}件を見る"
            columns += (f'<article class="brief {tone}"><div class="brief-top"><h2>{heading}</h2>'
                        f'<span class="badge">{label}</span></div><ul>{parts}</ul>'
                        f'<button class="brief-link" {target}>{more} <span aria-hidden="true">→</span></button></article>')
        return f'<div class="briefing">{columns}</div>' if columns else ""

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
        return f'<section><h2>分析のまとめ</h2><div class="grid summary">{summary}</div></section>' if summary else ""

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
                      f'<div class="kicker">{self.labels[cat]}　·　{badge}</div><h3>{esc(row.get("title"))}</h3>'
                      f'{items(row.get("bullets") or [])}{field("コーチングのポイント", rule)}{self.buttons(row)}{related}</div>{media}</article>')
        if not cards:
            return empty("この映像から戦術所見は得られませんでした。")
        filters = '<button data-filter="all" aria-pressed="true">すべて</button>' + "".join(
            f'<button data-filter="{cat}" aria-pressed="false">{label} {counts[cat]}</button>' for cat, label in self.labels.items())
        return f'<div class="chips filters">{filters}</div>{cards}'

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
                f'<span>映像と成功条件を確認できる練習 {len(plans)}件。保存したHTMLを開き、A4で印刷できます。</span></div>')

    def actions_html(self, meta: dict) -> str:
        out = self.practice_sheet(meta)
        for i, row in enumerate(self.actions, 1):
            label = f'優先度 {esc(row.get("priority") or i)}' if self.own else esc(row.get("day") or f"練習 {i}")
            refs = refs_of(row)
            media = self.media(refs[0]) if refs else ""
            fields = (field("練習メニュー", row.get("drill_name") or row.get("focus"))
                      + field("選手への声かけ", row.get("coaching_cue")))
            if row.get("success_criteria"):
                fields += f'<div class="criterion">{field("成功条件", row["success_criteria"])}</div>'
            linked = self.buttons(row) if "clip_ids" in row or "evidence_clip_ids" in row else ""
            out += (f'<article class="action" id="action-{i-1}" tabindex="-1"><div class="plan-title">'
                    f'<span class="badge plan">{label}</span><h3>{esc(row.get("title"))}</h3></div>'
                    f'<div class="practice"><div>{fields}{linked}</div>{media}</div></article>')
        keywords = items(self.data.get("coaching_keywords") or [])
        if keywords:
            out += f'<article><h3>ベンチからの声かけ</h3>{keywords}</article>'
        return out or empty("練習プランを作るための記録が不足しています。")

    @staticmethod
    def rating(label: str, value: Any, row: dict) -> str:
        if number(value) and 1 <= value <= 5 and refs_of(row):
            return (f'<div class="rating"><span>{label}　{value} / 5</span>'
                    f'<meter aria-label="{label}" min="0" max="5" value="{value}"></meter></div>')
        return ""

    def positions(self, growth: bool, sheets: dict) -> str:
        result = ""
        for row in self.data["position_evaluations"]:
            role = str(row.get("position") or "役割不明")
            rating = row.get("rating_1to5")
            if growth:
                practice = [self.audit[cid].get("practice") for cid in refs_of(row)]
                content = field("次に伸ばす点", row.get("issue"))
                content += items(list(dict.fromkeys(p for p in practice if p)))
                content += growth_sources(role, sheets)
            else:
                content = field("続けること", row.get("strength")) + field("改善すること", row.get("issue"))
                content = self.rating("映像内の参考評価", rating, row) + content
            result += f'<article class="role-card"><h3>{esc(role)}</h3>{content}{self.buttons(row)}</article>'
        return f'<div class="grid split">{result}</div>' if result else empty("評価できる役割の記録がありません。")

    def patterns(self) -> str:
        if self.own:
            phases = {"attack": "攻撃", "defense": "守備", "transition": "攻守の切り替え"}
            content = ""
            for phase, name in phases.items():
                for row in self.data["attack_defense_linkages"]:
                    if row.get("phase") == phase:
                        content += (f'<article><div class="kicker">{name}</div><h3>{esc(row.get("title"))}</h3>'
                                    f'<p>{esc(row.get("summary"))}</p>{self.buttons(row)}</article>')
        else:
            content = "".join(
                f'<article><h3>{esc(row.get("type"))}</h3>{field("観察", row.get("observation"))}'
                f'{field("対応", row.get("counter_plan"))}{self.buttons(row)}</article>' for row in self.data["set_pieces"])
        return f'<div class="grid split patterns">{content}</div>' if content else empty("該当する場面の記録がありません。")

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
        regular, shootout, held = [], [], []
        for row in self.audit.values():
            status = shot_status(row)
            if status == "counted":
                (shootout if row["play_context"] == "shootout" else regular).append(row)
            elif status != "none":
                held.append(row)
        comparison = ""
        for team, label in (("own", "自チーム"), ("opp", "相手")):
            shots = [s for s in regular if s["shot_team"] == team]
            on_target = sum(s["shot_outcome"] in ("saved", "goal") for s in shots)
            comparison += (f'<div class="{team}"><h4>{label}</h4><b>{len(shots)}</b> 本　枠内 {on_target} 本'
                           f'<meter aria-label="{label}のシュート本数" min="0" max="{max(1, len(regular))}" value="{len(shots)}"></meter></div>')
        out = ('<article><h3>試合中のシュート</h3><p>抽出した映像のうち、チームと結果が分かり、'
               '確信度が中以上のシュートを集計しています。1クリップにつき代表の1本が対象です。</p>'
               f'<div class="comparison">{comparison}</div>')
        dots = ""
        for s in regular:
            point = shot_point(s)
            if point:
                x, y, estimate = point
                dots += (f'<circle cx="{x}" cy="{y}" r="1.6" class="{s["shot_team"]}" role="button" tabindex="0" '
                         f'aria-label="{esc(s["timestamp_mmss"])} のシュートを見る" data-clip-id="{s["clip_id"]}">'
                         f'<title>{esc(s["timestamp_mmss"])}　参考xG {estimate:.2f}</title></circle>')
        if dots:
            out += (f'<svg viewBox="-2 -2 109 72" role="group" aria-label="シュート位置の概略図">'
                    '<rect width="105" height="68"/><path d="M52.5 0V68 M0 13.84H16.5V54.16H0 M105 13.84H88.5V54.16H105 '
                    'M0 24.84H5.5V43.16H0 M105 24.84H99.5V43.16H105 M16.5 26.69A9.15 9.15 0 0 1 16.5 41.31 '
                    'M88.5 26.69A9.15 9.15 0 0 0 88.5 41.31 M0 30.34H-1.5V37.66H0 M105 30.34H106.5V37.66H105"/>'
                    f'<circle cx="52.5" cy="34" r="9.15"/>{dots}</svg>'
                    '<p class="meta">緑は自チーム、橙は相手。両チームとも右向きに統一。位置を識別できた場面のみ表示。'
                    '参考xGは距離と角度だけを使った簡易推定で、守備者やGKの位置は考慮しません。</p>')
        elif regular:
            out += '<p class="meta">位置または座標の向きが不明のため、マップと参考xGは省略しています。</p>'
        for title, group in (("", regular), ("PK戦のキック（別集計）", shootout), ("判定保留・集計対象外", held)):
            if not group:
                continue
            if title:
                out += f'</article><article><h3>{title}　{len(group)}件</h3>'
            for s in group:
                status = shot_status(s)
                text = {"own": "自チーム", "opp": "相手"}.get(str(s.get("shot_team")), "")
                text += "　" + (SHOT_OUTCOMES[s["shot_outcome"]] if status == "counted" else status)
                point = shot_point(s) if group is regular else None
                if point:
                    text += f"　参考xG {point[2]:.2f}"
                confidence = CONFIDENCE.get(str(s.get("shot_confidence")), "不明")
                out += (f'<section class="shot-row">{self.media(s["clip_id"])}<div><h4>{text}　<small>確信度 {confidence}</small></h4>'
                        f'<p>{esc(s.get("observation"))}</p>{self.buttons({"clip_ids": [s["clip_id"]]})}</div></section>')
        return out + "</article>"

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
            '<button id="reset-pair">先頭へ戻す</button>'
            '<span id="pair-status" class="meta" role="status"></span></div>'
            '<div class="pair-grid" id="pair-grid"></div></div></details>'
        )

    def gallery(self) -> str:
        cards = ""
        filters = '<button data-phase="all" aria-pressed="true">すべて</button>'
        counts = {key: 0 for key in PHASES}
        for cid, clip in self.clips.items():
            phase = self.audit.get(cid, {}).get("play_context", "unclear")
            counts[phase] += 1
            pair = (f'<button class="link" data-pair="{cid}" aria-label="{esc(clip["ts"])}の映像を比較に追加">比較に追加</button>'
                    if len(self.clips) > 1 else "")
            cards += (f'<article class="clip-card" data-context="{phase}">{self.media(cid)}'
                      f'<div class="clip-info"><div class="clip-line"><span class="badge">{clip["context"]}</span>{pair}</div>'
                      f'<h3>{esc(clip["title"])}</h3><p>{esc(clip["observation"])}</p></div></article>')
        filters += "".join(f'<button data-phase="{k}" aria-pressed="false">{name} {counts[k]}</button>'
                           for k, name in {"match": "試合中", "shootout": "PK戦", "non_play": "プレー外", "unclear": "保留・未確認"}.items() if counts[k])
        return (self.comparison() + f'<div class="chips filters">{filters}</div><div class="grid clips">{cards}</div>'
                if cards else empty("利用できる映像がありません。"))

    def spatial(self, note: str, lab_path: str) -> str:
        if not self.scenes:
            return empty("このレポートには3Dデータがありません。映像一覧から各場面を確認できます。")
        options = "".join(f'<option value="{esc(s["id"])}">{esc(self.clips[s["clipId"]]["ts"])}　'
                          f'{esc(self.clips[s["clipId"]]["title"])}</option>' for s in self.scenes)
        lab = '<button data-mode="lab" aria-pressed="false">Tactical Lab</button>' if lab_path else ""
        lab_stage = ('<div class="stage" hidden><iframe name="vertex-review" title="Tactical Lab" '
                     'id="rep-lab-iframe" allowfullscreen></iframe></div>') if lab_path else ""
        scenes = "".join(
            f'<button data-scene-id="{esc(s["id"])}" aria-pressed="false">{esc(self.clips[s["clipId"]]["ts"])}'
            f' · {esc(self.clips[s["clipId"]]["title"])}</button>' for s in self.scenes)
        badge = "推定配置" if "推定" in note else "3Dデータ"
        return (
            f'<p class="spatial-note"><strong>{badge}</strong>{esc(note)}</p>'
            '<div class="scene-tools"><div class="scene-picker">'
            '<button type="button" id="scene-prev" aria-label="前の場面" title="前の場面">←</button>'
            f'<select id="scene" aria-label="場面">{options}</select>'
            '<button type="button" id="scene-next" aria-label="次の場面" title="次の場面">→</button></div>'
            f'<button data-mode="3d" aria-pressed="true">3D空間</button>{lab}'
            '<div class="spacer"></div><button id="source-clip">▶ 原映像</button></div>'
            f'<div class="scene-strip" role="group" aria-label="場面を切り替える">{scenes}</div>'
            f'<div class="stage"><iframe name="vertex-review" title="3D空間" id="rep3d-iframe" allowfullscreen></iframe></div>{lab_stage}'
        )


def render_team_html(data, clips, meta, mode, scenes, note, lab_path, cost_info=None, grounded_growth=None, seeded_annos=None):
    report = TeamReport(data, clips, mode, scenes, seeded_annos)
    own = report.own
    sheets = grounded_growth or {}
    title = "自チーム分析" if own else "対戦相手スカウティング"
    names = f'{esc(meta.get("team_name") or "自チーム")} <small>vs</small> {esc(meta.get("opponent_name") or "対戦相手")}'
    home = (report.lead(names) + report.briefing() + report.shortcuts() + report.hero()
            + report.scope(meta, cost_info or {}) + report.overview())
    tabs = [
        ("home", "ホーム", home),
        ("insights", "戦術示唆" if own else "武器と弱点", report.findings_html()),
        ("actions", "次戦の練習", report.actions_html(meta)),
        ("analytics", "シュート・PK戦", report.analytics()),
        ("positions", "ポジション" if own else "エリア別対応", report.positions(False, sheets) if own else report.opponents(False)),
        ("growth", "成長シート" if own else "注目選手", report.positions(True, sheets) if own else report.opponents(True)),
        ("patterns", "攻守連動" if own else "セットプレー", report.patterns()),
        ("3d", "3D・Tactical Lab", report.spatial(note, lab_path)),
        ("clips", f"映像一覧 {len(clips)}", report.gallery()),
    ]
    buttons = "".join(f'<button type="button" role="tab" id="tab-{key}" data-tab="{key}" aria-controls="panel-{key}" '
                      f'aria-selected="{str(key=="home").lower()}" tabindex="{0 if key=="home" else -1}">{label}</button>'
                      for key, label, _ in tabs)
    subheads = {
        "insights": "TACTICAL REVIEW", "actions": "PRACTICE PLAN", "analytics": "SHOT ANALYSIS",
        "positions": "POSITIONS" if own else "UNIT MATCHUPS", "growth": "PLAYER DEVELOPMENT" if own else "KEY PLAYERS",
        "patterns": "TEAM PLAY" if own else "SET PIECES", "3d": "SPATIAL VIEW", "clips": "VIDEO REVIEW",
    }
    def panel_head(key, label):
        if key == "home":
            return ""
        return (f'<div class="section-head"><div><div class="eyebrow">{subheads[key]}</div><h2>{label}</h2></div>'
                f'<span class="pair">{names}</span></div>')

    panels = "".join(f'<section role="tabpanel" class="tab-panel" data-tab-panel="{key}" id="panel-{key}" '
                     f'aria-labelledby="tab-{key}" {"" if key=="home" else "hidden"}>'
                     f'{panel_head(key, label)}{content}</section>' for key, label, content in tabs)
    values = {
        "TITLE": title, "NAMES": names, "TABS": buttons, "PANELS": panels,
        "SCENES": script_json(report.scenes), "CLIPS": script_json(list(report.clips.values())),
        "LAB_PATH": script_json(lab_path), "LOADING": SN_LOADING_UX_SNIPPET,
    }
    # A full-match score template cannot represent a sample or missing locations.
    template = Path(meta["template_file"]) if meta.get("template_file") else TEMPLATE
    source = template.read_text(encoding="utf-8")
    slots = r"@@([A-Z_]+)@@"
    if "@@BRAND@@" in source:  # Earlier custom templates supply their own mark.
        values["BRAND"] = BRAND
    if set(re.findall(slots, source)) != values.keys():
        raise ValueError("Expected the Vertex team report template bindings")
    return re.sub(slots, lambda match: values[match[1]], source)
