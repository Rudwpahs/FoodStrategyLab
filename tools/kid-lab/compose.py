"""견본 합성: AI 장면 4컷(20초) + 아이 목소리 + 자막 + AI 표시 + 원본 레시피 카드(6초) + 배경음.

사용: python3 compose.py <이야기> <컷1판,컷2판,컷3판,컷4판> <대사1판,...>  (예: spinach a,b,a,a 1,0,2,0)
레시피 카드의 재료·분량·순서·원리 문장은 packages/recipe-core/src/samples.ts 원본 글자 그대로다.
"""
import os
import subprocess
import sys
import wave

from PIL import Image, ImageDraw, ImageFont

K = '/tmp/claude-0/-home-user-FoodStrategyLab/58cf0730-0cd8-5ea6-abe3-43ec5ac5ac05/scratchpad/kidlab'
SRC = f'{K}/stories'
FONT = '/home/user/FoodStrategyLab/node_modules/pretendard/dist/public/static/Pretendard-{}.otf'
BGM = '/home/user/FoodStrategyLab/packages/video/assets/bgm/{}.mp3'
W, H = 720, 1280

STORIES = {
    'spinach': {
        'lines': [('girl', '시금치, 목욕하자~ 뽀득뽀득.'), ('boy', '안 돼! 시금치는 목욕 오래 하면\n기운 빠진대!'),
                  ('boy', '찬물에 퐁당!'), ('girl', '우와, 초록색 됐다!')],
        'title': '시금치나물', 'q': '왜 데친 뒤 바로 찬물에 헹굴까?', 'bgm': 'musicbox',
        'ing': [('시금치', '1단'), ('굵은소금', '1작은술'), ('국간장', '1작은술'), ('다진 마늘', '1/2작은술'), ('참기름', '1큰술')],
        'steps': ['끓는 물에 굵은소금을 넣는다.', '시금치를 뿌리 쪽부터 넣어 30초 정도 데친다.', '곧바로 찬물에 헹궈 물기를 꼭 짠다.',
                  '국간장, 다진 마늘, 참기름을 넣고 조물조물 무친다.'],
        'principle': '데친 채소는 건져낸 뒤에도 남은 열로 계속 익습니다. 찬물에 바로 헹구면 익는 것이 멈춰서 식감과 초록색이 살아 있습니다.',
    },
    'jeon': {
        'lines': [('girl', '전 탑 쌓기! 높이높이~'), ('boy', '안 돼! 전은 겹쳐 두면\n눅눅해진대!'),
                  ('boy', '한 장씩 쫙~ 펴 놓자.'), ('girl', '바삭바삭! 맛있다!')],
        'title': '바삭한 김치전', 'q': '왜 김치전은 금방 눅눅해질까?', 'bgm': 'ukulele',
        'ing': [('잘 익은 김치', '200g'), ('부침가루', '1컵'), ('찬물', '3/4컵'), ('김치 국물', '2큰술'), ('식용유', '4큰술')],
        'steps': ['김치는 국물을 가볍게 짜고 잘게 썬다.', '부치기 직전에 부침가루, 찬물, 김치 국물을 섞는다.', '팬에 식용유를 넉넉히 두르고 충분히 달군다.',
                  '반죽을 얇게 펴서 앞뒤로 노릇하게 부친다.', '다 부친 전은 겹치지 않게 식힘망에 올린다.'],
        'principle': '김치 속 소금이 반죽의 수분을 계속 끌어내서 시간이 지날수록 반죽이 질어집니다. 다 부친 전을 겹쳐 두면 김이 빠지지 못해 겉면이 다시 젖습니다.',
    },
    'egg': {
        'lines': [('girl', '똑똑, 달걀아. 문 열어 줘.'), ('boy', '얼음물에 들어가면\n옷을 잘 벗는대!'),
                  ('boy', '물속에서 살살~'), ('girl', '우와, 쏙 벗겨졌다!')],
        'title': '반숙 달걀', 'q': '삶은 달걀 껍질이 잘 안 까지는 이유는?', 'bgm': 'pizzicato',
        'ing': [('달걀', '4개'), ('물', '달걀이 잠길 만큼'), ('얼음물', '1볼')],
        'steps': ['달걀은 냉장고에서 미리 꺼내 둔다.', '끓는 물에 달걀을 조심히 넣고 7분 삶는다.', '건진 달걀을 바로 얼음물에 담가 식힌다.',
                  '껍질에 금을 내고 물속에서 깐다.'],
        'principle': '갓 낳은 신선한 달걀일수록 흰자가 속껍질에 단단히 붙어 있습니다. 삶은 직후 얼음물에 식히면 흰자가 수축하면서 껍질과 떨어지기 쉬워집니다.',
    },
}
WHO = {'girl': ('동생', (255, 214, 102, 235)), 'boy': ('오빠', (120, 190, 255, 235))}


def font(w, s):
    return ImageFont.truetype(FONT.format(w), s)


def wrap(d, text, f, maxw):
    out, cur = [], ''
    for word in text.split(' '):
        t = (cur + ' ' + word).strip()
        if d.textlength(t, font=f) > maxw and cur:
            out.append(cur)
            cur = word
        else:
            cur = t
    out.append(cur)
    return out


def subtitle_png(text, who, path):
    im = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    f = font('Bold', 46)
    lines = text.split('\n')
    y = 860 - (len(lines) - 1) * 30
    name, color = WHO[who]
    tag = font('SemiBold', 28)
    tw = d.textlength(name, font=tag)
    d.rounded_rectangle([W / 2 - tw / 2 - 16, y - 50, W / 2 + tw / 2 + 16, y - 8], 18, fill=color)
    d.text((W / 2, y - 29), name, font=tag, fill=(40, 30, 20), anchor='mm')
    for ln in lines:
        d.text((W / 2, y + 30), ln, font=f, fill='white', anchor='mm', stroke_width=5, stroke_fill=(20, 20, 20))
        y += 62
    im.save(path)


def label_png(path):
    im = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    f = font('SemiBold', 24)
    t = 'AI로 만든 가상 인물 영상'
    tw = d.textlength(t, font=f)
    d.rounded_rectangle([24, 96, 24 + tw + 28, 136], 12, fill=(0, 0, 0, 140))
    d.text((38, 116), t, font=f, fill='white', anchor='lm')
    im.save(path)


def card_png(st, path):
    im = Image.new('RGB', (W, H), (250, 246, 236))
    d = ImageDraw.Draw(im)
    green = (40, 70, 40)
    ink = (50, 50, 45)
    d.text((W / 2, 140), st['title'], font=font('ExtraBold', 62), fill=green, anchor='mm')
    d.text((W / 2, 212), st['q'], font=font('SemiBold', 32), fill=(90, 90, 80), anchor='mm')
    y = 280
    d.text((60, y), '재료', font=font('Bold', 34), fill=green)
    y += 54
    for name, amt in st['ing']:
        d.text((80, y), f'· {name}', font=font('Medium', 29), fill=ink)
        d.text((W - 80, y), amt, font=font('Medium', 29), fill=ink, anchor='ra')
        y += 42
    y += 20
    d.text((60, y), '순서', font=font('Bold', 34), fill=green)
    y += 54
    f = font('Medium', 27)
    for i, s in enumerate(st['steps'], 1):
        for j, ln in enumerate(wrap(d, s, f, W - 180)):
            d.text((80 if j == 0 else 112, y), (f'{i}. ' if j == 0 else '') + ln, font=f, fill=ink)
            y += 40
        y += 4
    y += 22
    pf = font('SemiBold', 26)
    plines = []
    for sent in st['principle'].split('. '):
        sent = sent if sent.endswith('.') else sent + '.'
        plines += wrap(d, sent, pf, W - 160)
    box_h = 44 + len(plines) * 40
    d.rounded_rectangle([50, y, W - 50, y + box_h], 22, fill=(226, 240, 220))
    for i, s in enumerate(plines):
        d.text((W / 2, y + 42 + i * 40), s, font=pf, fill=green, anchor='mm')
    d.text((W / 2, H - 120), '이희재의 맛 연구소', font=font('Bold', 30), fill=(120, 100, 70), anchor='mm')
    im.save(path)


def ff(*args):
    subprocess.run(['/usr/bin/ffmpeg', '-loglevel', 'error', '-y', *args], check=True)


def wav_len(p):
    with wave.open(p) as w:
        return w.getnframes() / w.getframerate()


def main(sid, clip_takes, line_takes):
    st = STORIES[sid]
    out = f'{K}/final/{sid}'
    os.makedirs(out, exist_ok=True)
    clips = [f'{SRC}/{sid}_clip{i + 1}_{t}.mp4' for i, t in enumerate(clip_takes.split(','))]
    voices = [f'{SRC}/{sid}_line{i + 1}_{st["lines"][i][0]}_t{t}.wav' for i, t in enumerate(line_takes.split(','))]
    # 대사 시작: 컷마다 0.5초 뒤 (컷 길이 5초)
    starts = [i * 5 + 0.5 for i in range(4)]
    durs = [wav_len(v) for v in voices]
    for i, (who, text) in enumerate(st['lines']):
        subtitle_png(text, who, f'{out}/sub{i}.png')
    label_png(f'{out}/label.png')
    card_png(st, f'{out}/card.png')
    # 1) 컷 4개 이어 붙이기 (30fps)
    inputs = sum([['-i', c] for c in clips], [])
    fc = ''.join(f'[{i}:v]fps=30,scale=720:1280,setsar=1,trim=0:5,setpts=PTS-STARTPTS[c{i}];' for i in range(4))
    fc += '[c0][c1][c2][c3]concat=n=4:v=1:a=0[base];'
    inputs += ['-i', f'{out}/label.png'] + sum([['-i', f'{out}/sub{i}.png'] for i in range(4)], [])
    fc += '[base][4:v]overlay=0:0[v0];'
    cur = 'v0'
    for i in range(4):
        nxt = f'v{i + 1}'
        fc += f"[{cur}][{i + 5}:v]overlay=0:0:enable='between(t,{starts[i]},{starts[i] + durs[i] + 0.4})'[{nxt}];"
        cur = nxt
    ff(*inputs, '-filter_complex', fc.rstrip(';'), '-map', f'[{cur}]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
       '-r', '30', f'{out}/scenes.mp4')
    ff('-loop', '1', '-i', f'{out}/card.png', '-t', '6', '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264',
       f'{out}/card.mp4')
    with open(f'{out}/list.txt', 'w') as fh:
        fh.write(f"file '{out}/scenes.mp4'\nfile '{out}/card.mp4'\n")
    ff('-f', 'concat', '-safe', '0', '-i', f'{out}/list.txt', '-c', 'copy', f'{out}/video_only.mp4')
    ain = ['-i', f'{out}/video_only.mp4', '-stream_loop', '-1', '-i', BGM.format(st['bgm'])] + sum([['-i', v] for v in voices], [])
    afc = '[1:a]volume=0.12,atrim=0:26,afade=t=out:st=24.5:d=1.5[bg];'
    mix = ['[bg]']
    for i in range(4):
        ms = int(starts[i] * 1000)
        afc += f'[{i + 2}:a]aresample=48000,volume=1.6,adelay={ms}|{ms}[a{i}];'
        mix.append(f'[a{i}]')
    afc += ''.join(mix) + f'amix=inputs={len(mix)}:normalize=0,apad,atrim=0:26[aout]'
    final = f'{K}/final/kids_{sid}.mp4'
    ff(*ain, '-filter_complex', afc, '-map', '0:v', '-map', '[aout]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k',
       '-shortest', final)
    print('ok', final, [round(x, 2) for x in durs])


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2], sys.argv[3])
