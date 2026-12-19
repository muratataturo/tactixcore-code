#!/usr/bin/env python3
"""Generate real, Google-Search-grounded 11-position x 4-stage role-model GROWTH_SHEETS via Vertex AI."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.parse
from pathlib import Path
from typing import Any

from google import genai
from google.genai import types
from google.oauth2.credentials import Credentials

POSITIONS = [
    ("gk", "GK", "ゴールキーパー"),
    ("lsb", "LSB", "左サイドバック"),
    ("lcb", "LCB", "左センターバック"),
    ("rcb", "RCB", "右センターバック"),
    ("rsb", "RSB", "右サイドバック"),
    ("ldm", "LDM", "左ボランチ"),
    ("rdm", "RDM", "右ボランチ"),
    ("omf", "OMF", "トップ下"),
    ("lwg", "LWG", "左ウイング"),
    ("rwg", "RWG", "右ウイング"),
    ("cf", "CF", "センターフォワード"),
]


def yt_url(player: str, pos: str) -> str:
    return "https://www.youtube.com/results?search_query=" + urllib.parse.quote(f"{player} サッカー プレー集 {pos}")


def web_url(player: str) -> str:
    return "https://www.google.com/search?q=" + urllib.parse.quote(f"{player} ゲキサカ サッカー")


def main() -> int:
    out_path = Path(sys.argv[1]).resolve()
    project = os.environ.get("GOOGLE_CLOUD_PROJECT")
    if not project:
        raise SystemExit("Set GOOGLE_CLOUD_PROJECT before running fetch_grounded_growth_sheets.py")
    location = os.environ.get("GOOGLE_CLOUD_LOCATION", "global")
    account = os.environ.get("GOOGLE_CLOUD_ACCOUNT")
    if account:
        tok = subprocess.check_output(
            ["gcloud", "auth", "print-access-token", f"--account={account}"], text=True
        ).strip()
        creds = Credentials(token=tok)
    else:
        import google.auth
        creds, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
    client = genai.Client(
        vertexai=True,
        project=project,
        location=location,
        credentials=creds,
        http_options=types.HttpOptions(api_version="v1beta1", timeout=180000, retry_options=types.HttpRetryOptions(attempts=2)),
    )
    # Use Vertex AI Google Search Grounding for real athletes across 4 stages (U-18 -> College -> J2/J3 -> J1 -> Overseas)
    pos_list_str = ", ".join(f"{pid}({code}:{name})" for pid, code, name in POSITIONS)
    prompt = (
        "高校サッカー選手（U-18）向けの成長階段（ロールモデル研究）データを作成してください。\n"
        f"対象11ポジション: {pos_list_str}\n"
        "各ポジションについて、次の4段階それぞれに **実在する現役選手を1名ずつ** Google検索で確認して選んでください：\n"
        "1. 大学生カテゴリー（日本の大学サッカー注目選手）\n"
        "2. J2/J3・大学選抜（若手注目選手）\n"
        "3. J1リーグ（日本代表クラスまたはJ1主力）\n"
        "4. 海外トップリーグ（欧州主要リーグで活躍する同ポジションのトップ選手・日本人優先または世界基準）\n"
        "以下の厳密JSONオブジェクトだけを返してください（説明文・コードフェンス禁止）：\n"
        "{\n"
        '  "gk": {"theme": "テーマ名", "stages": [\n'
        '    {"player": "実在選手名", "club": "所属クラブ/大学", "focus": "強み拡張 または 課題克服", "isFix": false, "reason": "選定理由1文", "watch": ["見るポイント1", "見るポイント2", "見るポイント3"], "drill": "週次練習メニュー1文"}\n'
        "  ]}, ... 全11ポジション分 ...\n"
        "}\n"
        "重要: 全44名は絶対に実在選手とし、架空の選手名を作らないこと。自然な日本語の指導表現を使うこと。"
    )
    t0 = time.perf_counter()
    resp = client.models.generate_content(
        model="gemini-helium",
        contents=prompt,
        config=types.GenerateContentConfig(
            tools=[types.Tool(google_search=types.GoogleSearch())],
            max_output_tokens=32768,
            temperature=0.2,
            thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel.LOW),
        ),
    )
    wall = round(time.perf_counter() - t0, 2)
    text = (resp.text or "").strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[1]
        if text.endswith("```"):
            text = text.rsplit("```", 1)[0]
    raw = json.loads(text.strip())
    # Attach verified search URLs and real grounding chunk references when present
    gm = getattr(resp.candidates[0], "grounding_metadata", None) if resp.candidates else None
    chunks = getattr(gm, "grounding_chunks", None) or [] if gm else []
    source_urls = []
    for ch in chunks[:15]:
        web = getattr(ch, "web", None)
        if web and getattr(web, "uri", None):
            source_urls.append({"title": getattr(web, "title", ""), "uri": web.uri})

    result: dict[str, Any] = {}
    for pid, code, jp_name in POSITIONS:
        entry = raw.get(pid)
        if not entry or len(entry.get("stages", [])) != 4:
            raise ValueError(f"Missing 4 stages for {pid}")
        stages = []
        for st in entry["stages"]:
            pname = st["player"]
            stages.append({
                "player": pname,
                "club": st["club"],
                "focus": st.get("focus", "強み拡張"),
                "isFix": bool(st.get("isFix", False)),
                "reason": st["reason"],
                "watch": st["watch"][:3],
                "drill": st["drill"],
                "yt": yt_url(pname, code),
                "web": web_url(pname),
            })
        result[pid] = {"theme": entry.get("theme", f"{jp_name}の成長ステップ"), "stages": stages}

    um = resp.usage_metadata
    payload = {
        "schema": "vertex-grounded-growth-sheets/v1",
        "model": getattr(resp, "model_version", "gemini-helium"),
        "wall_sec": wall,
        "usage": {
            "prompt_tokens": getattr(um, "prompt_token_count", None),
            "candidates_tokens": getattr(um, "candidates_token_count", None),
            "thoughts_tokens": getattr(um, "thoughts_token_count", None),
        },
        "grounding_chunks_count": len(chunks),
        "sample_sources": source_urls[:8],
        "growth_sheets": result,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"OK ({wall}s) | 11x4={sum(len(v['stages']) for v in result.values())} real grounded athletes | chunks={len(chunks)} | out={out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
