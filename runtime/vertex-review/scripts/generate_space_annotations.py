#!/usr/bin/env python3
"""Generate coordinate-grounded initial_annotations.json (Space ellipses + arrows)
and composite turf-verification JPEGs from ANY arbitrary soccer clip via Vertex AI only.

Produces exact schemas for:
- player (`player-individual-analysis`: INITIAL_ANNOTATIONS with spaceCards + shapes)
- coach (`coach-training-review`: INITIAL_ANNOTATIONS with guidance + shapes)
- own / opponent (`DEFAULT_SEEDED_ANNOS` with shapes + note)
"""
from __future__ import annotations

import concurrent.futures
import json
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from google import genai
from google.genai import types
from google.oauth2.credentials import Credentials

SPACE_ANNO_SCHEMA = {
    "type": "OBJECT",
    "required": ["best_frame_idx", "best_time_sec", "note", "spaces"],
    "properties": {
        "best_frame_idx": {"type": "INTEGER"},
        "best_time_sec": {"type": "NUMBER"},
        "note": {"type": "STRING"},
        "spaces": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": [
                    "kind", "label", "color", "cx", "cy", "rx", "ry",
                    "arrow_from_x", "arrow_from_y", "arrow_to_x", "arrow_to_y",
                    "space", "share", "play",
                ],
                "properties": {
                    "kind": {"type": "STRING", "enum": ["確実なチャンス", "視界内の選択肢", "2手目・逆展開", "守備封鎖", "注目フォーム"]},
                    "label": {"type": "STRING"},
                    "color": {"type": "STRING", "enum": ["#bb99ff", "#38bdf8", "#4ade80", "#facc15", "#ef4444"]},
                    "cx": {"type": "NUMBER"},
                    "cy": {"type": "NUMBER"},
                    "rx": {"type": "NUMBER"},
                    "ry": {"type": "NUMBER"},
                    "arrow_from_x": {"type": "NUMBER"},
                    "arrow_from_y": {"type": "NUMBER"},
                    "arrow_to_x": {"type": "NUMBER"},
                    "arrow_to_y": {"type": "NUMBER"},
                    "space": {"type": "STRING"},
                    "share": {"type": "STRING"},
                    "play": {"type": "STRING"},
                },
            },
        },
    },
}


SPACE_MAX_OUTPUT_TOKENS = 16384


def _request_space_json(
    client: Any,
    model: str,
    prompt: str,
    img_bytes: bytes,
    thinking_level: str,
    max_attempts: int = 2,
) -> tuple[dict[str, Any], dict[str, int], float]:
    """Request space annotation JSON with generous output budget (thinking tokens share
    max_output_tokens) and fall back to LOW thinking on truncation or malformed JSON."""
    t0 = time.perf_counter()
    last_err: Exception | None = None
    for attempt in range(max_attempts):
        eff_level = thinking_level if attempt == 0 else "low"
        level_enum = getattr(types.ThinkingLevel, eff_level.upper())
        try:
            resp = client.models.generate_content(
                model=model,
                contents=[types.Content(role="user", parts=[
                    types.Part.from_text(text=prompt),
                    types.Part.from_bytes(data=img_bytes, mime_type="image/jpeg"),
                ])],
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    response_schema=SPACE_ANNO_SCHEMA,
                    temperature=0.2,
                    max_output_tokens=SPACE_MAX_OUTPUT_TOKENS,
                    thinking_config=types.ThinkingConfig(thinking_level=level_enum),
                ),
            )
            cand = resp.candidates[0] if getattr(resp, "candidates", None) else None
            finish = str(getattr(cand, "finish_reason", "UNKNOWN"))
            if "MAX_TOKENS" in finish:
                raise ValueError(f"Output truncated (finish_reason={finish})")
            parsed = json.loads(resp.text or "{}")
            um = getattr(resp, "usage_metadata", None)
            usage = {
                "prompt_tokens": int(getattr(um, "prompt_token_count", 0) or 0),
                "cached_tokens": int(getattr(um, "cached_content_token_count", 0) or 0),
                "candidates_tokens": int(getattr(um, "candidates_token_count", 0) or 0),
                "thoughts_tokens": int(getattr(um, "thoughts_token_count", 0) or 0),
                "total_tokens": int(getattr(um, "total_token_count", 0) or 0),
            }
            return parsed, usage, round(time.perf_counter() - t0, 2)
        except Exception as exc:
            last_err = exc
            if attempt + 1 < max_attempts:
                time.sleep(1.5)
    raise RuntimeError(f"Space annotation request failed after {max_attempts} attempts: {last_err}")


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, float(v)))


def _probe_duration(video_path: Path) -> float:
    out = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(video_path)],
        text=True,
    ).strip()
    return float(out)


def _hex_to_bgr(hex_color: str) -> tuple[int, int, int]:
    h = (hex_color or "#bb99ff").lstrip("#")
    if len(h) != 6:
        return (255, 153, 187)
    return (int(h[4:6], 16), int(h[2:4], 16), int(h[0:2], 16))


def _draw_coord_grid(frame: np.ndarray, t_sec: float, idx: int) -> np.ndarray:
    h, w = frame.shape[:2]
    out = frame.copy()
    for frac in (0.2, 0.4, 0.6, 0.8):
        x = int(round(w * frac))
        y = int(round(h * frac))
        cv2.line(out, (x, 0), (x, h), (255, 255, 0), 1, cv2.LINE_AA)
        cv2.line(out, (0, y), (w, y), (255, 255, 0), 1, cv2.LINE_AA)
        cv2.putText(out, f"{frac:.1f}", (x + 2, 16), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 255, 255), 1, cv2.LINE_AA)
        cv2.putText(out, f"{frac:.1f}", (4, y - 4), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 255, 255), 1, cv2.LINE_AA)
    label = f"#{idx}  t={t_sec:.1f}s"
    cv2.rectangle(out, (6, h - 28), (150, h - 6), (15, 20, 15), -1)
    cv2.putText(out, label, (12, h - 12), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 1, cv2.LINE_AA)
    return out


def build_gridded_strip(video_path: Path, out_jpg: Path, center_sec: float | None = None, step_sec: float = 0.5) -> list[float]:
    """Extract 6-frame 0.5s decision strip with 0.2/0.4/0.6/0.8 normalized coordinate gridlines."""
    dur = _probe_duration(video_path)
    mid = center_sec if center_sec is not None else dur * 0.42
    start = max(0.3, min(max(0.3, dur - 3.0), mid - 1.25))
    timestamps = [round(min(max(0.1, dur - 0.2), start + i * step_sec), 2) for i in range(6)]
    cap = cv2.VideoCapture(str(video_path))
    tiles: list[np.ndarray] = []
    pw, ph = 640, 360
    for i, ts in enumerate(timestamps):
        cap.set(cv2.CAP_PROP_POS_MSEC, ts * 1000.0)
        ok, frm = cap.read()
        if not ok or frm is None:
            frm = np.zeros((ph, pw, 3), dtype=np.uint8)
        tile = cv2.resize(frm, (pw, ph), interpolation=cv2.INTER_AREA)
        tiles.append(_draw_coord_grid(tile, ts, i))
    cap.release()
    # 3x2 grid for high legibility
    row1 = np.hstack(tiles[0:3])
    row2 = np.hstack(tiles[3:6])
    sheet = np.vstack([row1, row2])
    out_jpg.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out_jpg), sheet, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
    return timestamps


def render_verify_overlay(video_path: Path, time_sec: float, anno: dict[str, Any], out_jpg: Path) -> None:
    """Render semi-transparent ellipses + directional arrows directly on the real clip frame."""
    cap = cv2.VideoCapture(str(video_path))
    cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, time_sec) * 1000.0)
    ok, frm = cap.read()
    cap.release()
    if not ok or frm is None:
        return
    h, w = frm.shape[:2]
    overlay = frm.copy()
    for sh in anno.get("shapes", []):
        bgr = _hex_to_bgr(sh.get("color", "#bb99ff"))
        if sh.get("type") == "space":
            cx, cy = int(sh["cx"] * w), int(sh["cy"] * h)
            rx, ry = max(14, int(sh["rx"] * w)), max(10, int(sh["ry"] * h))
            cv2.ellipse(overlay, (cx, cy), (rx, ry), 0, 0, 360, bgr, -1, cv2.LINE_AA)
            cv2.ellipse(frm, (cx, cy), (rx, ry), 0, 0, 360, bgr, 3, cv2.LINE_AA)
            lbl = str(sh.get("label", ""))[:18]
            if lbl:
                cv2.putText(frm, lbl, (max(8, cx - rx), max(22, cy - ry - 6)), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 3, cv2.LINE_AA)
                cv2.putText(frm, lbl, (max(8, cx - rx), max(22, cy - ry - 6)), cv2.FONT_HERSHEY_SIMPLEX, 0.7, bgr, 1, cv2.LINE_AA)
        elif sh.get("type") == "arrow":
            p1 = (int(sh["x1"] * w), int(sh["y1"] * h))
            p2 = (int(sh["x2"] * w), int(sh["y2"] * h))
            cv2.arrowedLine(frm, p1, p2, (20, 20, 20), 6, cv2.LINE_AA, tipLength=0.18)
            cv2.arrowedLine(frm, p1, p2, bgr, 3, cv2.LINE_AA, tipLength=0.18)
    blended = cv2.addWeighted(overlay, 0.28, frm, 0.72, 0)
    # Re-draw crisp outlines on top
    for sh in anno.get("shapes", []):
        bgr = _hex_to_bgr(sh.get("color", "#bb99ff"))
        if sh.get("type") == "space":
            cx, cy = int(sh["cx"] * w), int(sh["cy"] * h)
            rx, ry = max(14, int(sh["rx"] * w)), max(10, int(sh["ry"] * h))
            cv2.ellipse(blended, (cx, cy), (rx, ry), 0, 0, 360, bgr, 3, cv2.LINE_AA)
        elif sh.get("type") == "arrow":
            p1 = (int(sh["x1"] * w), int(sh["y1"] * h))
            p2 = (int(sh["x2"] * w), int(sh["y2"] * h))
            cv2.arrowedLine(blended, p1, p2, bgr, 4, cv2.LINE_AA, tipLength=0.18)
    cv2.rectangle(blended, (12, 12), (290, 48), (15, 24, 18), -1)
    cv2.putText(blended, f"{anno.get('clipId','')}  t={time_sec:.1f}s (Vertex)", (20, 37), cv2.FONT_HERSHEY_SIMPLEX, 0.72, (255, 255, 255), 2, cv2.LINE_AA)
    out_jpg.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out_jpg), blended, [int(cv2.IMWRITE_JPEG_QUALITY), 88])


def generate_space_annotations(
    clips: list[dict[str, Any]],
    mode: str,
    run_dir: Path,
    project: str,
    location: str,
    account: str | None,
    model: str = "gemini-4-neon",
    thinking_level: str = "low",
    target_desc: str = "",
    concurrency: int = 4,
    max_clips: int | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Generate frame-coordinate Space ellipses + arrows + guidance cards via Vertex AI."""
    selected = clips[:max_clips] if max_clips else clips
    strips_dir = run_dir / "audit" / "space_strips"
    verify_dir = run_dir / "audit" / "space_verify"
    strips_dir.mkdir(parents=True, exist_ok=True)
    verify_dir.mkdir(parents=True, exist_ok=True)

    tok = None
    if account:
        tok = subprocess.check_output(
            ["gcloud", "auth", "print-access-token", f"--account={account}"], text=True
        ).strip()
    shared_http = types.HttpOptions(
        api_version="v1beta1", timeout=180000, retry_options=types.HttpRetryOptions(attempts=2)
    )

    def _one(clip: dict[str, Any]) -> tuple[dict[str, Any], dict[str, int], float]:
        cid = clip["id"]
        cpath = Path(clip.get("clip_path") or (run_dir / "clips" / f"{cid}.mp4"))
        if not cpath.is_file():
            raise FileNotFoundError(cpath)
        strip_jpg = strips_dir / f"{cid}_strip.jpg"
        center_sec = clip.get("touch_offset")
        if center_sec is not None:
            try:
                center_sec = float(center_sec)
            except Exception:
                center_sec = None
        timestamps = build_gridded_strip(cpath, strip_jpg, center_sec=center_sec)

        if tok:
            creds = Credentials(token=tok)
        else:
            import google.auth
            creds, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
        client = genai.Client(vertexai=True, project=project, location=location, credentials=creds, http_options=shared_http)

        ctx_label = clip.get("label") or clip.get("title") or cid
        prompt = (
            "あなたはサッカー映像の戦術・スペース分析官です。\n"
            "添付の6枚組グリッド画像（0.5秒間隔、黄色グリッド線が画像正規化座標 0.2/0.4/0.6/0.8）を精密に目視し、"
            f"モード={mode} / 対象={target_desc or 'プレー主体'} / 場面={ctx_label} の決定的瞬間（best_frame_idx: 0〜5）を1枚選んでください。\n"
            f"各フレームの時刻: {json.dumps([{'idx': i, 't': t} for i, t in enumerate(timestamps)])}\n"
            "厳守ルール:\n"
            "- **実際にピッチ（地面）上の空いている空間・狙うべきレーン・警戒すべき背後空間・選手足元**の正規化座標 (cx, cy) をグリッド線から正確に読み取ること（空・観客席・画面外 y<0.28 や y>0.92 に楕円を置かない！）。\n"
            "- 見える根拠がない場合やプレー外は spaces を空配列にする。ほかは1〜3個。各空間の楕円半径は rx ∈ [0.05, 0.13], ry ∈ [0.025, 0.055] の遠近感ある横長サイズ。\n"
            "- 矢印 (arrow_from_x, arrow_from_y) -> (arrow_to_x, arrow_to_y) はボール保持者や選手位置からそのスペースへ向かう実在方向にする。\n"
            "- label は12文字以内の自然な日本語（clip_01等の内部ID禁止）。space/share/play も実映像に即した簡潔な指導用日本語で書く。"
        )
        parsed, usage, wall = _request_space_json(
            client=client,
            model=model,
            prompt=prompt,
            img_bytes=strip_jpg.read_bytes(),
            thinking_level=thinking_level,
        )

        idx = max(0, min(len(timestamps) - 1, int(parsed.get("best_frame_idx", 2))))
        time_sec = float(timestamps[idx])
        spaces = (parsed.get("spaces") or [])[:3]
        shapes: list[dict[str, Any]] = []
        space_cards: list[dict[str, Any]] = []
        for si, sp in enumerate(spaces):
            cx = _clamp(sp.get("cx", 0.5), 0.08, 0.92)
            cy = _clamp(sp.get("cy", 0.62), 0.30, 0.88)
            rx = _clamp(sp.get("rx", 0.085), 0.045, 0.14)
            ry = _clamp(sp.get("ry", 0.038), 0.022, 0.06)
            ax1 = _clamp(sp.get("arrow_from_x", max(0.08, cx - 0.12)), 0.04, 0.96)
            ay1 = _clamp(sp.get("arrow_from_y", cy), 0.28, 0.92)
            ax2 = _clamp(sp.get("arrow_to_x", cx), 0.04, 0.96)
            ay2 = _clamp(sp.get("arrow_to_y", cy), 0.28, 0.92)
            color = sp.get("color") or ["#bb99ff", "#38bdf8", "#4ade80"][si % 3]
            lbl = str(sp.get("label") or f"空間 {si+1}")[:18]
            shapes.append({
                "type": "space", "cx": round(cx, 3), "cy": round(cy, 3),
                "rx": round(rx, 3), "ry": round(ry, 3), "color": color,
                "label": lbl, "sizeMode": "std", "cardIdx": si,
            })
            shapes.append({
                "type": "arrow", "color": color, "x1": round(ax1, 3), "y1": round(ay1, 3),
                "x2": round(ax2, 3), "y2": round(ay2, 3), "cardIdx": si,
            })
            space_cards.append({
                "spaceIdx": si,
                "kind": sp.get("kind") or "確実なチャンス",
                "label": f"{['①','②','③'][si]} {lbl}",
                "color": color,
                "space": sp.get("space") or "",
                "share": sp.get("share") or "",
                "play": sp.get("play") or "",
            })

        if mode == "player":
            anno = {
                "id": f"ai_{cid}", "clipId": cid, "clipLabel": str(ctx_label),
                "timeSec": time_sec, "isPreset": True, "note": parsed.get("note", ""),
                "spaceCards": space_cards, "shapes": shapes,
                "createdAt": f"Vertex AI ({model})",
            }
        elif mode == "coach":
            first_c = space_cards[0] if space_cards else {"space": "", "share": "", "play": ""}
            anno = {
                "id": f"preset_{cid}", "clipId": cid, "timeSec": time_sec,
                "note": parsed.get("note", ""), "isPreset": True,
                "guidance": {"space": first_c["space"], "share": first_c["share"], "play": first_c["play"]},
                "shapes": shapes,
            }
        else:
            anno = {
                "id": f"seed_{mode}_{cid}", "clipId": cid, "clipTs": clip.get("mmss", "00:00"),
                "clipTitle": str(ctx_label), "timeSec": time_sec, "spaceCards": space_cards,
                "note": parsed.get("note", ""), "shapes": shapes,
                "createdAt": f"Vertex AI ({model})",
            }

        if shapes:
            render_verify_overlay(cpath, time_sec, anno, verify_dir / f"{cid}_verify.jpg")
        return anno, usage, wall

    t_all = time.perf_counter()
    annos: list[dict[str, Any]] = []
    skipped_clips: list[dict[str, str]] = []
    tot_usage = {"prompt_tokens": 0, "cached_tokens": 0, "candidates_tokens": 0, "thoughts_tokens": 0, "total_tokens": 0}
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, concurrency)) as ex:
        fut_to_cid = {ex.submit(_one, clip): clip.get("id", "unknown") for clip in selected}
        for fut in concurrent.futures.as_completed(fut_to_cid):
            cid = fut_to_cid[fut]
            try:
                a, u, _w = fut.result()
            except Exception as exc:
                reason = type(exc).__name__
                print(f"[space-annos] skipped {cid}: {reason}", file=sys.stderr)
                skipped_clips.append({"clipId": str(cid), "error": reason})
                continue
            if a.get("shapes"):
                annos.append(a)
            for k in tot_usage:
                tot_usage[k] += u.get(k, 0)
    annos.sort(key=lambda x: x["clipId"])
    skipped_clips.sort(key=lambda x: x["clipId"])
    out_json = run_dir / "initial_annotations.json"
    out_json.write_text(json.dumps(annos, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    meta = {
        "model": model, "thinking_level": thinking_level, "count": len(annos),
        "skipped_clips": skipped_clips,
        "wall_sec": round(time.perf_counter() - t_all, 2), "usage": tot_usage,
        "output_json": str(out_json.relative_to(run_dir)), "verify_dir": str(verify_dir.relative_to(run_dir)),
    }
    return annos, meta
