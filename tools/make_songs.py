#!/usr/bin/env python3
"""把内置曲谱（根目录下的 MusicXML）压缩后写进 src/songs.js，由 build.py 打包进页面。不加密。"""
import base64, pathlib, zlib, json
root = pathlib.Path(__file__).resolve().parent.parent
SONGS = [('easy', '铁血丹心—简易版.musicxml'), ('mid', '铁血丹心—G调过渡版.musicxml'), ('full', '铁血丹心—G调编配.musicxml')]
out = {}
for key, fn in SONGS:
    raw = (root / fn).read_bytes()
    c = zlib.compressobj(9, zlib.DEFLATED, -15); z = c.compress(raw) + c.flush()
    out[key] = base64.urlsafe_b64encode(z).decode().rstrip('=')
    print(key, fn, len(raw), '→', len(out[key]))
(root / 'src' / 'songs.js').write_text('// 内置曲谱（deflate-raw + base64url，tools/make_songs.py 生成）\nconst SONGS = ' + json.dumps(out) + ';\n', encoding='utf-8')
