#!/usr/bin/env python3
"""把 index.html 打成单文件分享版：内联 Leaflet 与三份数据，海报路径不动（不存在时自动隐藏）。
用法：python3 tools/build-share.py
"""
import os, re, io

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "苏州到五指山自驾行程-分享版.html")


def read(p):
    with io.open(os.path.join(ROOT, p), encoding="utf-8") as f:
        return f.read()


html = read("index.html")
css = read("vendor/leaflet/leaflet.css")
leaflet = read("vendor/leaflet/leaflet.js")
data = "\n".join(read(p) for p in ("trip-data.js", "schedule.js", "generated.js"))

# 1) 三份数据合成一段内联脚本
block = re.compile(r'<script src="(?:trip-data|schedule|generated)\.js[^"]*"></script>\s*', re.M)
assert len(block.findall(html)) == 3, "index.html 里的数据脚本不是 3 个"
html = block.sub("", html)
html = html.replace("<script>\n", "<script>\n" + data + "\n", 1)

# 2) 内联 Leaflet 样式与脚本
html = html.replace('<link rel="stylesheet" href="vendor/leaflet/leaflet.css">',
                    "<style>\n" + css + "\n</style>")
html = html.replace('<script src="vendor/leaflet/leaflet.js"></script>',
                    "<script>\n" + leaflet + "\n</script>")

# 3) 加注释头
html = html.replace('<html lang="zh-CN">',
                    "<!-- 分享版（单文件，脚本与 Leaflet 已内联；城市海报不打包，会自动隐藏；地图瓦片与外部链接需联网）。由 index.html 生成，勿手改。 -->\n<html lang=\"zh-CN\">", 1)

with io.open(OUT, "w", encoding="utf-8") as f:
    f.write(html)
print("写入 %s（%.0f KB）" % (os.path.basename(OUT), os.path.getsize(OUT) / 1024))
