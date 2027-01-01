"""시골 아이들 숏폼 자동 제작: 이야기 파일 하나 → 완성 영상 하나 (Modal, 사람이 고르는 단계 없이).

순서 (docs/research/content-strategy/kid-video-final-report-2026-12.md 4장 '권장 제작 순서'를 그대로 굳힘):
  1) 첫 그림: FLUX.2 klein 4B + 두 아이 캐릭터 시트(tools/kid-lab/cast) → 후보 2장 중 자동 심사로 고름
     손동작 비트에 끝 그림 편집이 있으면 후보 3장 → 심사 통과한 것만 씀 (실패하면 끝 그림 없이)
  2) 영상: Wan 2.2 I2V A14B + 4단계 고속 LoRA. 끝 그림 있으면 D(고속+끝 그림), 없으면 A. 모든 비트의 첫 판을 이어서 만들고
     심사는 그동안 옆에서 한다. 다시 만들 비트와 횟수·돈 상한은 take_plan.py가 정한다.
     'continue' 비트는 고른 판의 마지막 장면에서 이어 감
  3) 목소리: VoxCPM2, 고정 기준 녹음(동생 B·오빠 B)으로 줄마다 3판 → 받아쓰기로 대사와 가장 맞는 판
  4) 립싱크: LatentSync 1.6(+ MediaPipe 얼굴 찾기), 말하는 아이 쪽 절반만. 동기 점수가 나아질 때만 씀
  5) 합성: 32fps, 줄마다 소리 크기 맞춤, 배경음 더킹, -14 LUFS(고정 이득+리미터), 원본 레시피 카드 10초, AI 표시
  6) 자동 품질 검사(qa) + 단계별 GPU 시간·추정 비용 기록

지켜야 할 것: 아이는 모두 지어낸 인물이다. 레시피 카드는 이야기 파일의 recipe(원본 SAMPLE_RECIPES와 같은지 테스트가 확인)에서만
만든다. '검토/검증' 문구는 넣지 않는다(승인 전 초안). 결과는 사람 검수용이며 자동 게시하지 않는다.

실행 (GitHub Actions 'Kid produce'가 부른다):
  modal run tools/kid-lab/produce.py --story spinach --run-id spinach-test
같은 run-id로 다시 돌리면 끝난 단계는 건너뛴다 (늦게 실패해도 H100 시간을 다시 쓰지 않게).
"""

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1] if modal.is_local() else Path("/")

app = modal.App("matlab-kidprod")
models = modal.Volume.from_name("kidlab-models", create_if_missing=True, version=2)
outputs = modal.Volume.from_name("kidlab-outputs", create_if_missing=True, version=2)
MODELS = "/models"
OUT = "/out"
claude_secret = modal.Secret.from_name("matlab-studio")  # ANTHROPIC_API_KEY (스튜디오와 같은 열쇠, 자동 심사에만)

KLEIN = "black-forest-labs/FLUX.2-klein-4B"
VIDEO_MODEL = "Wan-AI/Wan2.2-I2V-A14B-Diffusers"
LORA_REPO = "lightx2v/Wan2.2-Lightning"
LORA_DIR = "Wan2.2-I2V-A14B-4steps-lora-rank64-Seko-V1"
JUDGE_MODEL = "claude-opus-5-5"
# 1차로 싼 모델이 보고, 분명히 불량(최고 점수 SCREEN_REJECT 이하)이면 거기서 떨어뜨린다. 합격·애매한 것만 위 모델이 다시 본다
# (합격 판정은 늘 위 모델이 내려 음식·얼굴 품질 기준은 그대로)
SCREEN_MODEL = "claude-haiku-5-5"
SCREEN_REJECT = 3
PRICES = {"claude-opus-5-5": (4.0, 20.0), "claude-haiku-5-5": (0.1, 0.5)}  # 달러 / 백만 토큰 — claudeUsage.ts와 같은 값
# 추정용 초당 요금 (modal.com/pricing, 2026-12). 실제 청구는 GitHub 작업의 예산 확인 단계가 Modal에서 읽는다
GPU_PER_S = {"H100": 0.001192, "L40S": 0.000542, "L4": 0.000206, "CPU": 0.00006}
VW, VH = 720, 1280
FPS_SRC, FPS_OUT = 16, 32
CARD_S = 10  # 이야기 파일의 card_sec이 있으면 그 값
DEFAULT_SETTING = "hanok courtyard, winter daylight"
KF_ROUNDS = 3  # 첫 그림 후보를 2장씩 최대 몇 번 만들지
JUDGE_FRAMES = 6  # 영상 심사에 보여 줄 장면 수 (4장이면 사이에 지나간 동작을 못 보고 '안 했다'고 떨어뜨림)

# 얼굴: 사용자가 고른 시안 B "장난꾸러기" (2026-12-26, cast_faces.py). cast/*_front.png와 같은 얼굴·옷이어야 한다
GIRL_LOCK = ("a 3-year-old Korean toddler girl with a plump, lightly tanned country-child face, light freckles across a snub "
             "nose, bright mischievous half-moon eyes, dimples, short messy black bangs, wearing a close-fitting cream ribbed "
             "knit bonnet that hugs her head, with ear flaps and a small rounded top and no pompom, its cream ties tied in a "
             "neat bow under her chin, a red quilted padded vest worn open over a cream fleece top")
BOY_LOCK = ("a 5-year-old Korean boy with a plump, lightly tanned country-child face, light freckles across a snub nose, "
            "bright mischievous half-moon eyes, dimples, ears sticking out a little, wearing a navy ribbed knit beanie with "
            "one navy pompom on top and an olive-green quilted hooded puffer jacket over a plain navy top")
WHO = (f"The two children from the reference images: the girl ({GIRL_LOCK}) on the left and the boy ({BOY_LOCK}) "
       "on the right.")
REALISM = "Realistic candid photo, true-to-life colors, natural soft daylight, unretouched, high detail."
NEGATIVE = (
    "cartoon, anime, 3d render, illustration, painting, deformed hands, extra fingers, fused fingers, extra limbs, "
    "distorted face, asymmetric eyes, blurry face, text, subtitles, watermark, logo, steam, fire, knife, injury, "
    "crying, static frame, low quality, jpeg artifacts, plastic, rigid cloth, extra objects, floating objects, "
    "duplicate, ghosting, double image, two hats, morphing"
)
SIDE = {"girl": "left", "boy": "right"}  # 시트 장면에서 동생은 왼쪽, 오빠는 오른쪽

gen_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    .pip_install(
        "torch==2.8.0", "diffusers==0.43.0", "transformers>=4.51", "accelerate", "peft", "sentencepiece", "ftfy",
        "imageio[ffmpeg]", "huggingface_hub[hf_transfer]", "safetensors", "pillow", "anthropic",
    )
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "HF_HOME": f"{MODELS}/hf"})
    .add_local_dir(HERE / "cast", "/cast")
    .add_local_dir(HERE / "stories", "/stories")
    .add_local_file(HERE / "take_plan.py", "/kidlib/take_plan.py")
)
voice_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    .pip_install("torch==2.8.0", "torchaudio==2.8.0", "voxcpm>=2.0.3", "soundfile", "huggingface_hub[hf_transfer]",
                 "faster-whisper==1.1.1", "numpy")
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "HF_HOME": f"{MODELS}/hf"})
    .add_local_dir(HERE / "stories", "/stories")
    .add_local_dir(HERE / "cast", "/cast")
)
lip_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0")
    .pip_install("torch==2.5.1", "torchvision==0.20.1", extra_index_url="https://download.pytorch.org/whl/cu121")
    .pip_install("diffusers==0.32.2", "transformers==4.48.0", "decord==0.6.0", "accelerate==0.26.1", "einops==0.7.0",
                 "omegaconf==2.3.0", "opencv-python==4.9.0.80", "mediapipe==0.10.21", "python_speech_features==0.6",
                 "librosa==0.10.1", "scenedetect==0.6.1", "ffmpeg-python==0.2.0", "imageio==2.31.1",
                 "imageio-ffmpeg==0.5.1", "lpips==0.1.4", "huggingface-hub==0.30.2", "numpy==1.26.4", "kornia==0.8.0",
                 "DeepCache==0.1.1", "soundfile", "hf_transfer")
    .run_commands("git clone --depth 1 https://github.com/bytedance/LatentSync /LatentSync")
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "HF_HOME": f"{MODELS}/hf"})
    .add_local_dir(HERE / "stories", "/stories")
)
compose_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg", "curl")
    .pip_install("pillow", "numpy", "requests", "faster-whisper==1.1.1")
    # 자막 글꼴: Pretendard 1.3.9 (OFL, 스튜디오 영상과 같은 판)
    .run_commands("mkdir -p /fonts && curl -sL https://registry.npmjs.org/pretendard/-/pretendard-1.3.9.tgz "
                  "| tar xz -C /tmp && cp /tmp/package/dist/public/static/Pretendard-*.otf /fonts/")
    .env({"HF_HOME": f"{MODELS}/hf"})
    .add_local_dir(HERE / "stories", "/stories")
    .add_local_dir(ROOT / "packages" / "video" / "assets" / "bgm", "/bgm")
    .add_local_dir(ROOT / "packages" / "video" / "assets" / "sfx", "/sfx")
    .add_local_file(HERE / "recipe_card.py", "/kidlib/recipe_card.py")
)


check_image = modal.Image.debian_slim(python_version="3.12").pip_install("imageio[ffmpeg]", "pillow", "numpy", "anthropic") \
    .add_local_dir(HERE / "stories", "/stories")


# ───────────────────────── 공통 ─────────────────────────
def _story(sid: str) -> dict:
    return json.loads(Path(f"/stories/{sid}.json").read_text())


def _rd(run_id: str) -> Path:
    p = Path(f"{OUT}/runs/{run_id}")
    p.mkdir(parents=True, exist_ok=True)
    return p


def _log(rd: Path, stage: str, gpu: str, started: float, extra: dict | None = None) -> None:
    sec = round(time.time() - started)
    entry = {"stage": stage, "gpu": gpu, "sec": sec, "est_usd": round(sec * GPU_PER_S[gpu], 3), **(extra or {})}
    (rd / f"cost_{stage}.json").write_text(json.dumps(entry, ensure_ascii=False))
    print(json.dumps(entry, ensure_ascii=False))


def _to_img(x):
    from PIL import Image

    if isinstance(x, Image.Image):
        return x
    # 파일에서 읽은 장면은 0~255 정수, 모델이 준 장면은 0~1 소수
    return Image.fromarray(x if x.dtype == "uint8" else (x * 255).clip(0, 255).astype("uint8"))


class Judge:
    """후보 그림·영상 장면을 Claude에게 보여 주고 가장 나은 것을 고른다. 열쇠가 없거나 실패하면 0번을 고르고 기록한다."""

    def __init__(self):
        import threading

        self.lock = threading.Lock()  # 영상 심사는 여러 개가 동시에 돈다
        self.usd = 0.0
        self.calls = 0
        self.notes: list[dict] = []
        try:
            import anthropic

            self.client = anthropic.Anthropic() if os.environ.get("ANTHROPIC_API_KEY") else None
        except Exception:  # noqa: BLE001
            self.client = None
        from PIL import Image

        self.refs = [Image.open("/cast/girl_front.png").convert("RGB"), Image.open("/cast/boy_front.png").convert("RGB")]

    @staticmethod
    def _b64(im, h=640):
        import base64
        import io

        im = im.convert("RGB")
        im = im.resize((max(1, im.width * h // im.height), h))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=80)
        return {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                            "data": base64.b64encode(buf.getvalue()).decode()}}

    def pick(self, label: str, task: str, groups: list[list], food=None) -> dict:
        fallback = {"best": 0, "ok": True, "scores": [], "problems": "judge unavailable (picked candidate 0)"}
        if not self.client:
            self.notes.append({"label": label, **fallback})
            return fallback
        content = [{"type": "text", "text": "Reference sheet: the girl, then the boy."},
                   self._b64(self.refs[0], 480), self._b64(self.refs[1], 480)]
        if food is not None:
            content += [{"type": "text", "text": "Real photo of the food. The food in the candidate must be recognizable as this same food (not a lookalike such as pizza, omelet, pecans or peanuts):"},
                        self._b64(food, 480)]
        for gi, imgs in enumerate(groups):
            content.append({"type": "text", "text": f"Candidate {gi} ({len(imgs)} frame(s), in time order):"})
            content += [self._b64(im) for im in imgs]
        content.append({"type": "text", "text": (
            "These are AI-generated frames for a short vertical video about two fictional Korean children "
            "(the girl and the boy in the reference sheet). What the candidate must show: " + task + "\n"
            "Check each candidate strictly: the right child does the action; both children look like the reference "
            "(same faces, same hats and clothes, hats keep their size; light freckles are part of both faces and never a defect); every object named is present and does not "
            "vanish, multiply, melt or change shape; hands and fingers look natural; no extra people, limbs or "
            "floating objects (an adult's hands and forearms are fine only when the task mentions them); nothing scary or unsafe. Score each candidate 0-10. A candidate is usable only if it "
            "has no clear defect a viewer would notice. Reply with JSON only: "
            '{"scores": [..], "best": <index>, "ok": <true if the best one is usable>, "problems": "<short note>"}')})
        def ask(model):
            o = self._ask(model, content)
            o["best"] = int(o.get("best", 0))
            if not 0 <= o["best"] < len(groups):
                o["best"] = 0
            o["ok"] = bool(o.get("ok", False))
            o["model"] = model
            return o

        try:
            out = None
            try:  # 1차: 싼 모델. 분명한 불량이면 비싼 심사 없이 바로 다시 만든다
                first = ask(SCREEN_MODEL)
                top = max([float(x) for x in first.get("scores") or [0]])
                if not first["ok"] and top <= SCREEN_REJECT:
                    out = first
            except Exception as e:  # noqa: BLE001 — 1차가 안 되면 바로 2차로
                print("screen judge error", str(e)[:200])
            if out is None:
                out = ask(JUDGE_MODEL)
        except Exception as e:  # noqa: BLE001 — 심사가 안 돼도 제작은 계속 (기록만)
            out = {**fallback, "problems": f"judge error: {str(e)[:200]}"}
        self.notes.append({"label": label, **out})
        print("judge", label, json.dumps(out, ensure_ascii=False))
        return out

    def _ask(self, model: str, content: list) -> dict:
        r = self.client.messages.create(model=model, max_tokens=2000, messages=[{"role": "user", "content": content}])
        price = PRICES[model]
        with self.lock:
            self.calls += 1
            self.usd += (r.usage.input_tokens * price[0] + r.usage.output_tokens * price[1]) / 1e6
        text = "".join(b.text for b in r.content if getattr(b, "type", "") == "text")
        return json.loads(text[text.find("{"): text.rfind("}") + 1])

    def review(self, label: str, task: str, frames: list, food=None, no_kids: bool = False) -> dict:
        """영상 조각 하나를 혼자 심사한다 (take_plan.py의 흠 이름으로 답한다). 연기·구도만 아쉬우면 한 번 더 보고,
        둘 중 하나라도 괜찮다고 하면 합격: 같은 조각의 점수가 5→8로 뒤집힌 적이 있다 (2027-01-01)."""
        from take_plan import clean_verdict, needs_second_look

        content = []
        if not no_kids:
            content += [{"type": "text", "text": "Reference sheet: the girl, then the boy."},
                        self._b64(self.refs[0], 480), self._b64(self.refs[1], 480)]
        if food is not None:
            content += [{"type": "text", "text": "Real photo of the food in the story:"}, self._b64(food, 480)]
        content.append({"type": "text", "text": f"The clip ({len(frames)} frames in time order, evenly spaced):"})
        content += [self._b64(im) for im in frames]
        content.append({"type": "text", "text": (
            "These are frames of one AI-generated 3-5 second clip for a vertical phone video"
            + ("." if no_kids else " about two fictional Korean children (the girl and the boy in the reference sheet).")
            + " What the clip should show: " + task + "\n"
            "List the defects an ordinary viewer would notice while watching it once on a phone at normal speed. Put "
            "smaller things in \"problems\" only. Use these names:\n"
            "mouth: a child's mouth or teeth look broken or smeared, or food or a hand covers the speaking child's mouth\n"
            "face: a child stops looking like the reference (light freckles are part of both faces and never a defect)\n"
            "mark: a stain, red smear or sauce on a face\n"
            "food: the food stops looking like the real food (a lookalike such as pizza, pecans or peanuts counts)\n"
            "object: something vanishes, multiplies, melts or turns into something else\n"
            "hands: malformed or extra fingers, hands or arms\n"
            "extra: extra people or floating things (an adult's hands are fine only when the description mentions them)\n"
            "unsafe: anything scary or dangerous for the children\n"
            "action: the main action is missing or done by the wrong child. Frames are only samples, so small moves such "
            "as a nod, a blink, talking or a glance may fall between them: do not list those\n"
            "camera: the camera moves so much that a child who should stay is cut off\n"
            "hat: a hat clearly changes size or shape\n"
            "Always list mouth, face, mark, food and unsafe when present, even if small. "
            'Reply with JSON only: {"defects": [<names>], "score": <0-10>, "problems": "<short note>"}')})
        out = {"ok": True, "defects": [], "score": 0.0, "problems": "judge unavailable", "unjudged": not self.client}
        if self.client:
            try:
                out = {**clean_verdict(self._ask(JUDGE_MODEL, content)), "looks": 1}
                if needs_second_look(out):
                    again = clean_verdict(self._ask(JUDGE_MODEL, content))
                    # 두 번째에 눈에 띄는 흠을 찾으면 그쪽을, 괜찮다고 하면 합격을 따른다
                    out = {**(again if again["ok"] or not needs_second_look(again) else out), "looks": 2}
            except Exception as e:  # noqa: BLE001 — 심사가 안 돼도 제작은 계속 (기록만)
                out = {**out, "problems": f"judge error: {str(e)[:200]}", "unjudged": True}
        with self.lock:
            self.notes.append({"label": label, **out})
        print("judge", label, json.dumps(out, ensure_ascii=False))
        return out


# ───────────────────────── 1) 첫 그림·끝 그림 ─────────────────────────
@app.function(image=gen_image, gpu="L40S", volumes={MODELS: models, OUT: outputs}, secrets=[claude_secret],
              timeout=2400)
def keyframes(run_id: str, sid: str) -> dict:
    import torch
    from diffusers import Flux2KleinPipeline
    from PIL import Image

    rd, st, t0 = _rd(run_id), _story(sid), time.time()
    todo = [i for i, b in enumerate(st["beats"]) if b["start"] == "keyframe" and not (rd / f"kf{i}.png").exists()]
    if not todo:
        return {"skipped": True}
    pipe = Flux2KleinPipeline.from_pretrained(KLEIN, torch_dtype=torch.bfloat16).to("cuda")
    judge = Judge()
    refs = judge.refs

    def gen(prompt, imgs, seed):
        kw = {"image": imgs} if imgs else {}
        return pipe(prompt=prompt, **kw, height=VH, width=VW, guidance_scale=1.0, num_inference_steps=4,
                    generator=torch.Generator("cuda").manual_seed(seed)).images[0]

    for i in todo:
        b = st["beats"][i]
        # 음식 견본 사진(cast/, 출처는 cast/SOURCES.md): 모델이 잘 모르는 음식은 장면의 "food"에 파일 이름을 적어 함께 보여 준다
        dish = [Image.open(f"/cast/{b['food']}").convert("RGB")] if b.get("food") else []
        look = (" The food looks exactly like the food in the last reference image: same color, surface, "
                "shape and thinness, without its plate or background.") if dish else ""
        cands = []
        for rnd in range(KF_ROUNDS):  # 그림은 싸므로 불합격이면 한 판 더 (L40S 몇 초)
            for k in range(2):
                if b.get("no_kids"):  # 불·끓는 물 장면: 아이 없이 (아이 기준 그림도 넣지 않음)
                    c = gen(f"{b['scene']}{look} No children anywhere in the shot. Close-up, 50mm lens. {REALISM}", dish or None,
                            1000 + i * 10 + rnd * 2 + k)
                else:
                    c = gen(f"{WHO} {b['scene']}{look} Medium shot, 50mm lens. {REALISM}", refs + dish, 1000 + i * 10 + rnd * 2 + k)
                c.save(rd / f"kf{i}_c{len(cands)}.png")
                cands.append(c)
            task = b["scene"] + (" This shot must contain no children at all; skip the reference-sheet checks."
                                 if b.get("no_kids") else "")
            v = judge.pick(f"keyframe{i}", task, [[c] for c in cands], dish[0] if dish else None)
            if v["ok"] or not judge.client:
                break
        cands[v["best"]].save(rd / f"kf{i}.png")
        if b.get("end_edit"):
            start = cands[v["best"]]
            ends = [gen(b["end_edit"] + " Keep the children, clothes, camera angle and background exactly the same.",
                        [start], 2000 + i * 10 + k) for k in range(3)]
            for k, e in enumerate(ends):
                e.save(rd / f"end{i}_c{k}.png")
            ve = judge.pick(f"end{i}", b["end_edit"], [[start, e] for e in ends])
            if ve["ok"]:
                ends[ve["best"]].save(rd / f"end{i}.png")
        outputs.commit()
    (rd / "judge_keyframes.json").write_text(json.dumps({"notes": judge.notes, "usd": judge.usd}, ensure_ascii=False))
    _log(rd, "keyframes", "L40S", t0, {"judge_usd": round(judge.usd, 4)})
    outputs.commit()
    return {"done": todo}


# ───────────────────────── 2) 영상 ─────────────────────────
@app.function(image=gen_image, gpu="H100", volumes={MODELS: models, OUT: outputs}, secrets=[claude_secret],
              timeout=6000, memory=98304)
def videos(jobs: list[list[str]], takes: int = 1) -> dict:
    """jobs = [[run_id, story], ...]. 큰 영상 모델을 한 번만 올려 여러 이야기를 이어서 만든다 (올리는 데 약 220초)."""
    import torch
    from diffusers import WanImageToVideoPipeline
    from huggingface_hub import hf_hub_download

    t_all = time.time()
    jobs = [j for j in jobs if not all((_rd(j[0]) / f"beat{i}.mp4").exists() for i in range(len(_story(j[1])["beats"])))]
    if not jobs:
        return {"skipped": True}
    pipe = WanImageToVideoPipeline.from_pretrained(VIDEO_MODEL, torch_dtype=torch.bfloat16)
    pipe.load_lora_weights(hf_hub_download(LORA_REPO, f"{LORA_DIR}/high_noise_model.safetensors"), adapter_name="fast")
    pipe.load_lora_weights(hf_hub_download(LORA_REPO, f"{LORA_DIR}/low_noise_model.safetensors"),
                           adapter_name="fast_2", load_into_transformer_2=True)
    pipe.set_adapters(["fast", "fast_2"], adapter_weights=[1.0, 1.0])
    pipe.enable_model_cpu_offload()
    load_s = time.time() - t_all
    print(f"load {load_s:.0f}s")
    done = {}
    for run_id, sid in jobs:
        done[run_id] = _video_story(pipe, run_id, sid, takes, load_s / len(jobs))
    return done


def _video_story(pipe, run_id: str, sid: str, takes: int, load_share: float) -> dict:
    from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait

    import imageio.v3 as iio
    import torch
    from diffusers.utils import export_to_video
    from PIL import Image

    sys.path.insert(0, "/kidlib")
    from take_plan import Plan, kind

    rd, st, t0 = _rd(run_id), _story(sid), time.time()
    beats = st["beats"]
    judge = Judge()
    todo = [i for i in range(len(beats)) if not (rd / f"beat{i}.mp4").exists()]
    plan = Plan(todo, {i for i in todo if beats[i]["start"] == "continue"}, takes)
    shots: dict[tuple[int, int], list] = {}  # 조각마다 심사에 쓸 장면 몇 장만 (맨 뒤가 마지막 장면). 통째로 들면 조각당 0.5GB
    embeds: dict[int, object] = {}
    take_secs: list[int] = []

    def task(i: int) -> str:
        b = beats[i]
        # 입 맞추기는 아래 얼굴을 다시 그리므로 음식·손이 입을 가리면 깨진다 (2026-12-26 호두정과 "와사삭")
        clear = (f" The {b['speaker']}'s mouth stays fully visible the whole time, facing the camera; no food, hand or "
                 "object ever covers it.") if b.get("lipsync") else ""
        return b["motion"] + clear

    def prompt_kw(i: int) -> dict:
        """글은 장면마다 한 번만 읽힌다: 다시 만들 때 글 모델을 GPU에 또 올리지 않는다. 안 되면 글을 그대로 넘긴다."""
        b = beats[i]
        cast = "No children in the shot" if b.get("no_kids") else f"{GIRL_LOCK}; {BOY_LOCK}"
        prompt = f"{cast}. {task(i)} Photorealistic, {st.get('setting', DEFAULT_SETTING)}."
        if i not in embeds:
            try:
                with torch.no_grad():
                    embeds[i] = pipe.encode_prompt(prompt, do_classifier_free_guidance=False, max_sequence_length=512)[0]
            except Exception as e:  # noqa: BLE001
                print("encode_prompt error", str(e)[:200])
                embeds[i] = None
        return {"prompt_embeds": embeds[i]} if embeds[i] is not None else {"prompt": prompt, "negative_prompt": NEGATIVE}

    def last_of(i: int):
        if i in plan.made:
            return shots[(i, plan.best(i))][-1]
        return Image.fromarray(iio.imread(rd / f"beat{i}.mp4")[-1]).convert("RGB")

    def sample(fr) -> list:
        return [_to_img(fr[round(j * (len(fr) - 1) / (JUDGE_FRAMES - 1))]).convert("RGB") for j in range(JUDGE_FRAMES)]

    def make(i: int, k: int) -> list:
        b = beats[i]
        path = rd / f"beat{i}_t{k}.mp4"
        if path.exists():  # 중간에 멈춘 실행을 이어 갈 때: 이미 만든 조각은 다시 만들지 않는다
            return sample(iio.imread(path))
        start = (last_of(i - 1) if b["start"] == "continue" else Image.open(rd / f"kf{i}.png").convert("RGB")).resize((VW, VH))
        end = Image.open(rd / f"end{i}.png").convert("RGB").resize((VW, VH)) if (rd / f"end{i}.png").exists() else None
        t = time.time()
        fr = pipe(image=start, height=VH, width=VW, num_frames=b["sec"] * FPS_SRC + 1,
                  num_inference_steps=4, guidance_scale=1.0, guidance_scale_2=1.0,
                  generator=torch.Generator("cuda").manual_seed(21 + i * 101 + k * 7),
                  **prompt_kw(i), **({"last_image": end} if end is not None else {})).frames[0]
        sec = time.time() - t
        take_secs.append(round(sec))
        plan.cost(k, sec * GPU_PER_S["H100"])
        export_to_video(fr, str(path), fps=FPS_SRC)
        print(f"{path.name} {sec:.0f}s ({'D' if end is not None else 'A'})")
        outputs.commit()
        return sample(fr)

    def review(i: int, k: int) -> dict:
        b = beats[i]
        food = Image.open(f"/cast/{b['food']}").convert("RGB") if b.get("food") else None
        return judge.review(f"beat{i}_t{k}", task(i), shots[(i, k)], food, bool(b.get("no_kids")))

    jobs: dict = {}
    saved: set[int] = set()
    with ThreadPoolExecutor(4) as pool:
        while True:
            for f in [f for f in jobs if f.done()]:
                i, k = jobs.pop(f)
                plan.judged(i, k, f.result())
            for i in todo:
                if i not in saved and plan.made[i] and plan.final(i):
                    plan.close(i)
                    (rd / f"beat{i}.mp4").write_bytes((rd / f"beat{i}_t{plan.best(i)}.mp4").read_bytes())
                    saved.add(i)
                    outputs.commit()
            i = plan.next()
            if i is not None:
                k = plan.started(i)
                shots[(i, k)] = make(i, k)
                jobs[pool.submit(review, i, k)] = (i, k)
            elif jobs:
                wait(jobs, return_when=FIRST_COMPLETED)
            else:
                break
    picks = []
    for i in todo:
        k = plan.best(i)
        v = plan.verdicts[i][k]
        picks.append({"beat": i, "take": f"beat{i}_t{k}.mp4", "ok": v["ok"], "takes": plan.made[i], "defects": v["defects"],
                      "fix": "" if v["ok"] else kind(v), "unjudged": bool(v.get("unjudged")),
                      "mode": "D" if (rd / f"end{i}.png").exists() else "A", "problems": v["problems"]})
    (rd / "judge_videos.json").write_text(json.dumps({"notes": judge.notes, "picks": picks, "usd": judge.usd},
                                                     ensure_ascii=False))
    _log(rd, "videos", "H100", t0 - load_share, {
        "judge_usd": round(judge.usd, 4), "extra_takes": sum(plan.made.values()) - len(todo),
        "retake_usd": round(plan.spent, 3), "load_share_s": round(load_share),
        # 2027-01-01 호두정과는 같은 일에 두 배 느린 컴퓨터가 걸렸다. 무엇이 다른지 알 수 있게 적어 둔다
        "device": torch.cuda.get_device_name(0), "take_secs": take_secs})
    outputs.commit()
    return {"picks": picks}


# ───────────────────────── 3) 목소리 ─────────────────────────
def _norm(s: str) -> str:
    return "".join(ch for ch in s if ch.isalnum())


def _hear(asr, x16, line: str) -> tuple[str, float]:
    """짧은 대사 받아쓰기. 같은 소리도 자르는 방식에 따라 다르게 들린다
    (시금치 v3: 그대로 자르면 '우리부터·써?', 앞뒤에 1초 쉼을 붙이면 '쏙!').
    그대로·쉼 붙여 두 번 듣고 대사와 더 가까운 쪽을 쓴다: 둘 다 틀리면 진짜 발음 문제."""
    import difflib

    import numpy as np

    pad = np.zeros(16000, np.float32)
    best = ("", -1.0)
    for x in (x16, np.concatenate([pad, x16.astype(np.float32), pad])):
        heard = "".join(s.text for s in asr.transcribe(x, language="ko", beam_size=5)[0]).strip()
        sc = difflib.SequenceMatcher(None, _norm(heard), _norm(line)).ratio()
        if sc > best[1]:
            best = (heard, sc)
    return best


VOICE_OK = 0.9  # 받아쓰기가 이만큼 맞으면 합격
VOICE_EXTRA_CFG = [2.5, 1.6, 3.0, 2.0]  # 불합격이면 말투 세기를 바꿔 가며 더 만든다 (최대 4판, L4 한 판 몇 초)


@app.function(image=voice_image, gpu="L4", volumes={MODELS: models, OUT: outputs}, timeout=1800)
def voices(run_id: str, sid: str, takes: int = 3) -> dict:
    import shutil

    import numpy as np
    import soundfile as sf
    import torch
    import torchaudio.functional as AF
    from faster_whisper import WhisperModel
    from voxcpm import VoxCPM

    rd, st, t0 = _rd(run_id), _story(sid), time.time()
    info = json.loads((rd / "voices.json").read_text()) if (rd / "voices.json").exists() else {}
    todo = [i for i, b in enumerate(st["beats"]) if b.get("line") and str(i) not in info]
    if not todo:
        return {"skipped": True}
    cast = Path(f"{OUT}/cast")
    cast.mkdir(exist_ok=True)
    for who in ("girl", "boy"):  # 고정 기준 녹음 (사용자 선택 동생 B·오빠 B, 2026-12-02). 저장소 tools/kid-lab/cast가 원본
        src = Path(f"/cast/ref_{who}.wav")
        if not src.exists():
            raise RuntimeError(f"기준 녹음 tools/kid-lab/cast/ref_{who}.wav가 없어요")
        shutil.copy(src, cast / f"ref_{who}.wav")
    model = VoxCPM.from_pretrained("openbmb/VoxCPM2", load_denoiser=False)
    sr = model.tts_model.sample_rate
    asr = WhisperModel("small", device="cpu", compute_type="int8", download_root=f"{MODELS}/whisper")
    for i in todo:
        b = st["beats"][i]
        cands = []
        plan = [2.0] * takes + VOICE_EXTRA_CFG
        for k, cfg in enumerate(plan):
            if k >= takes and any(c["fits"] and c["score"] >= VOICE_OK for c in cands):
                break  # 합격한 판이 있으면 더 만들지 않는다
            wav = model.generate(text=b["line"], reference_wav_path=str(cast / f"ref_{b['speaker']}.wav"),
                                 cfg_value=cfg, inference_timesteps=10, max_len=min(4096, max(256, len(b["line"]) * 6)))
            wav = np.asarray(wav, dtype=np.float32)
            p = rd / f"line{i}_t{k}.wav"
            sf.write(p, wav, sr)
            x16 = AF.resample(torch.from_numpy(wav), sr, 16000).numpy()
            heard, score = _hear(asr, x16, b["line"])
            db = 20 * np.log10(np.sqrt(np.convolve(wav ** 2, np.ones(sr // 100) / (sr // 100), "valid")) + 1e-9)
            act = np.where(db > db.max() - 30)[0]
            lead = float(act[0] / sr) if len(act) else 0.0
            tail = float(act[-1] / sr) if len(act) else len(wav) / sr
            speech = tail - lead
            fits = speech <= b["sec"] - 0.9
            cands.append({"file": p.name, "cfg": cfg, "heard": heard, "score": round(score, 3), "lead": round(lead, 3),
                          "speech": round(speech, 3), "dur": round(len(wav) / sr, 3), "fits": fits})
        best = max(cands, key=lambda c: (c["fits"], c["score"], -abs(c["speech"] - np.median([x["speech"] for x in cands]))))
        shutil.copy(rd / best["file"], rd / f"line{i}.wav")
        info[str(i)] = {**best, "candidates": cands, "offset": round(max(0.05, (0.25 if b["sec"] <= 3 else 0.5) - best["lead"]), 3)}
        print(i, json.dumps(best, ensure_ascii=False))
        (rd / "voices.json").write_text(json.dumps(info, ensure_ascii=False, indent=1))
        outputs.commit()
    (rd / "voices.json").write_text(json.dumps(info, ensure_ascii=False, indent=1))
    _log(rd, "voices", "L4", t0)
    outputs.commit()
    return {"lines": len(info)}


# ───────────────────────── 4) 립싱크 ─────────────────────────
MP_FACE_DETECTOR = '''
import mediapipe as mp
import numpy as np


class FaceDetector:
    """InsightFace(비상업) 대신 MediaPipe Face Mesh (Apache-2.0)."""

    def __init__(self, device="cuda"):
        self.mesh = mp.solutions.face_mesh.FaceMesh(static_image_mode=False, max_num_faces=1, refine_landmarks=False,
                                                    min_detection_confidence=0.3, min_tracking_confidence=0.3)

    def __call__(self, frame, threshold=0.5):
        img = np.ascontiguousarray(np.asarray(frame).astype(np.uint8))
        h, w = img.shape[:2]
        res = self.mesh.process(img)
        if not res.multi_face_landmarks:
            return getattr(self, "_last", (None, None))
        pts = np.array([[p.x * w, p.y * h] for p in res.multi_face_landmarks[0].landmark])
        a, b = pts[[70, 63, 105, 66, 107]].mean(0), pts[[336, 296, 334, 293, 300]].mean(0)
        left, right = (a, b) if a[0] < b[0] else (b, a)
        lmk = np.zeros((106, 2))
        lmk[[43, 48, 49, 51, 50]] = left
        lmk[101:106] = right
        lmk[[74, 77, 83, 86]] = pts[[1, 4, 5, 195]].mean(0)
        x1, y1 = pts.min(0)
        x2, y2 = pts.max(0)
        self._last = ([int(x1), int(y1), int(x2), int(y2)], lmk)
        return self._last
'''


# 입 맞추기 점수(SyncNet 신뢰도). 시금치 v3는 1.6~4.3: 3.5 밑이면 씨앗·안내 세기를 바꿔 더 돌려 가장 높은 판을 쓴다
# (L4 한 판 약 1분). 안내 세기를 올리면 입이 소리를 더 강하게 따른다.
LIP_OK = 3.5
LIP_TRIES = [(1247, 1.5), (7, 2.0), (42, 2.0)]


@app.function(image=lip_image, gpu="L4", volumes={MODELS: models, OUT: outputs}, timeout=3600)
def lipsync(run_id: str, sid: str) -> dict:
    import re
    import shutil
    import subprocess as sp

    import cv2
    import mediapipe as mp
    import numpy as np
    from huggingface_hub import hf_hub_download

    rd, st, t0 = _rd(run_id), _story(sid), time.time()
    report = json.loads((rd / "lipsync.json").read_text()) if (rd / "lipsync.json").exists() else {}
    todo = [i for i, b in enumerate(st["beats"]) if b.get("line") and b.get("lipsync") and str(i) not in report]
    if not todo:
        return {"skipped": True}
    vinfo = json.loads((rd / "voices.json").read_text())
    ls = "/LatentSync"
    Path(f"{ls}/latentsync/utils/face_detector.py").write_text(MP_FACE_DETECTOR)
    ck = Path(f"{ls}/checkpoints")
    for f in ["latentsync_unet.pt", "whisper/tiny.pt", "auxiliary/syncnet_v2.model", "auxiliary/sfd_face.pth"]:
        p = hf_hub_download("ByteDance/LatentSync-1.6", f)
        (ck / f).parent.mkdir(parents=True, exist_ok=True)
        if not (ck / f).exists():
            shutil.copy(p, ck / f)

    def run(cmd):
        r = sp.run(cmd, shell=True, capture_output=True, text=True)
        if r.returncode:
            print(r.stdout[-2000:], r.stderr[-2000:])
            raise RuntimeError(cmd[:120])
        return r.stdout + r.stderr

    def sync_conf(video, tag):
        out = run(f"cd {ls} && python -m eval.eval_sync_conf --video_path {video} --temp_dir /tmp/sc_{tag}")
        m = re.search(r"SyncNet confidence: ([\d.\-]+)", out)
        return float(m.group(1)) if m else None

    work = Path("/tmp/lip")
    work.mkdir(exist_ok=True)
    for i in todo:
        b = st["beats"][i]
        n, sec = f"b{i}", b["sec"]
        try:
            off_ms = int(vinfo[str(i)]["offset"] * 1000)
            run(f"ffmpeg -y -loglevel error -i {rd}/beat{i}.mp4 -vf 'trim=end_frame={sec * FPS_SRC},setpts=PTS-STARTPTS,"
                f"fps=25' -c:v libx264 -crf 14 -pix_fmt yuv420p {work}/{n}_v25.mp4")
            run(f"ffmpeg -y -loglevel error -i {rd}/line{i}.wav -af 'adelay={off_ms}|{off_ms},apad,atrim=0:{sec}' "
                f"-ac 1 -ar 16000 {work}/{n}_a.wav")
            cap = cv2.VideoCapture(f"{work}/{n}_v25.mp4")
            W, H = int(cap.get(3)), int(cap.get(4))
            det = mp.solutions.face_detection.FaceDetection(model_selection=1, min_detection_confidence=0.3)
            side, boxes, k = SIDE[b["speaker"]], [], 0
            while True:
                ok, fr = cap.read()
                if not ok:
                    break
                if k % 5 == 0:
                    res = det.process(cv2.cvtColor(fr, cv2.COLOR_BGR2RGB))
                    cands = []
                    for d in res.detections or []:
                        bb = d.location_data.relative_bounding_box
                        cands.append((bb.xmin * W, bb.ymin * H, bb.width * W, bb.height * H))
                    half = [c for c in cands if ((c[0] + c[2] / 2) < W / 2) == (side == "left")]
                    if half:
                        boxes.append(max(half, key=lambda c: c[2] * c[3]))
                k += 1
            if not boxes:
                raise RuntimeError("speaker face not found")
            bx = np.array(boxes)
            x1, y1 = bx[:, 0].min(), bx[:, 1].min()
            x2, y2 = (bx[:, 0] + bx[:, 2]).max(), (bx[:, 1] + bx[:, 3]).max()
            cx, cy, bw, bh = (x1 + x2) / 2, (y1 + y2) / 2, (x2 - x1) * 1.9, (y2 - y1) * 2.1
            lo, hi = (0, W * 0.58) if side == "left" else (W * 0.42, W)  # 다른 아이 얼굴이 들어오지 않게
            bw = min(bw, hi - lo)
            cx = min(max(cx, lo + bw / 2), hi - bw / 2)
            cx1, cy1 = int(max(0, cx - bw / 2)) // 2 * 2, int(max(0, cy - bh / 2)) // 2 * 2
            cw, chh = int(min(W - cx1, bw)) // 2 * 2, int(min(H - cy1, bh)) // 2 * 2
            run(f"ffmpeg -y -loglevel error -i {work}/{n}_v25.mp4 -vf crop={cw}:{chh}:{cx1}:{cy1} -c:v libx264 -crf 14 "
                f"{work}/{n}_crop.mp4")
            run(f"ffmpeg -y -loglevel error -i {work}/{n}_crop.mp4 -i {work}/{n}_a.wav -map 0:v -map 1:a -c:v copy "
                f"-c:a aac -shortest {work}/{n}_crop_orig.mp4")
            before = sync_conf(f"{work}/{n}_crop_orig.mp4", f"{n}o")
            tries = []
            for k, (seed, guide) in enumerate(LIP_TRIES):
                if tries and max(t["conf"] for t in tries) >= LIP_OK:
                    break  # 입과 소리가 충분히 맞으면 더 돌리지 않는다
                out = f"{work}/{n}_s{k}.mp4"
                run(f"cd {ls} && python -m scripts.inference --unet_config_path configs/unet/stage2_512.yaml "
                    f"--inference_ckpt_path checkpoints/latentsync_unet.pt --inference_steps 20 "
                    f"--guidance_scale {guide} --enable_deepcache --seed {seed} --video_path {work}/{n}_crop.mp4 "
                    f"--audio_path {work}/{n}_a.wav --video_out_path {out}")
                tries.append({"seed": seed, "guidance": guide, "conf": sync_conf(out, f"{n}s{k}") or -99.0, "file": out})
            top = max(tries, key=lambda t: t["conf"])
            after = top["conf"] if top["conf"] > -99 else None
            use = after is not None and (before is None or after > before)
            if use:
                run(f"ffmpeg -y -loglevel error -i {work}/{n}_v25.mp4 -i {top['file']} -filter_complex "
                    f"'[0:v][1:v]overlay={cx1}:{cy1}:shortest=1[v]' -map '[v]' -c:v libx264 -crf 14 -pix_fmt yuv420p "
                    f"{rd}/beat{i}_lip.mp4")
            report[str(i)] = {"syncnet_before": before, "syncnet_after": after, "used": use, "crop": [cx1, cy1, cw, chh],
                              "tries": [{k: v for k, v in t.items() if k != "file"} for t in tries]}
        except Exception as e:  # noqa: BLE001 — 립싱크가 안 되면 원본 장면으로 (기록만)
            report[str(i)] = {"used": False, "error": str(e)[:300]}
        print(i, json.dumps(report[str(i)]))
        outputs.commit()
    (rd / "lipsync.json").write_text(json.dumps(report, indent=1))
    _log(rd, "lipsync", "L4", t0)
    outputs.commit()
    return report


# ───────────────────────── 5) 합성 + 6) 품질 검사 ─────────────────────────
@app.function(image=check_image, volumes={OUT: outputs}, secrets=[claude_secret], timeout=600)
def mouth_check(run_id: str) -> dict:
    """입을 맞춘 장면의 입 주변이 깨졌는지 눈으로 본다. SyncNet 점수는 소리와 맞는지만 보고 그림이 깨진 것은 모른다.
    깨졌으면 그 장면은 입 맞추기 전 원본을 쓴다. 심사가 안 되면 그대로 두고 기록만 한다."""
    import base64
    import io

    import anthropic
    import imageio.v3 as iio
    from PIL import Image

    rd = _rd(run_id)
    f = rd / "lipsync.json"
    if not f.exists():
        return {"skipped": True}
    report, usd, out = json.loads(f.read_text()), 0.0, {}
    for i, r in report.items():
        lip = rd / f"beat{i}_lip.mp4"
        if not r.get("used") or "mouth" in r or not lip.exists():
            continue
        try:
            x, y, w, h = r["crop"]
            new, old = iio.imread(lip), iio.imread(rd / f"beat{i}.mp4")
            content = []
            for k in range(12):
                a = new[min(len(new) - 1, round(k * (len(new) - 1) / 11))][y:y + h, x:x + w]
                b = old[min(len(old) - 1, round(k * (len(new) - 1) / 11 * FPS_SRC / 25))][y:y + h, x:x + w]
                pair = Image.new("RGB", (w * 2, h))
                pair.paste(Image.fromarray(b), (0, 0))
                pair.paste(Image.fromarray(a), (w, 0))
                buf = io.BytesIO()
                pair.save(buf, "JPEG", quality=88)
                content += [{"type": "text", "text": f"Frame {k}:"},
                            {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg",
                                                         "data": base64.b64encode(buf.getvalue()).decode()}}]
            content.append({"type": "text", "text": (
                "AI-generated video of a fictional child talking. In each frame the left half is before and the right half is "
                "after a lip-sync tool redrew the lower face. Look only at the mouth area in the right halves. Broken means a "
                "viewer would notice: a mouth or dark hole drawn on top of food or a hand, food or fingers fused with lips or "
                "teeth, smeared, doubled or melted lips, or a visible patch edge. An open mouth, teeth, slight softness or a "
                "different mouth shape than on the left is normal. Reply with JSON only: "
                '{"broken": <true|false>, "frames": [<broken frame numbers>], "why": "<short note>"}')})
            m = anthropic.Anthropic().messages.create(model=JUDGE_MODEL, max_tokens=2000,
                                                      messages=[{"role": "user", "content": content}])
            usd += (m.usage.input_tokens * PRICES[JUDGE_MODEL][0] + m.usage.output_tokens * PRICES[JUDGE_MODEL][1]) / 1e6
            text = "".join(c.text for c in m.content if getattr(c, "type", "") == "text")
            r["mouth"] = json.loads(text[text.find("{"): text.rfind("}") + 1])
            if r["mouth"].get("broken") is True:
                r["used"] = False
            out[i] = r["mouth"]
        except Exception as e:  # noqa: BLE001 — 확인이 안 돼도 제작은 계속 (다음 합성 때 다시 본다)
            out[i] = {"error": str(e)[:200]}
        print("mouth", i, json.dumps(out[i], ensure_ascii=False))
    f.write_text(json.dumps(report, indent=1, ensure_ascii=False))
    outputs.commit()
    return {"checked": out, "usd": round(usd, 4)}


@app.function(image=compose_image, cpu=4, memory=8192, volumes={MODELS: models, OUT: outputs}, timeout=1800)
def compose(run_id: str, sid: str, variant: str = "talk") -> dict:
    """variant 'talk': 아이들 대사(목소리·자막·립싱크). 'silent': 대사 없이 음악 + 장면마다 의성어 스티커·효과음.
    같은 장면 영상으로 두 판을 만들어 '말 있음/없음'만 다른 대조군 비교를 한다 (이야기 파일 ab: true)."""
    import re
    import subprocess as sp

    import numpy as np
    from faster_whisper import WhisperModel
    from PIL import Image, ImageDraw, ImageFont

    rd, st, t0 = _rd(run_id), _story(sid), time.time()
    beats, rec = st["beats"], st["recipe"]
    silent = variant == "silent"
    vinfo = {} if silent else json.loads((rd / "voices.json").read_text())
    lip = {} if silent else (json.loads((rd / "lipsync.json").read_text()) if (rd / "lipsync.json").exists() else {})
    FF = "ffmpeg"

    def ff(*args):
        sp.run([FF, "-loglevel", "error", "-y", *args], check=True)

    def font(w, s):
        return ImageFont.truetype(f"/fonts/Pretendard-{w}.otf", s)

    def wrap(d, text, f, maxw):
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

    names = {"girl": ("동생", (255, 214, 102, 235)), "boy": ("오빠", (120, 190, 255, 235))}

    def subtitle_png(text, who, path):
        im = Image.new("RGBA", (VW, VH), (0, 0, 0, 0))
        d = ImageDraw.Draw(im)
        f = font("Bold", 46)
        lines = wrap(d, text, f, VW - 100)
        y = 860 - (len(lines) - 1) * 30
        name, color = names[who]
        tag = font("SemiBold", 28)
        tw = d.textlength(name, font=tag)
        d.rounded_rectangle([VW / 2 - tw / 2 - 16, y - 50, VW / 2 + tw / 2 + 16, y - 8], 18, fill=color)
        d.text((VW / 2, y - 29), name, font=tag, fill=(40, 30, 20), anchor="mm")
        for ln in lines:
            d.text((VW / 2, y + 30), ln, font=f, fill="white", anchor="mm", stroke_width=5, stroke_fill=(20, 20, 20))
            y += 62
        im.save(path)

    def label_png(path):
        im = Image.new("RGBA", (VW, VH), (0, 0, 0, 0))
        d = ImageDraw.Draw(im)
        f = font("SemiBold", 24)
        t = "AI로 만든 가상 인물 영상"
        tw = d.textlength(t, font=f)
        d.rounded_rectangle([24, 96, 24 + tw + 28, 136], 12, fill=(0, 0, 0, 140))
        d.text((38, 116), t, font=f, fill="white", anchor="lm")
        im.save(path)

    def sticker_png(text, who, path):
        # 의성어 스티커: 말하는 아이 색의 둥근 말풍선, 살짝 기울임 (자막 자리와 겹치지 않게 위쪽)
        f = font("ExtraBold", 58)
        tmp = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
        tw = tmp.textlength(text, font=f)
        pad_x, h = 34, 96
        bub = Image.new("RGBA", (int(tw + pad_x * 2 + 12), h + 12), (0, 0, 0, 0))
        d = ImageDraw.Draw(bub)
        fill = names[who][1][:3] + (245,)
        d.rounded_rectangle([6, 6, bub.width - 6, bub.height - 6], 46, fill=fill, outline=(70, 50, 35), width=5)
        d.text((bub.width / 2, bub.height / 2 + 2), text, font=f, fill=(60, 40, 25), anchor="mm")
        bub = bub.rotate(-4 if who == "girl" else 4, expand=True, resample=Image.BICUBIC)
        im = Image.new("RGBA", (VW, VH), (0, 0, 0, 0))
        im.alpha_composite(bub, (int(VW / 2 - bub.width / 2), 300))
        im.save(path)

    def title_png(text, path):
        im = Image.new("RGBA", (VW, VH), (0, 0, 0, 0))
        d = ImageDraw.Draw(im)
        f = font("ExtraBold", 50)
        tw = d.textlength(text, font=f)
        d.rounded_rectangle([VW / 2 - tw / 2 - 30, 168, VW / 2 + tw / 2 + 30, 244], 38, fill=(255, 248, 230, 240),
                            outline=(120, 80, 50), width=4)
        d.text((VW / 2, 206), text, font=f, fill=(110, 60, 30), anchor="mm")
        im.save(path)

    def card_png(path):
        # 재료·분량·순서·원리·꿀팁 글자는 이야기 파일 recipe 그대로 (원본 SAMPLE_RECIPES와 같은지 테스트가 확인)
        import sys
        sys.path.insert(0, "/kidlib")
        from recipe_card import draw_card

        k = st.get("card_photo")
        photo = Image.open(rd / f"kf{k}.png") if k is not None and (rd / f"kf{k}.png").exists() else None
        draw_card(rec, path, "/fonts", photo, tuple(st.get("card_accent", (196, 58, 40))))

    def pcm(path, sr=48000):
        raw = sp.run([FF, "-loglevel", "error", "-i", str(path), "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
                     capture_output=True, check=True).stdout
        return np.frombuffer(raw, np.float32)

    def active_rms_db(x, sr=48000):
        hop = sr // 100
        fr = x[: len(x) // hop * hop].reshape(-1, hop)
        db = 20 * np.log10(np.sqrt((fr ** 2).mean(axis=1)) + 1e-9)
        act = db[db > db.max() - 30]
        return float(20 * np.log10(np.sqrt(np.mean(10 ** (act / 10))) + 1e-9))

    def loud(path):
        r = sp.run([FF, "-hide_banner", "-i", str(path), "-af", "loudnorm=I=-14:TP=-1:LRA=11:print_format=json",
                    "-f", "null", "-"], capture_output=True, text=True).stderr
        return json.loads(r[r.rfind("{"): r.rfind("}") + 1])

    starts = np.cumsum([0] + [b["sec"] for b in beats])
    scene_s = float(starts[-1])
    card_s = st.get("card_sec", CARD_S)
    total = scene_s + card_s
    w = rd / "compose"
    w.mkdir(exist_ok=True)
    label_png(w / "label.png")
    card_png(w / "card.png")

    # 1) 영상: 비트마다 정해진 길이, 32fps (16fps 원본은 정확히 2장씩, 립싱크본 25fps는 fps 변환)
    inputs, fc = [], ""
    for i, b in enumerate(beats):
        lip_ok = lip.get(str(i), {}).get("used") and (rd / f"beat{i}_lip.mp4").exists()
        inputs += ["-i", str(rd / (f"beat{i}_lip.mp4" if lip_ok else f"beat{i}.mp4"))]
        cut = f"trim=duration={b['sec']}" if lip_ok else f"trim=end_frame={b['sec'] * FPS_SRC}"
        pts, crop = "PTS-STARTPTS", ""
        if not lip_ok and b.get("skip_start"):  # 앞부분을 버리고 남은 부분을 조금 느리게 늘려 길이를 지킨다
            sk = float(b["skip_start"])
            cut = f"trim=start={sk}:end={b['sec']}"
            pts = f"(PTS-STARTPTS)*{b['sec'] / (b['sec'] - sk):.4f}"
        if not lip_ok and b.get("crop"):  # [x, y, 너비] 원본 비율 — 9:16 그대로 확대해 가장자리를 뺀다
            cx, cy, cw = b["crop"]
            crop = f"crop=iw*{cw}:iw*{cw}*16/9:iw*{cx}:ih*{cy},"
        pad = f",tpad=stop_mode=clone:stop=2,trim=duration={b['sec']}" if pts != "PTS-STARTPTS" else ""
        fc += f"[{i}:v]setsar=1,{cut},setpts={pts},{crop}fps={FPS_OUT},scale={VW}:{VH}{pad}[c{i}];"
    n = len(beats)
    fc += "".join(f"[c{i}]" for i in range(n)) + f"concat=n={n}:v=1:a=0[base];"
    inputs += ["-i", str(w / "label.png")]
    fc += f"[base][{n}:v]overlay=0:0[v0];"
    cur, idx, lines, cues = "v0", n + 1, [], []
    if st.get("title"):  # 두 판 모두 같은 제목 (대조군 비교에서 대사만 다르게)
        title_png(st["title"], w / "title.png")
        inputs += ["-i", str(w / "title.png")]
        fc += f"[{cur}][{idx}:v]overlay=0:0:enable='between(t,0,2.4)'[tt];"
        cur, idx = "tt", idx + 1
    for i, b in enumerate(beats):
        if silent:
            if b.get("sticker"):
                sticker_png(b["sticker"], b.get("speaker", "girl"), w / f"stk{i}.png")
                inputs += ["-i", str(w / f"stk{i}.png")]
                s0, s1 = float(starts[i]) + 0.25, float(starts[i + 1]) - 0.12
                fc += f"[{cur}][{idx}:v]overlay=0:0:enable='between(t,{s0:.3f},{s1:.3f})'[s{i}];"
                cur, idx = f"s{i}", idx + 1
            if b.get("sfx"):
                cues.append((float(starts[i]) + 0.25, f"/sfx/{b['sfx']}.wav"))
            continue
        if not b.get("line"):
            continue
        vi = vinfo[str(i)]
        subtitle_png(b["line"], b["speaker"], w / f"sub{i}.png")
        inputs += ["-i", str(w / f"sub{i}.png")]
        s0 = float(starts[i]) + vi["offset"] + vi["lead"]
        s1 = min(s0 + vi["speech"] + 0.3, float(starts[i + 1]) - 0.05)
        fc += f"[{cur}][{idx}:v]overlay=0:0:enable='between(t,{s0:.3f},{s1:.3f})'[s{i}];"
        cur, idx = f"s{i}", idx + 1
        lines.append((i, float(starts[i]) + vi["offset"], rd / f"line{i}.wav"))
        if b.get("sfx") and b.get("sfx_at") is not None:  # 대사 판 효과음: 동작 순간에, 대사가 끝난 뒤에만 (받아쓰기 검사 보호)
            at = max(float(b["sfx_at"]), vi["offset"] + vi["lead"] + vi["speech"] + 0.1)
            if at <= b["sec"] - 0.1:
                cues.append((float(starts[i]) + at, f"/sfx/{b['sfx']}.wav"))
    ff(*inputs, "-filter_complex", fc.rstrip(";"), "-map", f"[{cur}]", "-c:v", "libx264", "-pix_fmt", "yuv420p",
       "-r", str(FPS_OUT), "-t", f"{scene_s}", str(w / "scenes.mp4"))
    ff("-loop", "1", "-i", str(w / "card.png"), "-t", str(card_s), "-vf", f"fps={FPS_OUT},format=yuv420p",
       "-c:v", "libx264", "-r", str(FPS_OUT), str(w / "card.mp4"))
    (w / "list.txt").write_text(f"file '{w}/scenes.mp4'\nfile '{w}/card.mp4'\n")
    ff("-f", "concat", "-safe", "0", "-i", str(w / "list.txt"), "-c", "copy", str(w / "video_only.mp4"))

    # 2) 소리: 줄마다 -20dB(말하는 부분) + 8ms 페이드, 배경음 -26dB + 대사 때 더킹, 고정 이득 + 리미터로 -14 LUFS
    bgm = f"/bgm/{st['bgm']}.mp3"
    music_gain = (-22.0 if silent else -26.0) - active_rms_db(pcm(bgm)[: 48000 * 20])
    ain, afc, vl = ["-stream_loop", "-1", "-i", bgm], "", []
    # 절정 직전 음악 비우기 (이야기 파일 hush: [[시작, 끝], ...] 초) — 가장 큰 순간을 살린다
    hush = "".join(f"volume=enable='between(t,{a},{b})':volume=0.2," for a, b in st.get("hush", []))
    if silent:  # 대사 대신 효과음 (-17dB), 음악은 더킹 없이 조금 크게
        for k, (at, wav) in enumerate(cues):
            x = pcm(wav)
            gain, ms = -17.0 - active_rms_db(x), int(at * 1000)
            ain += ["-i", wav]
            afc += (f"[{k + 1}:a]aresample=48000,aformat=channel_layouts=mono,volume={gain:.2f}dB,adelay={ms}|{ms},"
                    f"apad[v{k}];")
            vl.append(f"[v{k}]")
        afc += (f"[0:a]aresample=48000,aformat=channel_layouts=mono,volume={music_gain:.2f}dB,atrim=0:{total},"
                f"{hush}afade=t=out:st={total - 1.5}:d=1.5[m];")
        afc += (f"[m]{''.join(vl)}amix=inputs={len(vl) + 1}:normalize=0,atrim=0:{total},alimiter=limit=0.89:level=false,"
                "aformat=channel_layouts=stereo[mix]")
    for k, (i, at, wav) in enumerate(lines):
        x = pcm(wav)
        gain, d, ms = -20.0 - active_rms_db(x), len(x) / 48000, int(at * 1000)
        ain += ["-i", str(wav)]
        afc += (f"[{k + 1}:a]aresample=48000,aformat=channel_layouts=mono,volume={gain:.2f}dB,afade=t=in:d=0.008,"
                f"afade=t=out:st={d - 0.008:.3f}:d=0.008,adelay={ms}|{ms},apad[v{k}];")
        vl.append(f"[v{k}]")
    if not silent:
        for j, (at, wav) in enumerate(cues):  # 동작 효과음 (-19dB, 대사보다 조금 작게)
            x = pcm(wav)
            gain, ms, k = -19.0 - active_rms_db(x), int(at * 1000), len(lines) + 1 + j
            ain += ["-i", wav]
            afc += (f"[{k}:a]aresample=48000,aformat=channel_layouts=mono,volume={gain:.2f}dB,adelay={ms}|{ms},"
                    f"apad[x{j}];")
            vl.append(f"[x{j}]")
        afc += "".join(vl) + f"amix=inputs={len(vl)}:normalize=0,atrim=0:{total},alimiter=limit=0.89:level=false,asplit=2[vmix][vkey];"
        afc += (f"[0:a]aresample=48000,aformat=channel_layouts=mono,volume={music_gain:.2f}dB,atrim=0:{total},"
                f"{hush}afade=t=out:st={total - 1.5}:d=1.5[m];[m][vkey]sidechaincompress=threshold=0.006:ratio=20:attack=10:"
                f"release=350[md];[vmix][md]amix=inputs=2:normalize=0,atrim=0:{total},aformat=channel_layouts=stereo[mix]")
    ff(*ain, "-filter_complex", afc, "-map", "[mix]", "-ar", "48000", "-c:a", "pcm_f32le", str(w / "premaster.wav"))
    m = loud(w / "premaster.wav")
    gain = -14.0 - float(m["input_i"])
    ff("-i", str(w / "premaster.wav"), "-af", f"volume={gain:.2f}dB,alimiter=limit=0.82:attack=2:release=60:level=false",
       "-ar", "48000", "-c:a", "pcm_f32le", str(w / "master.wav"))
    m2 = loud(w / "master.wav")
    final = rd / (f"kids_{sid}_{variant}.mp4" if st.get("ab") else f"kids_{sid}.mp4")
    ff("-i", str(w / "video_only.mp4"), "-i", str(w / "master.wav"), "-map", "0:v", "-map", "1:a", "-c:v", "copy",
       "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-t", str(total), str(final))

    # 6) 품질 검사: 길이, 소리 크기, 검은 화면·멈춤, 줄마다 받아쓰기 대조(대사 구간만 — 전체 파일은 음악 때문에 틀림)
    warn = []
    probe = sp.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(final)],
                   capture_output=True, text=True).stdout.strip()
    dur = float(probe or 0)
    if abs(dur - total) > 0.3:
        warn.append(f"길이 {dur:.1f}초 (예정 {total:.1f}초)")
    if not -15.5 <= float(m2["input_i"]) <= -12.5:
        warn.append(f"소리 크기 {m2['input_i']} LUFS")
    det = sp.run([FF, "-hide_banner", "-i", str(w / "scenes.mp4"), "-vf",
                  "blackdetect=d=0.3:pix_th=0.08,freezedetect=n=0.002:d=1.5", "-an", "-f", "null", "-"],
                 capture_output=True, text=True).stderr
    blacks, freezes = len(re.findall(r"black_start", det)), len(re.findall(r"freeze_start", det))
    if blacks:
        warn.append(f"검은 화면 {blacks}곳")
    if freezes:
        warn.append(f"멈춘 화면 {freezes}곳 (1.5초 넘게 거의 안 움직임)")
    asr = WhisperModel("small", device="cpu", compute_type="int8", download_root=f"{MODELS}/whisper")
    mix16 = pcm(final, 16000)
    asr_rows = []
    for i, at, _ in lines:
        seg = mix16[int(starts[i] * 16000): int(starts[i + 1] * 16000)]
        heard, sc = _hear(asr, seg, beats[i]["line"])
        asr_rows.append({"beat": i, "line": beats[i]["line"], "heard": heard, "score": round(sc, 2)})
        if sc < 0.6:
            warn.append(f"{i + 1}번 대사가 잘 안 들림 (받아쓰기 '{heard}')")
    jv = json.loads((rd / "judge_videos.json").read_text()) if (rd / "judge_videos.json").exists() else {}
    for p in jv.get("picks", []):
        if p.get("unjudged"):
            warn.append(f"{p['beat'] + 1}번 장면: 자동 심사를 못 함, 눈으로 볼 것 ({p['problems']})")
        if not p["ok"]:
            tip = ", 다시 뽑기보다 장면 글이나 첫 그림을 고칠 것" if p.get("fix") == "script" else ""
            warn.append(f"{p['beat'] + 1}번 장면: 합격한 판 없음, 가장 나은 판을 씀{tip} ({p['problems']})")
    for k, v in lip.items():
        if not v.get("used"):
            warn.append(f"{int(k) + 1}번 장면 립싱크 안 씀 ({v.get('error') or '동기 점수가 나아지지 않음'})")
    _log(rd, "compose", "CPU", t0)
    costs = [json.loads(p.read_text()) for p in sorted(rd.glob("cost_*.json")) if p.name != "cost_compose.json"]
    costs.append(json.loads((rd / "cost_compose.json").read_text()))
    gpu_usd = sum(c["est_usd"] for c in costs)
    judge_usd = sum(c.get("judge_usd", 0) for c in costs)
    summary = {
        "story": sid, "run_id": run_id, "final": final.name, "duration": dur,
        "loudness": {"I": m2["input_i"], "TP": m2["input_tp"], "LRA": m2["input_lra"]},
        "black": blacks, "freeze": freezes, "asr": asr_rows, "lipsync": lip, "picks": jv.get("picks", []),
        "voices": {k: {x: v[x] for x in ("file", "heard", "score", "speech")} for k, v in vinfo.items()},
        "cost": {"stages": costs, "gpu_est_usd": round(gpu_usd, 2), "judge_usd": round(judge_usd, 3),
                 "note": "GPU 비용은 초당 요금표로 낸 추정 (실행 시간 기준). 실제 청구는 Modal 사용량에서 확인"},
        "warnings": warn, "status": "검수 필요" if warn else "자동 검사 통과 (사람 검수 필요)",
        "cast": "캐릭터 시트 (시험 3, tools/kid-lab/cast) — 얼굴 승인 대기",
    }
    summary["variant"] = variant
    (rd / ("summary_silent.json" if silent else "summary.json")).write_text(json.dumps(summary, ensure_ascii=False, indent=1))
    outputs.commit()
    return summary


@app.function(image=modal.Image.debian_slim(), volumes={OUT: outputs})
def clone_run(src: str, dst: str, beats: list[int], lines: list[int] | None = None) -> dict:
    """이전 실행을 복사하되 다시 만들 장면(첫 그림·끝 그림·영상·입 모양)과 완성본·비용 기록은 뺀다.
    lines: 목소리만 다시 만들 대사 번호 (장면 영상은 그대로, 목소리·입 모양만 새로)."""
    import re
    import shutil

    s, d = Path(f"{OUT}/runs/{src}"), Path(f"{OUT}/runs/{dst}")
    if not s.exists():
        raise FileNotFoundError(src)
    if d.exists():
        return {"exists": True}
    d.mkdir(parents=True)
    lines = lines or []
    pat = re.compile(r"^(kf|end|beat)(" + "|".join(map(str, beats)) + r")[_.]") if beats else None
    lpat = re.compile(r"^(line(" + "|".join(map(str, lines)) + r")[_.]|beat(" + "|".join(map(str, lines)) + r")_lip\.)") \
        if lines else None
    kept = []
    for f in s.iterdir():
        skip = (pat and pat.match(f.name)) or (lpat and lpat.match(f.name))
        if f.is_file() and not skip and not f.name.startswith(("cost_", "kids_", "summary", "judge_")):
            shutil.copy2(f, d / f.name)
            kept.append(f.name)
    if (d / "lipsync.json").exists():
        rep = json.loads((d / "lipsync.json").read_text())
        (d / "lipsync.json").write_text(json.dumps({k: v for k, v in rep.items() if int(k) not in beats + lines}, indent=1))
    if lines and (d / "voices.json").exists():
        rep = json.loads((d / "voices.json").read_text())
        (d / "voices.json").write_text(json.dumps({k: v for k, v in rep.items() if int(k) not in lines},
                                                  ensure_ascii=False, indent=1))
    outputs.commit()
    return {"kept": sorted(kept)}


@app.function(image=modal.Image.debian_slim(), volumes={OUT: outputs})
def fetch(run_id: str, names: list[str]) -> dict[str, bytes]:
    rd = Path(f"{OUT}/runs/{run_id}")
    got = {}
    for n in names:
        p = rd / n if (rd / n).exists() else Path(f"{OUT}/{n}")
        if p.exists():
            got[n] = p.read_bytes()
    return got


@app.local_entrypoint()
def main(story: str = "spinach", run_id: str = "", takes: int = 1, lipsync_on: bool = True,
         redo_from: str = "", redo_beats: str = "", redo_lines: str = "", compose_only: bool = False,
         keyframes_only: bool = False):
    """story는 쉼표로 여러 편 (예: spinach,jeon,egg) — 영상 모델을 한 번만 올려 묶어 만든다.
    redo_from + redo_beats: 이전 실행에서 고른 장면만 다시 (예: --redo-from spinach-49181374429 --redo-beats 1,2,3).
    redo_lines: 장면 영상은 두고 그 대사의 목소리·입 맞추기만 다시 (예: --redo-lines 1,6).
    compose_only: 끝난 실행(run_id)을 GPU 없이 합성만 다시 (이야기 파일의 skip_start·crop 같은 손질 반영)."""
    stories = [x.strip() for x in story.split(",") if x.strip()]
    base = run_id or time.strftime("%Y%m%d-%H%M%S")
    runs = {sid: (base if len(stories) == 1 and run_id else f"{sid}-{base}") for sid in stories}
    if redo_from:
        if len(stories) != 1:
            raise SystemExit("--redo-from은 이야기 하나만")
        beats = [int(x) for x in redo_beats.split(",") if x.strip()]
        lines = [int(x) for x in redo_lines.split(",") if x.strip()]
        print("clone", clone_run.remote(redo_from, runs[stories[0]], beats, lines))
    out = Path(os.environ.get("KIDLAB_OUT", "kidlab-out"))
    out.mkdir(parents=True, exist_ok=True)
    print("runs", runs)
    if compose_only and not run_id:
        raise SystemExit("--compose-only는 끝난 실행의 --run-id가 필요")
    if not compose_only:
        vs = [] if keyframes_only else [voices.spawn(runs[sid], sid) for sid in stories]  # 목소리는 그림·영상과 따로 (동시에)
        for sid, r in zip(stories, list(keyframes.map([runs[s] for s in stories], stories))):
            print("keyframes", sid, r)
        if keyframes_only:  # 첫 그림만 미리 보기. 같은 run_id로 다시 돌리면 이 그림을 그대로 쓴다
            for v in vs:
                v.get()
            for sid in stories:
                n = len(json.loads((HERE / "stories" / f"{sid}.json").read_text())["beats"])
                for name, b in fetch.remote(runs[sid], [f"kf{i}.png" for i in range(n)]).items():
                    (out / f"{sid}_{name}").write_bytes(b)
            return
        print("videos", videos.remote([[runs[sid], sid] for sid in stories], takes))
        for v in vs:
            print("voices", v.get())
    for sid in stories:
        run = runs[sid]
        if lipsync_on and not compose_only:
            print("lipsync", lipsync.remote(run, sid))
        if lipsync_on:
            print("mouth", json.dumps(mouth_check.remote(run), ensure_ascii=False))
        spec = json.loads((HERE / "stories" / f"{sid}.json").read_text())
        variants = ["talk", "silent"] if spec.get("ab") else ["talk"]  # ab: 같은 장면으로 말 있음/없음 두 판
        names = []
        for v in variants:
            summary = compose.remote(run, sid, v)
            print(json.dumps(summary, ensure_ascii=False, indent=1))
            names += [summary["final"], "summary_silent.json" if v == "silent" else "summary.json"]
        names += [f"kf{i}.png" for i, b in enumerate(spec["beats"]) if b["start"] == "keyframe"]
        for n, b in fetch.remote(run, names).items():
            p = out / run / Path(n).name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(b)
            print("saved", p, len(b))
