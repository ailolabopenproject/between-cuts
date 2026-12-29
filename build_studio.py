#!/usr/bin/env python3
"""mvp/studio.html を単一ファイルとして組み立てる。

判定ロジックの正は model/*.js に置き、ここではテンプレートへ
そのまま埋め込むだけにする（コピーの分岐を防ぐ）。
"""
from pathlib import Path

ROOT = Path(__file__).parent


def build() -> Path:
    html = (ROOT / "mvp" / "studio-template.html").read_text(encoding="utf-8")
    for placeholder, source in (
        ("/*__SPATIAL_JS__*/", "model/spatial.js"),
        ("/*__PHYSICAL_JS__*/", "model/physical.js"),
        ("/*__PIPELINE_JS__*/", "model/pipeline.js"),
    ):
        code = (ROOT / source).read_text(encoding="utf-8")
        assert placeholder in html, placeholder
        html = html.replace(placeholder, code)
    out = ROOT / "mvp" / "studio.html"
    out.write_text(html, encoding="utf-8")
    return out


if __name__ == "__main__":
    print(build())
