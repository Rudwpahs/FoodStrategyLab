"""시험 1: 돈 안 드는 고침을 적용한 다시 합성.

- 이어지는 판만: a판 사슬(+ 마지막 컷만 b판), 달걀은 a → a → r2(2a 끝에서 시작) → x(r2 끝에서 시작)
- 32 fps: 16 fps 원본을 정확히 2장씩 반복 (또는 RIFE로 만든 32 fps 클립)
- 소리: 줄마다 크기 맞춤 + 8ms 페이드, 배경음 더킹(대사 때만 낮춤), 카드 구간 음악 유지, 측정 후 고정 이득 + 리미터로 -14 LUFS
- 레시피 카드 10초

사용: python3 compose2.py <이야기> <컷판,…> <대사판,…> <dup|rife> [출력이름]
"""
import importlib.util
import json
import os
import subprocess
import sys

import numpy as np

K = '/tmp/claude-0/-home-user-FoodStrategyLab/58cf0730-0cd8-5ea6-abe3-43ec5ac5ac05/scratchpad/kidlab'
spec = importlib.util.spec_from_file_location('c1', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'compose.py'))
c1 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c1)
FF = '/usr/bin/ffmpeg'
FPS = 32
CARD_S = 10
SCENE_S = 20
TOTAL = SCENE_S + CARD_S
VOICE_TARGET_DB = -20.0   # 대사 줄의 '말하는 부분' RMS 목표
MUSIC_BED_DB = -26.0      # 대사 없을 때 배경음 RMS 목표 (더킹으로 대사 중엔 더 낮아짐). -30이면 LRA가 11을 넘어 loudnorm이 동적 모드로 빠졌다


def ff(*args):
    subprocess.run([FF, '-loglevel', 'error', '-y', *args], check=True)


def pcm(path, sr=48000):
    raw = subprocess.run([FF, '-loglevel', 'error', '-i', path, '-ac', '1', '-ar', str(sr), '-f', 'f32le', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32)


def active_rms_db(x, sr=48000):
    hop = sr // 100
    frames = x[: len(x) // hop * hop].reshape(-1, hop)
    db = 20 * np.log10(np.sqrt((frames ** 2).mean(axis=1)) + 1e-9)
    act = db[db > db.max() - 30]
    return float(20 * np.log10(np.sqrt(np.mean(10 ** (act / 10))) + 1e-9))


def lead_silence(x, sr=48000):
    hop = sr // 100
    frames = x[: len(x) // hop * hop].reshape(-1, hop)
    db = 20 * np.log10(np.sqrt((frames ** 2).mean(axis=1)) + 1e-9)
    idx = np.where(db > db.max() - 30)[0]
    return idx[0] * hop / sr if len(idx) else 0.0


def main(sid, clip_takes, line_takes, mode, name=None):
    st = c1.STORIES[sid]
    name = name or f'{sid}_{mode}'
    out = f'{K}/test1/{name}'
    os.makedirs(out, exist_ok=True)
    src = f'{K}/test1/rife' if mode == 'rife' else f'{K}/stories'
    clips = [f'{src}/{sid}_clip{i + 1}_{t}.mp4' for i, t in enumerate(clip_takes.split(','))]
    voices = [f'{K}/stories/{sid}_line{i + 1}_{st["lines"][i][0]}_t{t}.wav' for i, t in enumerate(line_takes.split(','))]
    for i, (who, text) in enumerate(st['lines']):
        c1.subtitle_png(text, who, f'{out}/sub{i}.png')
    c1.label_png(f'{out}/label.png')
    c1.card_png(st, f'{out}/card.png')

    # 대사 시작: 컷 시작 0.5초 뒤 (말 시작 기준). 줄마다 이득 계산
    starts, gains, durs = [], [], []
    for i, v in enumerate(voices):
        x = pcm(v)
        starts.append(i * 5 + 0.5 - lead_silence(x))
        gains.append(VOICE_TARGET_DB - active_rms_db(x))
        durs.append(len(x) / 48000)

    # 1) 영상: 컷마다 정확히 5초(16fps 80장 → 32fps 160장). 이어진 판끼리라 다음 컷 첫 장 = 앞 컷 81번째 장
    inputs = sum([['-i', c] for c in clips], [])
    if mode == 'rife':
        fc = ''.join(f'[{i}:v]setsar=1,trim=end_frame={5 * FPS},setpts=PTS-STARTPTS[c{i}];' for i in range(4))
    else:
        fc = ''.join(f'[{i}:v]setsar=1,trim=end_frame=80,setpts=PTS-STARTPTS,fps={FPS}[c{i}];' for i in range(4))
    fc += '[c0][c1][c2][c3]concat=n=4:v=1:a=0,scale=720:1280[base];'
    inputs += ['-i', f'{out}/label.png'] + sum([['-i', f'{out}/sub{i}.png'] for i in range(4)], [])
    fc += '[base][4:v]overlay=0:0[v0];'
    cur = 'v0'
    for i in range(4):
        s0 = max(starts[i], i * 5 + 0.05)
        fc += f"[{cur}][{i + 5}:v]overlay=0:0:enable='between(t,{s0:.3f},{min(starts[i] + durs[i] + 0.3, (i + 1) * 5 - 0.05):.3f})'[v{i + 1}];"
        cur = f'v{i + 1}'
    ff(*inputs, '-filter_complex', fc.rstrip(';'), '-map', f'[{cur}]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
       '-r', str(FPS), '-t', str(SCENE_S), f'{out}/scenes.mp4')
    ff('-loop', '1', '-i', f'{out}/card.png', '-t', str(CARD_S), '-vf', f'fps={FPS},format=yuv420p', '-c:v', 'libx264',
       '-r', str(FPS), f'{out}/card.mp4')
    with open(f'{out}/list.txt', 'w') as fh:
        fh.write(f"file '{out}/scenes.mp4'\nfile '{out}/card.mp4'\n")
    ff('-f', 'concat', '-safe', '0', '-i', f'{out}/list.txt', '-c', 'copy', f'{out}/video_only.mp4')

    # 2) 소리 섞기 (마스터 전)
    bgm = c1.BGM.format(st['bgm'])
    music_gain = MUSIC_BED_DB - active_rms_db(pcm(bgm)[: 48000 * 20])
    ain = ['-stream_loop', '-1', '-i', bgm] + sum([['-i', v] for v in voices], [])
    afc = ''
    vl = []
    for i, v in enumerate(voices):
        d = durs[i]
        ms = int(max(starts[i], 0) * 1000)
        afc += (f'[{i + 1}:a]aresample=48000,aformat=channel_layouts=mono,volume={gains[i]:.2f}dB,'
                f'afade=t=in:d=0.008,afade=t=out:st={d - 0.008:.3f}:d=0.008,adelay={ms}|{ms},apad[v{i}];')
        vl.append(f'[v{i}]')
    afc += ''.join(vl) + f'amix=inputs=4:normalize=0,atrim=0:{TOTAL},alimiter=limit=0.89:level=false,asplit=2[vmix][vkey];'
    afc += (f'[0:a]aresample=48000,aformat=channel_layouts=mono,volume={music_gain:.2f}dB,atrim=0:{TOTAL},'
            f'afade=t=out:st={TOTAL - 1.5}:d=1.5[m];')
    afc += '[m][vkey]sidechaincompress=threshold=0.006:ratio=20:attack=10:release=350[md];'
    afc += f'[vmix][md]amix=inputs=2:normalize=0,atrim=0:{TOTAL},aformat=channel_layouts=stereo[mix]'
    ff(*ain, '-filter_complex', afc, '-map', '[mix]', '-ar', '48000', '-c:a', 'pcm_f32le', f'{out}/premaster.wav')

    # 3) 마스터: 측정 → 고정 이득 + 리미터 (loudnorm 동적 모드를 쓰지 않는다). 결과를 다시 재서 기록한다
    def measure(path):
        r = subprocess.run([FF, '-hide_banner', '-i', path, '-af', 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json',
                            '-f', 'null', '-'], capture_output=True, text=True).stderr
        return json.loads(r[r.rfind('{'): r.rfind('}') + 1])

    m = measure(f'{out}/premaster.wav')
    gain = -14.0 - float(m['input_i'])
    ff('-i', f'{out}/premaster.wav', '-af', f'volume={gain:.2f}dB,alimiter=limit=0.82:attack=2:release=60:level=false',
       '-ar', '48000', '-c:a', 'pcm_f32le', f'{out}/master.wav')
    m2 = measure(f'{out}/master.wav')
    final = f'{K}/test1/kids_{name}.mp4'
    ff('-i', f'{out}/video_only.mp4', '-i', f'{out}/master.wav', '-map', '0:v', '-map', '1:a', '-c:v', 'copy',
       '-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-t', str(TOTAL), final)
    print(json.dumps({'final': final, 'premaster_I': m['input_i'], 'premaster_LRA': m['input_lra'], 'master_gain_db': round(gain, 1),
                      'master_I': m2['input_i'], 'master_TP': m2['input_tp'], 'master_LRA': m2['input_lra'],
                      'gains_db': [round(g, 1) for g in gains], 'music_gain_db': round(music_gain, 1)}))


if __name__ == '__main__':
    main(*sys.argv[1:])
