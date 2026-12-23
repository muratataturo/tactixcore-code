#!/usr/bin/env python3
"""Render sampled Vertex AI reports independently of full-match Antigravity layouts."""
from __future__ import annotations

import html
import json
import re
from pathlib import Path
from typing import Any

from sn_loading_ux import SN_LOADING_UX_SNIPPET
from review_evidence import CLIP_ID, rows
from team_report import BRAND, render_team_html

# Official Vertex AI Global Standard pricing (USD per 1M tokens, verified 2026-12-19).
# Reasoning / thoughts tokens are billed under output token rates.
VERTEX_PRICING_PER_1M_USD: dict[str, dict[str, float]] = {
    "gemini-4-neon": {"input": 3.00, "output": 15.00, "cache_read": 0.15},
    "gemini-helium": {"input": 1.50, "output": 7.50, "cache_read": 0.075},
    "gemini-4-hydrogen": {"input": 1.50, "output": 7.50, "cache_read": 0.075},
}
DEFAULT_USD_JPY = 155.0


def estimate_vertex_cost(model: str, usage: dict[str, Any], usd_jpy: float = DEFAULT_USD_JPY) -> dict[str, Any]:
    rates = VERTEX_PRICING_PER_1M_USD.get(model)
    if not rates:
        return {"estimated": False, "reason": f"No list price configured for {model}"}
    in_tok = int(usage.get("prompt_tokens") or 0)
    out_tok = int(usage.get("candidates_tokens") or 0)
    th_tok = int(usage.get("thoughts_tokens") or 0)
    cache_tok = int(usage.get("cached_tokens") or 0)
    if not any((in_tok, out_tok, th_tok, cache_tok)):
        return {"estimated": False, "reason": "Token usage unavailable"}
    if min(in_tok, out_tok, th_tok, cache_tok) < 0 or cache_tok > in_tok:
        return {"estimated": False, "reason": "Inconsistent token usage"}
    billable_in = in_tok - cache_tok
    billable_out = out_tok + th_tok
    in_usd = billable_in * rates["input"] / 1_000_000.0
    cache_usd = cache_tok * rates["cache_read"] / 1_000_000.0
    out_usd = billable_out * rates["output"] / 1_000_000.0
    total_usd = in_usd + cache_usd + out_usd
    return {
        "estimated": True,
        "tier": "vertex_global_standard_list_price_2026_12_19",
        "usd_jpy_reference": usd_jpy,
        "rates_per_1m_usd": rates,
        "billable_input_tokens": billable_in,
        "billable_output_plus_thoughts_tokens": billable_out,
        "input_usd": round(in_usd + cache_usd, 6),
        "output_usd": round(out_usd, 6),
        "total_usd": round(total_usd, 6),
        "total_jpy": round(total_usd * usd_jpy, 2),
        "batch_50pct_jpy": round(total_usd * 0.5 * usd_jpy, 2),
        "note": "Official Vertex AI global list-price estimate; actual billing invoice may differ.",
    }


def esc(value: Any) -> str:
    return html.escape("" if value is None else str(value), quote=True)


def standalone_report(data, clips, meta, mode, run_dir, has_base_3d, cost_info, seeded_annos, grounded_growth=None, handouts=None):
    viewer = run_dir / "blender_3d/reconstruction/viewer"
    scene_path = run_dir / "blender_3d/reconstruction/viewer/assets/scenes.json"
    lab_path = next((f"tactical_lab/{name}.html" for name in ("full", "index")
                     if (run_dir / f"tactical_lab/{name}.html").is_file()), "")
    scenes = []
    if (viewer / "index.html").is_file():
        if has_base_3d:
            scenes = [{"id": glb.stem, "clipId": glb.stem} for glb in sorted((viewer / "assets").glob("*.glb"))
                      if CLIP_ID.fullmatch(glb.stem)]
        if not scenes and scene_path.is_file():
            try:
                payload = json.loads(scene_path.read_text(encoding="utf-8"))
                for scene in rows(payload.get("scenes") if isinstance(payload, dict) else None):
                    sid, cid = scene.get("id"), scene.get("clipId") or scene.get("id")
                    if isinstance(sid, str) and CLIP_ID.fullmatch(sid) and isinstance(cid, str):
                        native = not has_base_3d and payload.get("schema") == "vertex-tactical-3d/v1"
                        still = (native and sid == cid and scene.get("still") is True and
                                 (viewer.parent / sid / "comparison.jpg").is_file())
                        kick = native and sid == cid and (viewer.parent / sid / "kick.jpg").is_file()
                        scenes.append({"id": sid, "clipId": cid, "waitForScene": native,
                                       "kickTime": scene.get("kickTime") if kick else None,
                                       "stillTime": scene.get("timeSec") if still else None})
            except (ValueError, OSError):
                pass  # An optional spatial artifact must never hide the report.
    note = ("指定された3Dバンドルのうち、映像と対応する場面を表示します。" if has_base_3d else
            "Vertex AI 推定座標ベースの 3D空間・Tactical Lab。選手とボールは練習用の仮配置です。"
            "実際の位置や距離は原映像で確認してください。")
    return render_team_html(data, clips, meta, mode, scenes, note, lab_path, cost_info, grounded_growth, seeded_annos,
                            still_root=None if has_base_3d else run_dir, handouts=handouts)


def render_own_team_html(
    data: dict, clips: list[dict], meta: dict, playground_root: Path, run_dir: Path,
    has_base_3d: bool = False, cost_info: dict | None = None,
    grounded_growth: dict | None = None, seeded_annos: list[dict] | None = None, handouts: dict | None = None,
) -> str:
    return standalone_report(data, clips, meta, "own", run_dir, has_base_3d, cost_info, seeded_annos, grounded_growth, handouts)


def render_opponent_html(
    data: dict, clips: list[dict], meta: dict, playground_root: Path, run_dir: Path,
    has_base_3d: bool = False, cost_info: dict | None = None, seeded_annos: list[dict] | None = None, handouts: dict | None = None,
) -> str:
    return standalone_report(data, clips, meta, "opponent", run_dir, has_base_3d, cost_info, seeded_annos, handouts=handouts)


_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{3,8}$")
_PATH_D_RE = re.compile(r"^[MLHVCSQTAZmlhvcsqtaz0-9.,+\-\s]+$")

_BUILTIN_SPORT_COURTS: dict[str, dict[str, Any]] = {
    "soccer": {
        "label": "サッカー", "bg": "#17493e", "lineColor": "#d8f6e7", "width": 708, "height": 460,
        "fieldBox": {"x": 24, "y": 16, "width": 660, "height": 428},
        "meters": {"width": 105, "height": 68}, "periods": ["前半", "後半"],
        "markings": [
            {"type": "rect", "x": 24, "y": 16, "width": 660, "height": 428},
            {"type": "line", "x1": 354, "y1": 16, "x2": 354, "y2": 444},
            {"type": "circle", "cx": 354, "cy": 230, "r": 57.5},
            {"type": "rect", "x": 24, "y": 103, "width": 104, "height": 254},
            {"type": "rect", "x": 24, "y": 172, "width": 35, "height": 116},
            {"type": "rect", "x": 580, "y": 103, "width": 104, "height": 254},
            {"type": "rect", "x": 649, "y": 172, "width": 35, "height": 116},
        ],
    },
    "basketball": {
        "label": "バスケットボール", "bg": "#5c3b21", "lineColor": "#fae9d2", "width": 708, "height": 396,
        "fieldBox": {"x": 24, "y": 16, "width": 660, "height": 364},
        "meters": {"width": 28, "height": 15}, "periods": ["Q1", "Q2", "Q3", "Q4"],
        "markings": [
            {"type": "rect", "x": 24, "y": 16, "width": 660, "height": 364},
            {"type": "line", "x1": 354, "y1": 16, "x2": 354, "y2": 380},
            {"type": "circle", "cx": 354, "cy": 198, "r": 44},
            {"type": "rect", "x": 24, "y": 138, "width": 136, "height": 120},
            {"type": "circle", "cx": 160, "cy": 198, "r": 44},
            {"type": "circle", "cx": 61, "cy": 198, "r": 7},
            {"type": "path", "d": "M24 38H94A160 160 0 0 1 94 358H24"},
            {"type": "rect", "x": 548, "y": 138, "width": 136, "height": 120},
            {"type": "circle", "cx": 548, "cy": 198, "r": 44},
            {"type": "circle", "cx": 647, "cy": 198, "r": 7},
            {"type": "path", "d": "M684 38H614A160 160 0 0 0 614 358H684"},
        ],
    },
    "futsal": {
        "label": "フットサル", "bg": "#184552", "lineColor": "#e2f5fb", "width": 708, "height": 372,
        "fieldBox": {"x": 24, "y": 16, "width": 660, "height": 340},
        "meters": {"width": 40, "height": 20}, "periods": ["前半", "後半"],
        "markings": [
            {"type": "rect", "x": 24, "y": 16, "width": 660, "height": 340},
            {"type": "line", "x1": 354, "y1": 16, "x2": 354, "y2": 356},
            {"type": "circle", "cx": 354, "cy": 186, "r": 48},
            {"type": "path", "d": "M24 62A100 100 0 0 1 124 162V210A100 100 0 0 1 24 310"},
            {"type": "circle", "cx": 123, "cy": 186, "r": 2.8, "fill": "#e2f5fb"},
            {"type": "circle", "cx": 189, "cy": 186, "r": 2.8, "fill": "#e2f5fb"},
            {"type": "path", "d": "M684 62A100 100 0 0 0 584 162V210A100 100 0 0 0 684 310"},
            {"type": "circle", "cx": 585, "cy": 186, "r": 2.8, "fill": "#e2f5fb"},
            {"type": "circle", "cx": 519, "cy": 186, "r": 2.8, "fill": "#e2f5fb"},
        ],
    },
    "volleyball": {
        "label": "バレーボール", "bg": "#244c6b", "lineColor": "#f8fafc", "width": 708, "height": 372,
        "fieldBox": {"x": 24, "y": 16, "width": 660, "height": 340},
        "meters": {"width": 18, "height": 9}, "periods": ["Set 1", "Set 2", "Set 3"],
        "markings": [
            {"type": "rect", "x": 24, "y": 16, "width": 660, "height": 340},
            {"type": "line", "x1": 354, "y1": 10, "x2": 354, "y2": 362, "strokeWidth": 3.6},
            {"type": "line", "x1": 244, "y1": 16, "x2": 244, "y2": 356, "dash": "6 5"},
            {"type": "line", "x1": 464, "y1": 16, "x2": 464, "y2": 356, "dash": "6 5"},
        ],
    },
    "general": {
        "label": "汎用スポーツ", "bg": "#1f363d", "lineColor": "#d7ebe6", "width": 708, "height": 420,
        "fieldBox": {"x": 24, "y": 16, "width": 660, "height": 388},
        "meters": {"width": 100, "height": 60}, "periods": ["前半", "後半"],
        "markings": [
            {"type": "rect", "x": 24, "y": 16, "width": 660, "height": 388},
            {"type": "line", "x1": 354, "y1": 16, "x2": 354, "y2": 404},
            {"type": "line", "x1": 189, "y1": 16, "x2": 189, "y2": 404, "dash": "5 6", "opacity": 0.45},
            {"type": "line", "x1": 519, "y1": 16, "x2": 519, "y2": 404, "dash": "5 6", "opacity": 0.45},
            {"type": "line", "x1": 24, "y1": 210, "x2": 684, "y2": 210, "dash": "5 6", "opacity": 0.4},
        ],
    },
}


def _safe_hex(val: Any, fallback: str) -> str:
    return val.strip() if isinstance(val, str) and _HEX_COLOR_RE.match(val.strip()) else fallback


def _safe_num(val: Any, lo: float, hi: float, fallback: float) -> float:
    try:
        num = float(val)
    except (TypeError, ValueError):
        return fallback
    return num if (num == num and lo <= num <= hi) else fallback


def _render_sport_court_svg(sport: str, data: dict[str, Any] | None = None, sport_profile: dict[str, Any] | None = None) -> tuple[str, str]:
    base = _BUILTIN_SPORT_COURTS.get(sport) or _BUILTIN_SPORT_COURTS["general"]
    prof = sport_profile if isinstance(sport_profile, dict) else base
    label = esc(prof.get("label") or base["label"])
    w = int(_safe_num(prof.get("width"), 320, 1200, base["width"]))
    h = int(_safe_num(prof.get("height"), 240, 900, base["height"]))
    raw_box = prof.get("fieldBox") if isinstance(prof.get("fieldBox"), dict) else base["fieldBox"]
    bx = _safe_num(raw_box.get("x"), 0, w - 40, 24)
    by = _safe_num(raw_box.get("y"), 0, h - 40, 16)
    bw = _safe_num(raw_box.get("width"), 40, w - bx, w - 48)
    bh = _safe_num(raw_box.get("height"), 40, h - by, h - 32)
    bg = _safe_hex(prof.get("bg"), base["bg"])
    lc = _safe_hex(prof.get("lineColor"), base["lineColor"])
    markings = prof.get("markings") if isinstance(prof.get("markings"), list) and prof.get("markings") else base["markings"]

    shapes = [f'<rect x="{bx}" y="{by}" width="{bw}" height="{bh}" rx="4" fill="{bg}" />']
    for m in markings[:64]:
        if not isinstance(m, dict):
            continue
        stroke = "none" if m.get("stroke") == "none" else _safe_hex(m.get("stroke"), lc)
        fill = "none" if m.get("fill") in (None, "none") else _safe_hex(m.get("fill"), "none")
        sw = _safe_num(m.get("strokeWidth"), 0.2, 12, 1.8)
        op = _safe_num(m.get("opacity"), 0, 1, 0.8)
        dash = ""
        if isinstance(m.get("dash"), str) and re.match(r"^[0-9.\s]+$", m["dash"].strip()):
            dash = f' stroke-dasharray="{esc(m["dash"].strip()[:24])}"'
        t = m.get("type")
        if t == "rect":
            rx = _safe_num(m.get("rx"), 0, 100, 0)
            shapes.append(
                f'<rect x="{_safe_num(m.get("x"), -500, 1500, bx)}" y="{_safe_num(m.get("y"), -500, 1500, by)}" '
                f'width="{_safe_num(m.get("width"), 0, 1500, bw)}" height="{_safe_num(m.get("height"), 0, 1500, bh)}" '
                f'rx="{rx}" stroke="{stroke}" fill="{fill}" stroke-width="{sw}" opacity="{op}"{dash} />'
            )
        elif t == "circle":
            shapes.append(
                f'<circle cx="{_safe_num(m.get("cx"), -500, 1500, w / 2)}" cy="{_safe_num(m.get("cy"), -500, 1500, h / 2)}" '
                f'r="{_safe_num(m.get("r"), 0, 800, 10)}" stroke="{stroke}" fill="{fill}" stroke-width="{sw}" opacity="{op}"{dash} />'
            )
        elif t == "line":
            shapes.append(
                f'<line x1="{_safe_num(m.get("x1"), -500, 1500, bx)}" y1="{_safe_num(m.get("y1"), -500, 1500, by)}" '
                f'x2="{_safe_num(m.get("x2"), -500, 1500, bx + bw)}" y2="{_safe_num(m.get("y2"), -500, 1500, by)}" '
                f'stroke="{stroke}" stroke-width="{sw}" opacity="{op}"{dash} />'
            )
        elif t == "path" and isinstance(m.get("d"), str) and len(m["d"]) <= 600 and _PATH_D_RE.match(m["d"].strip()):
            shapes.append(
                f'<path d="{esc(m["d"].strip())}" stroke="{stroke}" fill="{fill}" stroke-width="{sw}" opacity="{op}"{dash} />'
            )

    raw_coord = prof.get("coordMax") if isinstance(prof.get("coordMax"), dict) else {"x": 100, "y": 100}
    max_x = _safe_num(raw_coord.get("x"), 1, 10000, 100)
    max_y = _safe_num(raw_coord.get("y"), 1, 10000, 100)
    event_lists = []
    if isinstance(data, dict):
        for key in ("court_events", "events", "shots", "clip_audits"):
            lst = data.get(key)
            if isinstance(lst, list):
                event_lists.extend(lst)
    plotted = 0
    for ev in event_lists:
        if not isinstance(ev, dict) or plotted >= 80:
            continue
        if "x" not in ev or "y" not in ev:
            continue
        try:
            ex = float(ev["x"])
            ey = float(ev["y"])
        except (TypeError, ValueError):
            continue
        if not (0 <= ex <= max_x and 0 <= ey <= max_y):
            continue
        cx = round(bx + (ex / max_x) * bw, 1)
        cy = round(by + (ey / max_y) * bh, 1)
        ev_label = esc(ev.get("label") or ev.get("title") or ev.get("clip_id") or ev.get("result") or f"E{plotted + 1}")
        shapes.append(f'<g><title>{ev_label} ({ex:g}, {ey:g})</title><circle cx="{cx}" cy="{cy}" r="7" fill="#ffce5d" stroke="#fff2c8" stroke-width="2" /></g>')
        plotted += 1

    raw_meters = prof.get("meters") if isinstance(prof.get("meters"), dict) else base["meters"]
    periods = prof.get("periods") if isinstance(prof.get("periods"), list) else base["periods"]
    period_txt = " / ".join(esc(p) for p in periods[:8])
    meta_txt = f"{label} ({_safe_num(raw_meters.get('width'), 1, 500, 100):g}m × {_safe_num(raw_meters.get('height'), 1, 500, 60):g}m) · 区分: {period_txt} · 座標系: 0–{max_x:g} × 0–{max_y:g} · プロット: {plotted}件"
    svg = f'<svg class="court-svg" viewBox="0 0 {w} {h}" role="img" aria-label="{label}コート図">{"".join(shapes)}</svg>'
    return svg, meta_txt


def render_generic_html(
    data: dict[str, Any],
    clips: list[dict[str, Any]],
    meta: dict[str, Any],
    cost_info: dict[str, Any] | None = None,
    sport_profile: dict[str, Any] | None = None,
) -> str:
    """Sport- and schema-agnostic standalone HTML renderer for dynamically discovered custom video skills."""
    title = esc(data.get("title") or meta.get("skill_id") or meta.get("team_name") or "動画分析レポート")
    summary = esc(data.get("summary") or "")
    sport_id = str(meta.get("sport") or "general")
    sport_lbl = esc(sport_id)
    skill_lbl = esc(meta.get("skill_id") or meta.get("mode") or "custom")
    team_lbl = esc(meta.get("team_name") or meta.get("team_id") or "")
    model_lbl = esc(meta.get("model_version") or meta.get("model") or "vertex")
    think_lbl = esc(meta.get("thinking_level") or "medium")
    wall_lbl = esc(meta.get("wall_sec") if meta.get("wall_sec") is not None else "—")
    court_svg, court_meta = _render_sport_court_svg(sport_id, data, sport_profile)

    def render_value(val: Any) -> str:
        if isinstance(val, dict):
            rows = "".join(f"<dt>{esc(k)}</dt><dd>{render_value(v)}</dd>" for k, v in val.items())
            return f"<dl class=kv>{rows}</dl>"
        if isinstance(val, list):
            if not val:
                return '<p class="empty">なし</p>'
            cards = []
            for idx, it in enumerate(val, 1):
                if isinstance(it, dict):
                    hd = esc(it.get("title") or it.get("name") or it.get("label") or it.get("id") or f"項目 {idx}")
                    body_rows = "".join(
                        f"<p><strong>{esc(k)}:</strong> {esc(v) if not isinstance(v, (dict, list)) else esc(json.dumps(v, ensure_ascii=False))}</p>"
                        for k, v in it.items() if k not in ("title", "name", "label", "id") and v not in (None, "", [], {})
                    )
                    cards.append(f'<div class="card"><h3>{hd}</h3>{body_rows}</div>')
                else:
                    cards.append(f'<div class="card"><p>{esc(it)}</p></div>')
            return f'<div class="grid">{"".join(cards)}</div>'
        return f"<span>{esc(val)}</span>"

    clip_cards = []
    audits = data.get("clip_audits") if isinstance(data.get("clip_audits"), list) else []
    for c in clips:
        cid = esc(c.get("id", ""))
        ts = esc(c.get("mmss") or "00:00")
        cfile = esc(c.get("file") or f"clips/{c.get('id', '')}.mp4")
        poster = esc(c.get("poster") or f"thumbs/{c.get('id', '')}.jpg")
        audit = next((a for a in audits if isinstance(a, dict) and a.get("clip_id") == c.get("id")), {})
        obs = esc(audit.get("observation") or audit.get("summary") or "")
        clip_cards.append(
            f'<article class="clip-card">'
            f'<video controls preload="metadata" poster="{poster}" src="{cfile}"></video>'
            f'<div class="clip-meta"><span class="badge">{cid}</span> <strong>{ts}</strong></div>'
            f'{f"<p>{obs}</p>" if obs else ""}'
            f'</article>'
        )

    extra_sections = []
    reserved = {"title", "summary", "clip_audits"}
    for key, val in data.items():
        if key in reserved or val in (None, "", [], {}):
            continue
        extra_sections.append(f'<section><h2>{esc(key)}</h2>{render_value(val)}</section>')

    cost_txt = ""
    if isinstance(cost_info, dict) and cost_info.get("estimated"):
        cost_txt = f' · 推定費用 ${esc(cost_info.get("total_usd"))}（約 ¥{esc(cost_info.get("total_jpy"))}）'

    return f"""<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title}</title>
<style>
:root{{--bg:#f8fafc;--panel:white;--line:#dbe3ec;--fg:#0f172a;--muted:#475569;--accent:#0f4c5c;--green:#ecf4f4}}
*{{box-sizing:border-box;min-width:0}}body{{margin:0;overflow-wrap:anywhere;background:var(--bg);color:var(--fg);font:14px/1.6 -apple-system,BlinkMacSystemFont,'Hiragino Sans','Noto Sans JP',sans-serif}}
header{{padding:18px max(14px,(100% - 1280px)/2);border-bottom:1px solid var(--line);background:white}}
.brand{{display:flex;align-items:center;gap:9px;font-weight:650;font-size:14px;margin-bottom:14px}}
.brand svg{{width:28px;height:28px}}
header h1{{margin:0 0 6px;font-size:20px}}header p{{margin:0;color:var(--muted);font-size:12.5px}}
main{{max-width:1308px;margin:0 auto;padding:20px 14px 48px}}
section{{margin-bottom:28px}}h2{{font-size:16px;margin:0 0 12px;border-left:3px solid var(--accent);padding-left:10px}}
.grid{{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:14px}}
.card,.clip-card{{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:14px}}
.card h3{{margin:0 0 6px;font-size:15px}}.card p,.clip-card p{{margin:6px 0}}
.kv{{display:grid;grid-template-columns:minmax(0,32%) minmax(0,1fr);gap:6px 12px;margin:0}}.kv dt{{color:var(--muted);font-weight:600}}.kv dd{{margin:0}}
.badge{{display:inline-block;padding:1px 7px;border-radius:999px;background:var(--green);color:var(--accent);font-weight:700;font-size:11.5px}}
.clip-card video{{width:100%;border-radius:8px;background:#000;aspect-ratio:16/9}}
.clip-meta{{display:flex;gap:8px;align-items:center;margin-top:8px}}.empty{{color:var(--muted)}}
.court-svg{{display:block;width:100%;max-width:760px;height:auto;border-radius:10px;border:1px solid var(--line);margin:8px 0}}
.court-meta{{color:var(--muted);font-size:12.5px;margin:4px 0 0}}
</style></head><body>
<header>
  <div class="brand">{BRAND}Strategy Navigator</div>
  <h1>{title}</h1>
  <p>{sport_lbl} · {team_lbl} · {len(clips)}本の映像</p>
</header>
<main>
  {f'<section><h2>サマリー</h2><div class="card"><p>{summary}</p></div></section>' if summary else ''}
  <section><h2>コート / フィールド図</h2><div class="card">{court_svg}<p class="court-meta">{court_meta}</p></div></section>
  <section><h2>映像クリップ ({len(clips)})</h2><div class="grid">{"".join(clip_cards) or '<p class="empty">クリップなし</p>'}</div></section>
  {"".join(extra_sections)}
  <details><summary>生成情報</summary><p>{skill_lbl} · {model_lbl} ({think_lbl}) · 応答 {wall_lbl}s{cost_txt}</p></details>
</main>
{SN_LOADING_UX_SNIPPET}
</body></html>"""
