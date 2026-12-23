"""Small inline pitch diagrams for match reports. No external assets or player inference."""
from __future__ import annotations

import html
import math

from generate_tactical_3d import scene_from_clip

# Conventional role legend only. Never used as a location for a shot or an individual.
ROLE_PLACES = {
    "gk": (8, 34), "lsb": (30, 8), "lcb": (23, 21), "rcb": (23, 47), "rsb": (30, 60),
    "ldm": (45, 21), "rdm": (45, 47), "omf": (68, 34), "lwg": (77, 10), "rwg": (77, 58),
    "cf": (92, 34), "cb": (23, 34), "sb": (35, 54), "mf": (52, 34), "wg": (75, 15), "fw": (89, 34),
}
GROUPS = {"センターバック": "cb", "サイドバック": "sb", "中盤": "mf", "サイド攻撃陣": "wg", "フォワード": "fw"}


def pitch(content: str, label: str, interactive: bool = False) -> str:
    role = "group" if interactive else "img"
    stripes = "".join(f'<rect x="{x}" width="7.5" height="68"/>' for x in range(0, 105, 15))
    return (
        f'<svg viewBox="-2 -2 109 72" class="pitch" role="{role}" aria-label="{html.escape(label, quote=True)}">'
        f'<g fill="#ffffff09">{stripes}</g><g class="lines"><rect width="105" height="68"/>'
        '<circle cx="52.5" cy="34" r="9.15"/><path d="M52.5 0V68 M0 13.84H16.5V54.16H0 M105 13.84H88.5V54.16H105 '
        'M0 24.84H5.5V43.16H0 M105 24.84H99.5V43.16H105 M16.5 26.69A9.15 9.15 0 0 1 16.5 41.31 '
        'M88.5 26.69A9.15 9.15 0 0 0 88.5 41.31 M0 30.34H-1.5V37.66H0 M105 30.34H106.5V37.66H105"/></g>'
        '<g fill="#dae9dc"><circle cx="11" cy="34" r=".3"/><circle cx="94" cy="34" r=".3"/>'
        f'<circle cx="52.5" cy="34" r=".3"/></g>{content}</svg>'
    )


def role_key(name: str, roles: dict) -> str:
    base = name.split("（", 1)[0].split("(", 1)[0].strip()
    return roles.get(base) or GROUPS.get(base) or base.lower()


def position_board(rows: list[dict], roles: dict) -> str:
    """A dashed connection means shared, validated citations, never an inferred pass."""
    nodes = links = chips = ""
    placed = []
    for index, row in enumerate(rows):
        role = str(row.get("position") or "")
        code = role_key(role, roles)
        if code not in ROLE_PLACES:
            continue
        x, y = ROLE_PLACES[code]
        if any(math.hypot(a-x, b-y) < 10 for a, b, _, _ in placed):
            continue  # Every record remains reachable from the accompanying selectors.
        refs = set(row.get("evidence_clip_ids") or [])
        for a, b, other, peer in placed:
            shared = [cid for cid in row.get("evidence_clip_ids", []) if cid in other]
            if not shared:
                continue
            pair = f"{peer.upper()} × {code.upper()}"
            first = html.escape(shared[0], quote=True)
            name = f"{pair}　共通の映像{len(shared)}本を確認"
            group = html.escape(" ".join(shared), quote=True)
            links += (f'<g class="role-link" role="button" tabindex="0" data-clip-id="{first}" data-group="{group}" aria-label="{name}">'
                      f'<title>{name}</title><path d="M{x} {y}L{a} {b}" stroke="transparent" stroke-width="3.4"/>'
                      f'<path d="M{x} {y}L{a} {b}" stroke="#c5f5d1" stroke-width=".38" stroke-dasharray="1.6 1"/></g>')
            chips += (f'<button class="clip-chip" title="{name}" data-clip-id="{first}" data-group="{group}">'
                      f'▶ {pair} <small>{len(shared)}本</small></button>')
        placed.append((x, y, refs, code))
        label = html.escape(role, quote=True)
        nodes += (f'<g role="button" tabindex="0" data-role-index="{index}" aria-label="{label}" '
                  f'aria-pressed="{str(index == 0).lower()}" transform="translate({x} {y})">'
                  f'<title>{label}</title><circle r="4.4"/><text y=".95">{code.upper()}</text></g>')
    if not nodes:
        return ""
    diagram = pitch(links + nodes, "ポジションの概略図。役割を選択して評価を表示", True)
    note = "　破線を選ぶと、両方の役割が参照する映像だけを確認できます。" if links else ""
    if chips:
        chips = f'<div class="role-pairs chips" aria-label="共通の映像を確認">{chips}</div>'
    return (f'<div class="board-caption"><b>ポジションの概略図</b><span>攻撃方向 →</span></div>{diagram}'
            f'<p class="meta">役割を選ぶための図です。実際の配置や人数は映像で確認してください。{note}</p>{chips}')


def pattern_diagram(clip: dict, audit: dict, annotation: dict | None) -> str:
    """Render the same projection as Tactical Lab, without synthetic tracks or ball paths."""
    if not annotation:
        return ""
    scene = scene_from_clip(clip, audit, annotation)
    if scene["source"] != "vertex_estimated":
        return ""
    content = ""
    for space in scene["zones"]:
        content += (f'<ellipse cx="{space["x"]}" cy="{space["y"]}" rx="{space["rx"]}" ry="{space["ry"]}" '
                    f'fill="{space["color"]}" fill-opacity=".34" stroke="{space["color"]}" stroke-width=".48"/>')
    for arrow in scene["arrows"]:
        a,b = arrow["x1"],arrow["y1"]
        x,y = arrow["x2"],arrow["y2"]
        color = arrow["color"]
        length = math.hypot(x-a,y-b)
        if length < .3:
            continue
        angle = math.degrees(math.atan2(y-b,x-a))
        content += (f'<path d="M{a} {b}L{x} {y}" stroke="{color}" stroke-width=".58" fill="none"/>'
                    f'<path d="M0 0L-2.7 -1.4L-2.2 0L-2.7 1.4Z" fill="{color}" transform="translate({x} {y}) rotate({angle:.2f})"/>')
    for marker in scene["tokens"]:
        if marker["team"] == "ball":
            continue
        color = "#53ceff" if marker["team"] == "own" else "#ff9279"
        content += (f'<circle cx="{marker["x"]}" cy="{marker["y"]}" r="1.52" fill="{color}" '
                    'stroke="#0f2421" stroke-width=".32"/>')
    for n, z in enumerate(scene["zones"], 1):
        x, y = z["pin"]
        content += (f'<path d="M{z["x"]} {z["y"]}L{x} {y}" stroke="{z["color"]}" stroke-width=".24" stroke-dasharray=".6 .55"/>'
                    f'<circle cx="{x}" cy="{y}" r="1.96" fill="{z["color"]}" stroke="#081c16" stroke-width=".3"/>'
                    f'<text x="{x}" y="{y+.8}" text-anchor="middle" fill="#071710" font-size="2.35" font-weight="700">{n}</text>')
    return pitch(content, "注釈から推定したスペースと動き方の案。選手は練習用の仮配置")
