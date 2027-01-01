"""영상 끝 레시피 카드 (720×1280). 글자는 이야기 파일 recipe 그대로만 쓴다 (원본과 같은지 npm test가 확인, 원칙 1).

photo가 있으면 위에 음식 사진(만드는 장면 첫 그림)을 띄운다. 요리 이름 색은 accent로 바꾼다.
로컬 미리보기: python3 tools/kid-lab/recipe_card.py <이야기 id> <글꼴 폴더> <저장 경로> [사진]
"""

import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

VW, VH = 720, 1280
CREAM, INK, SOFT = (253, 247, 236), (48, 40, 34), (120, 104, 90)


def _wrap(d, text, f, maxw):
    out, cur = [], ""
    for word in text.split(" "):
        t = (cur + " " + word).strip()
        if d.textlength(t, font=f) > maxw and cur:
            out.append(cur)
            cur = word
        else:
            cur = t
    out.append(cur)
    return out


FOOT = VH - 46  # 연구소 이름 가운데 높이


def draw_card(rec: dict, path, font_dir="/fonts", photo=None, accent=(196, 58, 40)) -> None:
    """재료·순서가 길면 줄 사이를 조금씩 좁혀, 아래 설명 상자가 연구소 이름과 겹치지 않게 한다."""
    for tight in range(0, 11):
        im, bottom = _draw(rec, font_dir, photo, accent, tight)
        if bottom <= FOOT - 30:
            break
    else:
        print(f"레시피 카드가 길어 아래가 겹칠 수 있음: {rec['dishName']}")
    im.save(path)


def _draw(rec: dict, font_dir, photo, accent, tight: int):
    def font(w, s):
        return ImageFont.truetype(f"{font_dir}/Pretendard-{w}.otf", s)

    im = Image.new("RGB", (VW, VH), CREAM)
    d = ImageDraw.Draw(im)
    pale = tuple(int(c + (255 - c) * 0.86) for c in accent)
    y = 0
    if photo is not None:  # 위쪽 사진: 가운데를 잘라 띠로, 아래 가장자리는 크림색으로 부드럽게
        ph = photo.convert("RGB")
        bh = 270
        s = max(VW / ph.width, bh / ph.height)
        ph = ph.resize((round(ph.width * s), round(ph.height * s)), Image.LANCZOS)
        top = max(0, int(ph.height * 0.52 - bh / 2))
        ph = ph.crop(((ph.width - VW) // 2, top, (ph.width - VW) // 2 + VW, top + bh))
        im.paste(ph, (0, 0))
        fade = Image.new("L", (VW, 70))
        for r in range(70):
            ImageDraw.Draw(fade).line([(0, r), (VW, r)], fill=int(255 * r / 69))
        im.paste(Image.new("RGB", (VW, 70), CREAM), (0, bh - 70), fade)
        y = bh - 30
    else:
        y = 70

    tf = font("ExtraBold", 66)
    d.text((VW / 2, y + 40), rec["dishName"], font=tf, fill=accent, anchor="mm")
    y += 88
    qf = font("SemiBold", 28)
    for ln in _wrap(d, rec["topic"], qf, VW - 120):
        d.text((VW / 2, y + 14), ln, font=qf, fill=SOFT, anchor="mm")
        y += 38
    y += 16

    def header(text, yy):
        hf = font("ExtraBold", 32)
        tw = d.textlength(text, font=hf)
        d.rounded_rectangle([48, yy, 48 + tw + 36, yy + 48], 24, fill=accent)
        d.text((48 + 18 + tw / 2, yy + 24), text, font=hf, fill="white", anchor="mm")
        return yy + 60

    y = header("재료", y)
    nf, af = font("Medium", 30), font("Bold", 30)
    for ing in rec["ingredients"]:
        d.text((76, y), ing["name"], font=nf, fill=INK)
        aw = d.textlength(ing["amount"], font=af)
        x0 = 76 + d.textlength(ing["name"], font=nf) + 16
        for x in range(int(x0), int(VW - 76 - aw - 14) if ing["amount"] else 0, 12):  # 점선 이음 (분량이 없으면 안 그림)
            d.ellipse([x, y + 21, x + 3, y + 24], fill=(205, 190, 170))
        d.text((VW - 76, y), ing["amount"], font=af, fill=INK, anchor="ra")
        y += 42 - tight
    y += 12

    y = header("순서", y)
    sf = font("Medium", 27)
    for i, s in enumerate(rec["steps"], 1):
        d.ellipse([60, y + 1, 96, y + 37], fill=pale, outline=accent, width=3)
        d.text((78, y + 19), str(i), font=font("ExtraBold", 22), fill=accent, anchor="mm")
        for ln in _wrap(d, s, sf, VW - 176):
            d.text((112, y + 3), ln, font=sf, fill=INK)
            y += 35
        y += max(2, 8 - tight)
    y += 8

    tip = (rec.get("tips") or [""])[0]
    pf = font("Medium", 22)
    plines = _wrap(d, rec["principle"], pf, VW - 150)
    tlines = _wrap(d, tip, font("Bold", 26), VW - 130) if tip else []
    box_h = 26 + len(tlines) * 36 + (14 if tip else 0) + len(plines) * 30 + 22
    d.rounded_rectangle([44, y, VW - 44, y + box_h], 26, fill=pale)
    yy = y + 24
    for ln in tlines:
        d.text((VW / 2, yy + 16), ln, font=font("Bold", 26), fill=accent, anchor="mm")
        yy += 36
    yy += 14 if tip else 0
    for ln in plines:
        d.text((VW / 2, yy + 14), ln, font=pf, fill=(92, 78, 66), anchor="mm")
        yy += 30

    d.text((VW / 2, FOOT), "이희재의 맛 연구소", font=font("Bold", 28), fill=(150, 120, 90), anchor="mm")
    return im, y + box_h


if __name__ == "__main__":
    sid, fdir, out = sys.argv[1:4]
    st = json.loads((Path(__file__).parent / "stories" / f"{sid}.json").read_text())
    ph = Image.open(sys.argv[4]) if len(sys.argv) > 4 else None
    draw_card(st["recipe"], out, fdir, ph, tuple(st.get("card_accent", (196, 58, 40))))
