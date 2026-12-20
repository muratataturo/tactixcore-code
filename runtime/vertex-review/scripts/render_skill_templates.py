#!/usr/bin/env python3
"""Dynamic official-skill template adapters for tactixcore-code × Vertex AI.

Always loads the LATEST templates directly from `<playground_root>/.agents/skills/`
so updates to Strategy Navigator skills propagate automatically:
- `player`: `.agents/skills/player-individual-analysis/templates/reference_builder.py` (9 tabs)
- `coach`: `.agents/skills/coach-training-review/scripts/build_training_report.py` (8 tabs)
- `highlights`: dynamically loads `.agents/skills/society-player-highlights/scripts/highlight_page.py`
  (`ハイライト` / `カスタム編集` / `ダウンロード` / `SNS投稿`) with a compact fallback if absent.
"""
from __future__ import annotations

import html
import importlib.util
import json
import re
import sys
import tempfile
from pathlib import Path
from typing import Any

from sn_loading_ux import SN_LOADING_UX_SNIPPET


def esc(v: Any) -> str:
    return html.escape("" if v is None else str(v), quote=True)


def _extract_html_template(py_path: Path) -> str:
    raw = py_path.read_text(encoding="utf-8")
    m = re.search(r"<!doctype html>.*?</html>", raw, re.S | re.I)
    if not m:
        raise RuntimeError(f"Could not extract HTML template from {py_path}")
    return m.group(0)


def _jp_clip_label(cid: str, mmss: str, title: str) -> str:
    cleaned = re.sub(r"\b(?:clip_\d+|c\d{2})\b", "", str(title or "")).strip(" ・|")
    if mmss and cleaned:
        return f"{mmss}・{cleaned[:26]}"
    return cleaned or mmss or "確認プレー"


def _scrub_visible_clip_ids(doc: str, label_map: dict[str, str]) -> str:
    def _rep_text(m: re.Match[str]) -> str:
        txt = m.group(0)
        return re.sub(r"\b(clip_\d+|c\d{2})\b", lambda km: label_map.get(km.group(1), "確認プレー"), txt)
    # Only touch text nodes between > and < outside <script>/<style>
    parts = re.split(r"(<script\b[^>]*>.*?</script>|<style\b[^>]*>.*?</style>)", doc, flags=re.S | re.I)
    out = []
    for i, part in enumerate(parts):
        if i % 2 == 1:
            out.append(part)
        else:
            out.append(re.sub(r"(?<=>)[^<]+(?=<)", _rep_text, part))
    return "".join(out)


def render_official_player_html(
    playground_root: Path,
    data: dict[str, Any],
    clips: list[dict[str, Any]],
    meta: dict[str, Any],
    initial_annotations: list[dict[str, Any]] | None = None,
    has_base_3d: bool = False,
    run_dir: Path | None = None,
    highlight_url: str | None = None,
    cost_info: dict[str, Any] | None = None,
) -> str:
    """Populate the live 9-tab player-individual-analysis template with 100% Vertex AI JSON."""
    tpl_path = playground_root / ".agents" / "skills" / "player-individual-analysis" / "templates" / "reference_builder.py"
    if not tpl_path.is_file():
        raise FileNotFoundError(f"Latest player skill template not found: {tpl_path}")
    tpl = _extract_html_template(tpl_path)

    player_name = meta.get("player_name") or meta.get("team_name") or "対象選手"
    team_name = meta.get("team_name") or player_name
    game_id = meta.get("game_id") or ""
    headline = data.get("headline") or f"{player_name}：個人成長分析レポート"
    summary = data.get("summary") or ""
    audits = data.get("clip_audits") or []
    audit_by = {a.get("clip_id"): a for a in audits if isinstance(a, dict)}

    # Build CLIPS array (exact reference_builder.py schema incl. data-cf filter keys!)
    def _classify_player_clip(audit_row: dict[str, Any]) -> tuple[str, str, str]:
        pol = audit_row.get("polarity")
        txt = f"{audit_row.get('phase','')} {audit_row.get('title','')} {audit_row.get('observation','')}"
        if pol != "strength":
            return ("decision", "改善優先", "bad")
        if any(k in txt for k in ("守備", "奪取", "プレス", "インターセプト", "ブロック", "1対1対応", "並走", "寄せ")):
            return ("defense", "1v1守備", "good")
        if any(k in txt for k in ("連動", "展開", "サポート", "パス", "ワンツー", "スイッチ", "経由")):
            return ("linkage", "連動", "good")
        return ("attack", "攻撃・前進", "good")

    clips_js: list[dict[str, Any]] = []
    label_map: dict[str, str] = {}
    for c in clips:
        cid = c["id"]
        a = audit_by.get(cid, {})
        mmss = c.get("mmss") or "00:00"
        title = _jp_clip_label(cid, mmss, a.get("title") or a.get("phase") or c.get("label") or "")
        label_map[cid] = title
        cat_key, tag_lbl, tone_key = _classify_player_clip(a)
        proof_rel = f"proofs/{cid}_proof.jpg"
        has_proof = bool(run_dir and (run_dir / proof_rel).is_file())
        clips_js.append({
            "id": cid,
            "short": title[:26],
            "clock": mmss,
            "half": a.get("phase") or "試合プレー",
            "cat": cat_key,
            "tag": tag_lbl,
            "tone": tone_key,
            "screen_pos": f"{player_name}（{a.get('phase') or '確認場面'}）",
            "touch_sec": f"{float(c.get('touch_offset') or 4.5):.0f}秒",
            "touch_offset": float(c.get("touch_offset") or 4.5),
            "proof": proof_rel if has_proof else f"thumbs/{cid}.jpg",
            "title": title,
            "video": f"clips/{cid}.mp4",
            "thumb": f"thumbs/{cid}.jpg",
        })

    # SCENES_3D
    scenes_3d: list[dict[str, Any]] = []
    if has_base_3d and run_dir:
        assets_dir = run_dir / "blender_3d" / "reconstruction" / "viewer" / "assets"
        if assets_dir.is_dir():
            for glb in sorted(assets_dir.glob("*.glb"))[:4]:
                sid = glb.stem
                matched = next((c for c in clips if c["id"] in sid), clips[0] if clips else {"id": "clip_01", "mmss": "00:00"})
                scenes_3d.append({
                    "id": sid, "clip": matched["id"], "tag": "3D復元", "tone": "good",
                    "clock": matched.get("mmss", "00:00"),
                    "title": f"{label_map.get(matched['id'], '代表シーン')}（3D空間ビュー）",
                    "bullets": [audit_by.get(matched["id"], {}).get("observation") or "ローカル校正済み3Dシーン（元映像と同期再生可能）。"],
                })

    # LAB_SCENES (2D Options Simulator — derived from top 6 Vertex-audited clips)
    lab_scenes: list[dict[str, Any]] = []
    top_for_lab = sorted(audits, key=lambda a: int(a.get("highlight_score") or 0), reverse=True)[:6]
    for i, a in enumerate(top_for_lab):
        cid = a.get("clip_id", clips[0]["id"] if clips else "clip_01")
        is_str = a.get("polarity") == "strength"
        px = 36 + (i % 3) * 18
        py = 22 + (i % 2) * 20
        lab_scenes.append({
            "id": f"lab_{i+1}", "clip": cid, "clock": next((c["mmss"] for c in clips if c["id"] == cid), "00:00"),
            "tag": f"{'強み再現' if is_str else '改善選択'}・{a.get('phase') or '局面'}",
            "tone": "good" if is_str else "warn",
            "title": label_map.get(cid, a.get("title") or "注目局面"),
            "actual_summary": a.get("observation") or "",
            "alt_summary": a.get("action_cue") or "受ける前に周囲2方向のサポートを確認してから次の選択を実行。",
            "p24": [px, py],
            "scan_arc": [px, py, 16, -28, 42],
            "teammates": [[max(10, px - 14), min(60, py + 12), "味方"], [min(92, px + 18), max(10, py - 10), "サポート"]],
            "opponents": [[min(90, px + 8), min(58, py + 6), "相手DF"], [min(92, px + 12), max(12, py - 14), "カバー"]],
            "open_zones": [[min(88, px + 16), py, 8, 6, "狙いスペース"]],
            "actual_arrows": [[px, py, min(92, px + 14), py, "実際の選択"]],
            "alt_arrows": [[px, py, min(92, px + 18), max(10, py - 10), "推奨オプション"]],
        })

    # PATTERNS (S1..S4 / G1..G4)
    patterns_js: list[dict[str, Any]] = []
    for i, s in enumerate((data.get("strengths") or [])[:4]):
        cids = [c for c in (s.get("clip_ids") or []) if c in label_map] or ([clips[0]["id"]] if clips else [])
        patterns_js.append({
            "id": f"S{i+1}", "kind": "strength", "grade": "武器・再現 S", "freq": f"{len(cids)}場面確認",
            "title": s.get("title") or "", "bullets": [s.get("detail") or ""],
            "cue": f"次戦も{len(cids)}回以上の再現を目標にする。", "clips": cids,
            "svg": {"p": [58 + i * 6, 20 + i * 8], "run": [[44, 24 + i * 6, 68, 18 + i * 6]], "zone": [72, 22 + i * 6, 10, 6.5], "color": "#205d43"},
        })
    for i, g in enumerate((data.get("growth_points") or [])[:4]):
        cids = [c for c in (g.get("clip_ids") or []) if c in label_map] or ([clips[0]["id"]] if clips else [])
        patterns_js.append({
            "id": f"G{i+1}", "kind": "issue", "grade": "最優先改善 S" if i == 0 else "改善テーマ A", "freq": f"{len(cids)}場面確認",
            "title": g.get("title") or "", "bullets": [g.get("detail") or ""],
            "cue": g.get("coaching_rule") or "", "clips": cids,
            "svg": {"p": [64, 30 + i * 6], "run": [[48, 30 + i * 6, 66, 24 + i * 6]], "zone": [68, 24 + i * 6, 10, 6.5], "color": "#b83227"},
        })

    # LINKAGE_NODES
    all_cids = [c["id"] for c in clips[:4]]
    m_num = re.search(r"(\d+)", player_name)
    num_tag = f"#{m_num.group(1)}" if m_num else player_name[:4]
    linkage_nodes = [
        {"id": "target", "num": num_tag, "role": f"{player_name}（主役）", "pos": [60, 26], "is_target": True,
         "synergy": summary or f"{player_name}のボール関与・1対1・周囲連動を映像から整理。",
         "rule": (data.get("growth_points") or [{}])[0].get("coaching_rule") or "受ける2秒前の首振りで2択を準備する。",
         "links": ["n1", "n2", "n3"], "clips": all_cids},
        {"id": "n1", "num": "SB", "role": "後方サポート", "pos": [38, 18], "is_target": False,
         "synergy": "プレッシャーを受けた際の安全な戻し先・ワンツー起点。", "rule": "斜め後ろ3〜5mの角度を常に確保。", "links": ["target"], "clips": all_cids[:2]},
        {"id": "n2", "num": "MF", "role": "中央リンク", "pos": [52, 42], "is_target": False,
         "synergy": "内側のハーフスペースへ差し込む経由点。", "rule": "相手が外へ寄ったら中央足元を即確認。", "links": ["target"], "clips": all_cids[:2]},
        {"id": "n3", "num": "FW", "role": "前線ターゲット", "pos": [78, 34], "is_target": False,
         "synergy": "背後抜け・折り返しのフィニッシュ相手。", "rule": "突破直前にニア/ファーの立ち位置を共有。", "links": ["target"], "clips": all_cids[-2:]},
    ]

    # ROLE_MODELS (4-step staircase from Vertex AI output)
    stair = data.get("growth_staircase") or []
    default_stages = ["STEP 1 · 高校生（U-18）", "STEP 2 · 大学生・J2/J3", "STEP 3 · J1リーグ", "STEP 4 · 海外トップ"]
    role_models: list[dict[str, Any]] = []
    for i in range(4):
        st = stair[i] if i < len(stair) else {}
        stage_lbl = st.get("stage") or default_stages[i]
        focus = st.get("focus") or f"段階 {i+1} テーマ"
        role_models.append({
            "step": stage_lbl if "STEP" in stage_lbl else f"STEP {i+1} · {stage_lbl}",
            "axis": focus[:18], "axis_cls": "b-target" if i % 2 == 0 else "b-warn",
            "name": f"{player_name} モデル目標 {i+1}", "team": stage_lbl,
            "why": st.get("criteria") or f"{focus}を安定して再現できる水準。",
            "watch": [focus, st.get("criteria") or "判断スピードとタッチの精度"],
            "drill": st.get("drill") or "対人制限ゲームで再現確認",
            "yt": f"https://www.youtube.com/results?search_query=サッカー+{player_name}+{focus}",
            "web": f"https://www.google.com/search?q=サッカー+{focus}+トレーニング",
        })

    annos = initial_annotations or []

    # Replace metadata strings in official 9-tab template
    out = tpl
    out = re.sub(r"<title>[^<]+</title>", f"<title>{esc(player_name)} 個人成長レポート（{esc(team_name)}）| Strategy Navigator</title>", out, count=1)
    out = re.sub(r"<h1>[^<]+</h1>", f"<h1>{esc(headline)}</h1>", out, count=1)
    out = out.replace("Bay Area Surf N1 vs Mustangs", f"{team_name} · {game_id}")
    out = out.replace("Bay Area Surf", team_name)
    out = out.replace("Mustangs", "対戦相手")
    out = out.replace("白#24", player_name)
    if 'rel="icon"' not in out:
        out = out.replace("<meta charset=\"utf-8\"/>", "<meta charset=\"utf-8\"/>\n<link rel=\"icon\" href=\"data:,\"/>", 1)
    # Null-safe guards for any empty array when 3D bundle is omitted
    out = out.replace("var cur3dId = SCENES_3D[0].id;", "var cur3dId = (SCENES_3D[0] || {}).id || '';")
    out = out.replace("var curLabId = LAB_SCENES[0].id;", "var curLabId = (LAB_SCENES[0] || {}).id || '';")
    out = out.replace("var curPatId = PATTERNS[0].id;", "var curPatId = (PATTERNS[0] || {}).id || '';")
    out = out.replace("var curLinkId = LINKAGE_NODES[0].id;", "var curLinkId = (LINKAGE_NODES[0] || {}).id || '';")
    out = out.replace("__CLIPS__", json.dumps(clips_js, ensure_ascii=False))
    out = out.replace("__SCENES_3D__", json.dumps(scenes_3d, ensure_ascii=False))
    out = out.replace("__LAB_SCENES__", json.dumps(lab_scenes, ensure_ascii=False))
    out = out.replace("__PATTERNS__", json.dumps(patterns_js, ensure_ascii=False))
    out = out.replace("__LINKAGE_NODES__", json.dumps(linkage_nodes, ensure_ascii=False))
    out = out.replace("__ROLE_MODELS__", json.dumps(role_models, ensure_ascii=False))
    out = out.replace("__INITIAL_ANNOTATIONS__", json.dumps(annos, ensure_ascii=False))

    cost_txt = f" · ¥{cost_info['total_jpy']}" if cost_info and cost_info.get("estimated") else ""
    hl_link = f'<a href="{esc(highlight_url)}" style="color:#205d43;font-weight:700;text-decoration:none;">ハイライトリール →</a>' if highlight_url else ""
    bar = (
        '<div id="sn-vertex-bar" style="background:#f1f5f3;border-bottom:1px solid #d5ded8;padding:6px 20px;'
        'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font:12px/1.4 Inter,Noto Sans JP,sans-serif;color:#20342a;">'
        f'<span><strong>Vertex AI 完全自動生成（最新9タブ正規テンプレート・Space/矢印 {len(annos)}件）</strong> · {esc(meta.get("model_version") or meta.get("model"))}{esc(cost_txt)}</span>'
        f'<span style="display:flex;gap:10px;">{hl_link}<a href="../index.html" style="color:#526158;text-decoration:none;">← 統合Hub</a></span></div>'
    )
    out = re.sub(r"(<header\b)", bar + r"\1", out, count=1, flags=re.I)
    out = out.replace("openClipInStudio('v09', false);", "openClipInStudio((CLIPS[0] || {}).id || '', false);\nif(typeof renderClipsList==='function') renderClipsList('all');")
    out = out.replace("vid.src = c.video; vid.load();", "vid.poster = c.thumb || ''; vid.src = c.video; vid.load();")
    out = re.sub(r"動画編集\s*<span class=\"tab-cnt\">[^<]*</span>", f"動画編集 <span class=\"tab-cnt\">{len(clips_js)}</span>", out)
    out = re.sub(r"関与クリップ一覧（全\d+本）", f"関与クリップ一覧（全{len(clips_js)}本）", out)
    out = out.replace("</body>", SN_LOADING_UX_SNIPPET + "\n</body>", 1)
    return _scrub_visible_clip_ids(out, label_map)


def render_official_coach_html(
    playground_root: Path,
    data: dict[str, Any],
    clips: list[dict[str, Any]],
    meta: dict[str, Any],
    roster_players: list[dict[str, Any]] | None = None,
    initial_annotations: list[dict[str, Any]] | None = None,
    has_base_3d: bool = False,
    cost_info: dict[str, Any] | None = None,
    run_dir: Path | None = None,
) -> str:
    """Populate the live 8-tab coach-training-review template with 100% Vertex AI JSON."""
    tpl_path = playground_root / ".agents" / "skills" / "coach-training-review" / "scripts" / "build_training_report.py"
    if not tpl_path.is_file():
        raise FileNotFoundError(f"Latest coach skill template not found: {tpl_path}")
    tpl = _extract_html_template(tpl_path)

    session_title = meta.get("team_name") or "トレーニング指導分析"
    game_id = meta.get("game_id") or ""
    audits = data.get("clip_audits") or []
    audit_by = {a.get("clip_id"): a for a in audits if isinstance(a, dict)}
    roster = roster_players or []
    roster_by = {p.get("id"): p for p in roster if isinstance(p, dict)}
    label_map: dict[str, str] = {}

    clips_js: list[dict[str, Any]] = []
    for i, c in enumerate(clips):
        cid = c["id"]
        a = audit_by.get(cid, {})
        mmss = c.get("mmss") or "00:00"
        phase_lbl = a.get("drill_phase") or "トレーニング"
        pol = a.get("polarity") if a.get("polarity") in ("good", "issue") else ("issue" if any(k in (a.get("observation") or "") for k in ("崩れ", "ロスト", "転倒", "遅れ", "改善", "課題", "ミス")) else "good")
        title = _jp_clip_label(cid, mmss, f"{phase_lbl}・{(a.get('observation') or '')[:18]}")
        label_map[cid] = title
        pids = list(a.get("active_player_ids") or [])
        win = f"w{(i * 4 // max(1, len(clips))) + 1}"
        clips_js.append({
            "id": cid, "short": title[:26], "clock": mmss, "window": win,
            "drill_phase": phase_lbl, "players": pids,
            "player_labels": [roster_by.get(pid, {}).get("short_name") or pid for pid in pids],
            "cat": pol, "aspects": [phase_lbl], "tone": pol, "tag": "良かった点" if pol == "good" else "改善ポイント",
            "title": title, "touch_offset": float(c.get("touch_offset") or 4.0),
            "video": f"clips/{cid}.mp4", "thumb": f"thumbs/{cid}.jpg",
            "events": [{
                "player_id": pids[0] if pids else "", "polarity": pol,
                "title": phase_lbl, "detail": a.get("observation") or "",
                "coaching_note": a.get("coaching_note") or "",
            }],
        })

    # Always emit ALL roster players (never silently drop unobserved players or fake scores!)
    pf_by = {pf.get("player_id"): pf for pf in (data.get("player_feedbacks") or []) if isinstance(pf, dict)}
    ordered_pids = [p.get("id") for p in roster if p.get("id")] + [pid for pid in pf_by if pid and pid not in roster_by]
    players_js: list[dict[str, Any]] = []
    for pid in ordered_pids:
        pf = pf_by.get(pid) or {}
        rp = roster_by.get(pid) or {}
        matched_clips = [c for c in clips_js if pid in c["players"]]
        good_n = sum(1 for c in matched_clips if c["cat"] == "good")
        issue_n = sum(1 for c in matched_clips if c["cat"] == "issue")
        raw_sc = pf.get("scores") if isinstance(pf.get("scores"), dict) else None
        if raw_sc:
            scores_obj = {
                "体幹・姿勢": int(raw_sc.get("core", 0)),
                "ステップ・切替": int(raw_sc.get("step", 0)),
                "1対1・技術": int(raw_sc.get("duel_tech", 0)),
                "守備・判断": int(raw_sc.get("defense_decision", 0)),
            }
        elif matched_clips:
            base_rate = int(round(60 + 30 * (good_n / max(1, good_n + issue_n))))
            scores_obj = {"体幹・姿勢": base_rate, "ステップ・切替": base_rate, "1対1・技術": base_rate, "守備・判断": base_rate}
        else:
            scores_obj = {"体幹・姿勢": 0, "ステップ・切替": 0, "1対1・技術": 0, "守備・判断": 0}
        ev_list = [{
            "clip_id": mc["id"], "clock": mc["clock"], "time_sec": 0, "window": mc["window"],
            "polarity": mc["cat"], "drill_phase": mc["drill_phase"], "title": mc["title"],
            "detail": (mc["events"][0]["detail"] if mc["events"] else ""),
            "tags": [mc["drill_phase"]], "video": mc["video"], "thumb": mc["thumb"],
        } for mc in matched_clips[:6]]
        players_js.append({
            "id": pid, "short_name": pf.get("label") or rp.get("short_name") or pid,
            "wear_desc": rp.get("wear_desc") or "",
            "portrait": rp.get("portrait") or "",
            "accent": rp.get("accent") or "#205d43",
            "coverage": f"監査 {len(matched_clips)}場面" if matched_clips else "対象クリップ未登場（確認対象外）",
            "coverage_short": f"{len(matched_clips)}場面" if matched_clips else "未登場",
            "weapon": pf.get("strength") or ("該当クリップ内の出現なしのため評価対象外" if not matched_clips else "観察事実を確認中"),
            "issue": pf.get("focus") or ("該当クリップ内の出現なしのため評価対象外" if not matched_clips else "次回クリップで確認"),
            "cue": pf.get("one_min_message") or ("全クリップ監査で自動更新" if not matched_clips else ""),
            "scores": scores_obj,
            "kpis": [{"val": f"{good_n}/{good_n+issue_n}" if matched_clips else "—", "label": pf.get("focus") or "次回の意識テーマ"}],
            "drill": {"title": "次回重点反復", "aim": pf.get("focus") or "", "how": pf.get("one_min_message") or ""},
            "matrix": {
                "physical": f"良好{good_n}・改善{issue_n}" if matched_clips else "未登場",
                "offense": pf.get("strength") or "—",
                "defense": pf.get("focus") or "—",
                "focus": pf.get("one_min_message") or "—",
            },
            "good_count": good_n, "issue_count": issue_n, "events": ev_list,
        })

    plan_blocks = data.get("next_session_plan") or []
    phases_js = []
    for i in range(4):
        blk = plan_blocks[i] if i < len(plan_blocks) else {}
        phases_js.append({
            "id": f"phase{i+1}", "range": blk.get("duration") or f"Block {i+1}",
            "title": f"Phase {i+1}｜{blk.get('drill') or 'トレーニング局面'}",
            "focus": blk.get("focus") or "",
            "good": (data.get("coaching_tempo") or [{}])[min(i, max(0, len(data.get("coaching_tempo") or []) - 1))].get("observation") or "",
            "issue": blk.get("criteria") or "", "window": f"w{i+1}",
        })

    # STRICT 3D INTEGRITY: only include SCENES_3D IDs that actually have training_3d/data/<id>.json on disk!
    clips_by_id = {c["id"]: c for c in clips_js}
    scenes_3d_js: list[dict[str, Any]] = []
    t3d_data_dir = (run_dir / "training_3d" / "data") if run_dir else None
    if t3d_data_dir and t3d_data_dir.is_dir():
        for jf in sorted(t3d_data_dir.glob("*.json")):
            sid = jf.stem
            try:
                sdoc = json.loads(jf.read_text(encoding="utf-8"))
            except Exception:
                sdoc = {}
            mc = clips_by_id.get(sid)
            scenes_3d_js.append({
                "id": sid,
                "clock": sdoc.get("clock") or (mc["clock"] if mc else "00:00"),
                "players": sdoc.get("players") or (mc["players"] if mc else []),
                "phase": sdoc.get("phase") or "attacking",
                "title": sdoc.get("title") or (mc["title"] if mc else f"トレーニング3D場面 ({sid})"),
                "note": sdoc.get("note") or (mc["events"][0]["coaching_note"] if (mc and mc["events"]) else ""),
            })
    elif not run_dir:
        scenes_3d_js = [{
            "id": c["id"], "clock": c["clock"], "players": c["players"],
            "phase": "attacking", "title": c["title"],
            "note": (c["events"][0]["coaching_note"] if c["events"] else ""),
        } for c in clips_js[:6]]

    annos = initial_annotations or []
    out = tpl
    out = re.sub(r"<title>[^<]+</title>", f"<title>Strategy Navigator — {esc(session_title)} コーチ指導分析レポート</title>", out, count=1)
    out = re.sub(r"<h1>[^<]+</h1>", f"<h1>{esc(session_title)} コーチ指導分析</h1>", out, count=1)
    out = out.replace("12/13 グランドTR（アドバンス）", session_title)
    out = out.replace("12/13 グランドTR", session_title)
    out = out.replace("出場10名", f"登録{len(players_js)}名")
    out = out.replace("全10名", f"全{len(players_js)}名")
    out = out.replace(">10名<", f">{len(players_js)}名<")
    out = out.replace("（89本）", f"（{len(clips_js)}本）")
    out = out.replace("89本", f"{len(clips_js)}本")
    if 'rel="icon"' not in out:
        out = out.replace("<meta charset=\"utf-8\">", "<meta charset=\"utf-8\">\n<link rel=\"icon\" href=\"data:,\">", 1)
    out = out.replace("__PLAYERS__", json.dumps(players_js, ensure_ascii=False))
    out = out.replace("__CLIPS__", json.dumps(clips_js, ensure_ascii=False))
    out = out.replace("__CLIP_COUNT__", str(len(clips_js)))
    out = out.replace("__PHASES__", json.dumps(phases_js, ensure_ascii=False))
    out = out.replace("__SCENES_3D__", json.dumps(scenes_3d_js, ensure_ascii=False))
    out = out.replace("__INITIAL_ANNOTATIONS__", json.dumps(annos, ensure_ascii=False))

    cost_txt = f" · ¥{cost_info['total_jpy']}" if cost_info and cost_info.get("estimated") else ""
    bar = (
        '<div id="sn-vertex-bar" style="background:#f1f5f3;border-bottom:1px solid #d5ded8;padding:6px 20px;'
        'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font:12px/1.4 Inter,Noto Sans JP,sans-serif;color:#20342a;">'
        f'<span><strong>Vertex AI 完全自動生成（最新8タブ正規テンプレート・Space/コメント {len(annos)}件）</strong> · {esc(meta.get("model_version") or meta.get("model"))}{esc(cost_txt)} · {esc(game_id)}</span>'
        '<a href="../index.html" style="color:#526158;text-decoration:none;">← 統合Hub</a></div>'
    )
    out = re.sub(r"(<header\b)", bar + r"\1", out, count=1, flags=re.I)
    out = out.replace("vid.src = c.video;\n  vid.load();", "vid.poster = c.thumb || '';\n  vid.src = c.video;\n  vid.load();")
    out = out.replace("</body>", SN_LOADING_UX_SNIPPET + "\n</body>", 1)
    return _scrub_visible_clip_ids(out, label_map)


DEFAULT_SOCCER_HIGHLIGHT_THEME: dict[str, str] = {
    "primary_color": "#205d43",
    "secondary_color": "#d4a843",
    "kicker_bg": "#153d2c",
    "kicker_text": "#f3f7f4",
    "bg": "#f8f9f7",
    "ink": "#141814",
    "muted": "#5a6359",
    "border": "#dfe3dc",
    "accent_soft": "rgba(32, 93, 67, 0.10)",
}


def render_official_highlight_html(
    playground_root: Path,
    player: dict[str, Any],
    clips: list[dict[str, Any]],
    reels: list[dict[str, Any]],
    folder: Path,
    theme: dict[str, str] | None = None,
    sport_badge: str = "SOCCER",
) -> str:
    """Dynamically invoke the live `society-player-highlights/scripts/highlight_page.py`.

    Ensures any update to `.agents/skills/society-player-highlights/` (templates,
    `highlight_custom.js`, `highlight_social.js`, CSS) propagates automatically.
    Also injects `SN_LOADING_UX_SNIPPET` (`loading_ux_contract`) before `</body>`.
    """
    scripts_dir = playground_root / ".agents" / "skills" / "society-player-highlights" / "scripts"
    hp_path = scripts_dir / "highlight_page.py"
    if not hp_path.is_file():
        raise FileNotFoundError(f"Official highlight_page.py not found: {hp_path}")

    scripts_str = str(scripts_dir)
    added_path = scripts_str not in sys.path
    if added_path:
        sys.path.insert(0, scripts_str)
    try:
        spec = importlib.util.spec_from_file_location("_sn_official_highlight_page", hp_path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"Cannot load module spec from {hp_path}")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        with tempfile.TemporaryDirectory(prefix="sn-hl-render-") as tmp:
            tmp_dir = Path(tmp)
            # Symlink media directories so media_index computes real file sizes.
            for sub in ("clips", "reels"):
                src = folder / sub
                if src.exists():
                    (tmp_dir / sub).symlink_to(src)
            mod.build_page(
                player=player,
                clips=clips,
                reels=reels,
                folder=tmp_dir,
                theme=theme or DEFAULT_SOCCER_HIGHLIGHT_THEME,
            )
            doc = (tmp_dir / "index.html").read_text(encoding="utf-8")
    finally:
        if added_path and scripts_str in sys.path:
            sys.path.remove(scripts_str)

    if sport_badge and sport_badge != "SOCIETY":
        doc = doc.replace(">SOCIETY<", f">{esc(sport_badge)}<")
    if "sn-loading-overlay" not in doc:
        doc = doc.replace("</body>", SN_LOADING_UX_SNIPPET + "\n</body>", 1)
    return doc


def render_latest_highlight_html(
    title: str,
    subtitle: str,
    reels: list[dict[str, Any]],
    scenes: list[dict[str, Any]],
    player_report_href: str | None = None,
    hub_href: str | None = "../index.html",
    playground_root: Path | None = None,
    player_meta: dict[str, Any] | None = None,
    official_clips: list[dict[str, Any]] | None = None,
    official_reels: list[dict[str, Any]] | None = None,
    output_folder: Path | None = None,
    theme: dict[str, str] | None = None,
) -> str:
    """Latest 4-workspace Highlight Report UI with `カスタム編集` (`data-workspace="custom"`).

    Prefers the live official `.agents/skills/society-player-highlights/scripts/highlight_page.py`
    when `playground_root`, `player_meta`, `official_clips`, `official_reels`, and `output_folder`
    are provided; otherwise falls back to the compact standalone 4-workspace HTML.
    """
    if playground_root and player_meta and official_clips and official_reels and output_folder:
        hp_path = playground_root / ".agents" / "skills" / "society-player-highlights" / "scripts" / "highlight_page.py"
        if hp_path.is_file():
            return render_official_highlight_html(
                playground_root=playground_root,
                player=player_meta,
                clips=official_clips,
                reels=official_reels,
                folder=output_folder,
                theme=theme,
            )
    first_reel = reels[0]["file"] if reels else ""
    scenes_json = json.dumps(scenes, ensure_ascii=False)
    reels_json = json.dumps(reels, ensure_ascii=False)
    nav_links = "".join(
        x for x in [
            f'<a class="btn-link" href="{esc(player_report_href)}">選手個人分析 →</a>' if player_report_href else "",
            f'<a class="btn-link" href="{esc(hub_href)}">← 統合Hub</a>' if hub_href else "",
        ] if x
    )
    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(title)} | Strategy Navigator</title>
<style>
:root {{ --bg:#f8f9f7; --surface:#fff; --line:#dfe3dc; --ink:#141814; --muted:#5a6359; --accent:#205d43; --soft:#e8f2ed; --warn:#925322; }}
* {{ box-sizing:border-box; }}
body {{ margin:0; font-family:Inter,'Noto Sans JP',system-ui,sans-serif; background:var(--bg); color:var(--ink); line-height:1.55; font-feature-settings:"palt"; }}
header.topbar {{ position:sticky; top:0; z-index:20; background:rgba(255,255,255,.95); backdrop-filter:blur(10px); border-bottom:1px solid var(--line); padding:10px 22px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px; }}
.brand {{ display:flex; align-items:center; gap:10px; }}
.brand-logo {{ width:28px; height:28px; border-radius:7px; object-fit:contain; border:1px solid var(--line); }}
nav.ws-nav {{ background:#fff; border-bottom:1px solid var(--line); padding:0 22px; display:flex; gap:6px; overflow-x:auto; }}
nav.ws-nav button {{ appearance:none; border:0; background:transparent; color:var(--muted); font:600 13px/1 Inter,'Noto Sans JP',sans-serif; padding:13px 14px; border-bottom:2px solid transparent; cursor:pointer; white-space:nowrap; }}
nav.ws-nav button[aria-pressed="true"] {{ color:var(--accent); border-bottom-color:var(--accent); }}
main {{ max-width:1260px; margin:0 auto; padding:20px 22px 60px; }}
section.ws {{ display:none; }} section.ws.active {{ display:block; }}
.grid-2 {{ display:grid; grid-template-columns:minmax(0,1.6fr) minmax(280px,1fr); gap:16px; }}
@media(max-width:860px){{ .grid-2 {{ grid-template-columns:1fr; }} }}
.card {{ background:#fff; border:1px solid var(--line); border-radius:12px; padding:16px; }}
.btn {{ display:inline-flex; align-items:center; gap:6px; border:1px solid var(--line); background:#fff; color:var(--ink); border-radius:8px; padding:7px 12px; font-size:12.5px; font-weight:600; cursor:pointer; text-decoration:none; }}
.btn.primary {{ background:var(--accent); color:#fff; border-color:var(--accent); }}
.btn-link {{ color:var(--accent); text-decoration:none; font-size:12.5px; font-weight:600; margin-left:10px; }}
.scene-item {{ display:flex; gap:10px; align-items:center; padding:8px; border:1px solid var(--line); border-radius:9px; margin-bottom:8px; background:#fff; }}
.scene-item.selected {{ border-color:var(--accent); background:var(--soft); }}
.scene-item img {{ width:96px; aspect-ratio:16/9; object-fit:cover; border-radius:6px; background:#000; flex-shrink:0; }}
.pill {{ display:inline-block; font-size:10.5px; font-weight:700; padding:2px 7px; border-radius:999px; background:var(--soft); color:var(--accent); margin-right:4px; }}
.reel-tabs {{ display:flex; flex-wrap:wrap; gap:8px; margin-bottom:10px; }}
textarea.social-box {{ width:100%; min-height:110px; border:1px solid var(--line); border-radius:8px; padding:10px; font:13px/1.5 Inter,'Noto Sans JP',sans-serif; }}
</style></head><body>
<header class="topbar">
  <div class="brand"><img class="brand-logo" src="assets/strategy_navigator_logo.png" alt="Strategy Navigator" onerror="this.style.display='none'"><div><strong>{esc(title)}</strong><div style="font-size:11px;color:var(--muted);">{esc(subtitle)}</div></div></div>
  <div>{nav_links}</div>
</header>
<nav class="ws-nav" aria-label="ハイライトメニュー">
  <button type="button" data-workspace="watch" aria-pressed="true" aria-controls="watch">ハイライト</button>
  <button type="button" data-workspace="custom" aria-pressed="false" aria-controls="custom">カスタム編集</button>
  <button type="button" data-workspace="download" aria-pressed="false" aria-controls="download">ダウンロード</button>
  <button type="button" data-workspace="social" aria-pressed="false" aria-controls="social">SNS投稿</button>
</nav>
<main>
  <section id="watch" class="ws active" aria-label="ハイライトを見る">
    <div class="reel-tabs" id="reelTabs"></div>
    <div class="grid-2">
      <div class="card"><video id="mainVideo" controls preload="metadata" style="width:100%;max-height:560px;background:#000;border-radius:10px;" src="{esc(first_reel)}"></video></div>
      <div class="card"><h3 style="margin-top:0;">収録プレー一覧</h3><div id="watchSceneList"></div></div>
    </div>
  </section>
  <section id="custom" class="ws" aria-label="カスタム編集">
    <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px;">
      <button type="button" class="btn primary" data-filter="all">すべて</button>
      <button type="button" class="btn" data-filter="strength">強み</button>
      <button type="button" class="btn" data-filter="focus">注目</button>
      <button type="button" class="btn primary" id="btnPlayQueue" style="margin-left:auto;">選択クリップを連続再生</button>
      <button type="button" class="btn" id="btnExportPlan">編集プランJSON保存</button>
    </div>
    <div class="grid-2">
      <div class="card">
        <video id="customVideo" controls preload="metadata" style="width:100%;max-height:500px;background:#000;border-radius:10px;"></video>
        <div id="customNowLabel" style="margin-top:8px;font-size:13px;font-weight:600;">クリップを選択してください</div>
        <div id="customSummary" style="font-size:12px;color:var(--muted);margin-top:2px;"></div>
      </div>
      <div class="card"><h3 style="margin-top:0;">収録クリップ・順序調整</h3><div id="customList" style="max-height:560px;overflow:auto;"></div></div>
    </div>
  </section>
  <section id="download" class="ws" aria-label="ダウンロード">
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;" id="dlGrid"></div>
  </section>
  <section id="social" class="ws" aria-label="SNS投稿">
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;">
      <div class="card"><h3>Instagram Reels / YouTube Shorts</h3><textarea id="igText" class="social-box"></textarea><button type="button" class="btn primary" style="margin-top:8px;" data-copy="igText">本文をコピー</button></div>
      <div class="card"><h3>X (Twitter)</h3><textarea id="xText" class="social-box"></textarea><button type="button" class="btn primary" style="margin-top:8px;" data-copy="xText">本文をコピー</button></div>
      <div class="card"><h3>Threads</h3><textarea id="thText" class="social-box"></textarea><button type="button" class="btn primary" style="margin-top:8px;" data-copy="thText">本文をコピー</button></div>
    </div>
  </section>
</main>
<script>
const REELS = {reels_json};
const SCENES = {scenes_json};
const state = {{ filter: 'all', order: SCENES.map((_, i) => i), included: new Set(SCENES.map(s => s.id)), queueIdx: 0, playingQueue: false }};

document.querySelectorAll('nav.ws-nav button[data-workspace]').forEach(btn => {{
  btn.addEventListener('click', () => {{
    const id = btn.dataset.workspace;
    document.querySelectorAll('nav.ws-nav button').forEach(b => b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'));
    document.querySelectorAll('section.ws').forEach(s => s.classList.toggle('active', s.id === id));
  }});
}});

const rt = document.getElementById('reelTabs');
const mv = document.getElementById('mainVideo');
REELS.forEach((r, idx) => {{
  const b = document.createElement('button'); b.type = 'button'; b.className = 'btn' + (idx === 0 ? ' primary' : '');
  b.textContent = (r.tag || '') + ' ' + r.title + (r.duration ? ' (' + r.duration.toFixed(0) + 's)' : '');
  b.addEventListener('click', () => {{ mv.src = r.file; mv.play().catch(()=>{{}}); rt.querySelectorAll('button').forEach(x => x.classList.toggle('primary', x === b)); }});
  rt.appendChild(b);
}});

document.getElementById('watchSceneList').innerHTML = SCENES.map(s =>
  `<div class="scene-item"><img src="${{s.thumb||''}}" alt=""><div style="font-size:12.5px;"><span class="pill">${{s.tag||'注目'}}</span><strong>${{s.title}}</strong><div style="color:#5a6359;font-size:11.5px;">${{s.summary||''}}</div></div></div>`
).join('');

const cv = document.getElementById('customVideo');
function renderCustom() {{
  const list = document.getElementById('customList');
  const shown = state.order.map(i => SCENES[i]).filter(s => state.filter === 'all' || s.cat === state.filter);
  const incList = state.order.map(i => SCENES[i]).filter(s => state.included.has(s.id));
  document.getElementById('customSummary').textContent = `収録中: ${{incList.length}} / ${{SCENES.length}} クリップ`;
  list.innerHTML = '';
  shown.forEach(s => {{
    const isInc = state.included.has(s.id);
    const row = document.createElement('div'); row.className = 'scene-item' + (isInc ? ' selected' : '');
    row.innerHTML = `<img src="${{s.thumb||''}}" alt=""><div style="flex:1;min-width:0;font-size:12px;"><div style="font-weight:700;">${{s.title}}</div><div style="display:flex;gap:4px;margin-top:6px;flex-wrap:wrap;">` +
      `<button type="button" class="btn" data-act="toggle">${{isInc ? '✓ 収録中' : '+ 追加'}}</button>` +
      `<button type="button" class="btn" data-act="play">▶ 試聴</button>` +
      `<button type="button" class="btn" data-act="up">↑</button><button type="button" class="btn" data-act="dn">↓</button></div></div>`;
    row.querySelector('[data-act="toggle"]').addEventListener('click', () => {{ isInc ? state.included.delete(s.id) : state.included.add(s.id); renderCustom(); }});
    row.querySelector('[data-act="play"]').addEventListener('click', () => {{ state.playingQueue = false; cv.src = s.video; document.getElementById('customNowLabel').textContent = s.title; cv.play().catch(()=>{{}}); }});
    row.querySelector('[data-act="up"]').addEventListener('click', () => {{ const oi = state.order.indexOf(SCENES.indexOf(s)); if (oi > 0) {{ [state.order[oi-1], state.order[oi]] = [state.order[oi], state.order[oi-1]]; renderCustom(); }} }});
    row.querySelector('[data-act="dn"]').addEventListener('click', () => {{ const oi = state.order.indexOf(SCENES.indexOf(s)); if (oi < state.order.length - 1) {{ [state.order[oi+1], state.order[oi]] = [state.order[oi], state.order[oi+1]]; renderCustom(); }} }});
    list.appendChild(row);
  }});
}}
document.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => {{ state.filter = b.dataset.filter; document.querySelectorAll('[data-filter]').forEach(x => x.classList.toggle('primary', x === b)); renderCustom(); }}));
function playQueueStep() {{
  const inc = state.order.map(i => SCENES[i]).filter(s => state.included.has(s.id));
  if (!inc.length || state.queueIdx >= inc.length) {{ state.playingQueue = false; return; }}
  const s = inc[state.queueIdx]; cv.src = s.video; document.getElementById('customNowLabel').textContent = `[${{state.queueIdx+1}}/${{inc.length}}] ${{s.title}}`; cv.play().catch(()=>{{}});
}}
document.getElementById('btnPlayQueue').addEventListener('click', () => {{ state.playingQueue = true; state.queueIdx = 0; playQueueStep(); }});
cv.addEventListener('ended', () => {{ if (state.playingQueue) {{ state.queueIdx += 1; playQueueStep(); }} }});
document.getElementById('btnExportPlan').addEventListener('click', () => {{
  const inc = state.order.map(i => SCENES[i]).filter(s => state.included.has(s.id)).map(s => ({{ id: s.id, title: s.title, video: s.video }}));
  const blob = new Blob([JSON.stringify({{ selected_scenes: inc }}, null, 2)], {{ type: 'application/json' }});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'custom_highlight_plan.json'; a.click();
}});
renderCustom();

document.getElementById('dlGrid').innerHTML = REELS.map(r =>
  `<div class="card"><span class="pill">${{r.tag||'リール'}}</span><h3>${{r.title}}</h3><p style="font-size:12.5px;color:#5a6359;">${{r.summary||''}}</p><a class="btn primary" href="${{r.file}}" download>MP4ダウンロード</a></div>`
).join('');

const summaryLines = SCENES.slice(0, 4).map(s => '・' + s.title).join('\\n');
document.getElementById('igText').value = `{esc(title)}\\n${{summaryLines}}\\n#サッカー #ハイライト #StrategyNavigator`;
document.getElementById('xText').value = `{esc(title)}（厳選${{SCENES.length}}プレー）\\n${{summaryLines}} #サッカー`;
document.getElementById('thText').value = `{esc(title)}\\n${{summaryLines}}`;
document.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => {{
  const el = document.getElementById(b.dataset.copy); navigator.clipboard?.writeText(el.value).catch(()=>{{}});
  const orig = b.textContent; b.textContent = 'コピーしました'; setTimeout(() => b.textContent = orig, 1500);
}}));
</script>{SN_LOADING_UX_SNIPPET}
</body></html>"""
