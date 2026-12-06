"""시험 1 측정: 컷 이음새, 반복 패턴, 소리 크기·흔들림·최고점, 대사 줄별 크기 차.
사용: python3 measure.py <영상> [대사시작초,…]"""
import json
import subprocess
import sys

import numpy as np

FF = '/usr/bin/ffmpeg'


def probe_fps(p):
    r = subprocess.run(['/usr/bin/ffprobe', '-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=r_frame_rate',
                        '-of', 'csv=p=0', p], capture_output=True, text=True).stdout.strip()
    a, b = r.split('/')
    return float(a) / float(b)


def frames(p, w=180, h=320):
    raw = subprocess.run([FF, '-loglevel', 'error', '-i', p, '-vf', f'scale={w}:{h},format=gray', '-f', 'rawvideo', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w).astype(np.float32)


def loud(p):
    r = subprocess.run([FF, '-hide_banner', '-i', p, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
                       capture_output=True, text=True).stderr
    t = r[r.rfind('Summary:'):]
    o = {}
    for k in ('I:', 'LRA:', 'Peak:'):
        i = t.find(k)
        o[k.rstrip(':')] = float(t[i + len(k):].split()[0])
    return o


def pcm(p):
    raw = subprocess.run([FF, '-loglevel', 'error', '-i', p, '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32)


p = sys.argv[1]
fps = probe_fps(p)
f = frames(p)
d = np.abs(np.diff(f, axis=0)).mean(axis=(1, 2))
scene = d[: int(20 * fps) - 1]
seams = {}
for c in (5, 10, 15):
    i = int(c * fps) - 1
    loc = np.median(np.r_[d[i - 15:i - 1], d[i + 1:i + 15]])
    seams[f'{c}s'] = [round(float(d[i]), 1), round(float(loc), 1)]
# 반복 패턴: 같은 장면이 몇 번 연속되는지 (0.3 미만 차이 = 같은 장면)
runs, n = [], 1
for x in scene:
    if x < 0.3:
        n += 1
    else:
        runs.append(n)
        n = 1
runs = np.array(runs)
a = pcm(p)
lines = []
if len(sys.argv) > 2:
    for s in map(float, sys.argv[2].split(',')):
        seg = a[int(s * 48000): int((s + 1.0) * 48000)]
        lines.append(round(float(20 * np.log10(np.sqrt((seg ** 2).mean()) + 1e-9)), 1))
card = a[int(21 * 48000): int(29 * 48000)] if len(a) > 29 * 48000 else a[int(21 * 48000):]
print(json.dumps({
    'fps': fps, 'dur': round(len(f) / fps, 2), 'seams[jump,local]': seams,
    'repeat_runs': {int(k): int(v) for k, v in zip(*np.unique(runs, return_counts=True))},
    'loudness': loud(p), 'line_1s_rms_db': lines,
    'line_spread_db': round(max(lines) - min(lines), 1) if lines else None,
    'card_rms_db': round(float(20 * np.log10(np.sqrt((card ** 2).mean()) + 1e-9)), 1),
}, ensure_ascii=False))
