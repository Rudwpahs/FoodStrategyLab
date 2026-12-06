"""시골 아이들 실사풍 장면 시험 (Modal, 공개 모델만).

- 첫 장면 그림: Z-Image Turbo (Apache 2.0)
- 영상: Wan 2.2 I2V A14B (Apache 2.0) + 4단계 고속 LoRA (Apache 2.0)
- 같은 아이 유지: 앞 클립의 마지막 장면을 다음 클립의 첫 장면으로 이어 붙인다.

실사 아이는 모두 지어낸 인물이다. 실제 아이 사진은 입력으로 쓰지 않는다.
레시피 정보(재료·분량·순서)는 여기서 만들지 않는다. 우리 레시피 카드로만 넣는다.

실행 (GitHub Actions의 kid-lab 작업이 부른다):
  modal run tools/kid-lab/kidlab.py --stage download
  modal run tools/kid-lab/kidlab.py --stage images
  modal run tools/kid-lab/kidlab.py --stage video --start <그림 파일 이름>
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

import modal

app = modal.App("matlab-kidlab")
models = modal.Volume.from_name("kidlab-models", create_if_missing=True, version=2)
outputs = modal.Volume.from_name("kidlab-outputs", create_if_missing=True, version=2)
MODELS = "/models"
OUT = "/out"

IMAGE_MODEL = "Tongyi-MAI/Z-Image-Turbo"
VIDEO_MODEL = "Wan-AI/Wan2.2-I2V-A14B-Diffusers"
LORA_REPO = "lightx2v/Wan2.2-Lightning"
LORA_DIR = "Wan2.2-I2V-A14B-4steps-lora-rank64-Seko-V1"

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    .pip_install(
        "torch==2.8.0",
        "diffusers==0.43.0",
        "transformers>=4.51",
        "accelerate",
        "peft",
        "sentencepiece",
        "ftfy",
        "imageio[ffmpeg]",
        "huggingface_hub[hf_transfer]",
        "safetensors",
        "pillow",
    )
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "HF_HOME": f"{MODELS}/hf"})
)

# 지어낸 아이 둘 (다른 계정 캐릭터를 따라 하지 않는다)
CAST = (
    "two adorable Korean siblings: a 4-year-old girl with a short black bob haircut and straight bangs, round cheeks, "
    "wearing a mustard-yellow knit cardigan over a white shirt; and her 6-year-old brother with very short black hair, "
    "wearing a navy padded vest over a grey sweatshirt"
)
OPENING = (
    "Photorealistic vertical photo, natural soft winter morning light. In the courtyard of a traditional Korean hanok "
    "house in the countryside, " + CAST + ". The little girl sits on a low wooden platform (pyeongsang) next to a "
    "wide shallow aluminum basin of clear water with a fresh bunch of green spinach floating in it; she holds a tiny "
    "pink towel and gently dabs the spinach as if giving it a bath, very serious face. Her brother stands a few steps "
    "behind, just arriving. Clay roof tiles, earthen walls, a few dried persimmons hanging, 35mm lens, shallow depth "
    "of field, candid documentary style, sharp faces, high detail."
)
CLIPS = [
    "The little girl gently pats the spinach in the basin with the tiny towel, humming, swaying her head happily like "
    "she is bathing a baby doll. Natural motion, static camera.",
    "The brother walks in quickly, looks into the basin, gasps with wide eyes and shakes his head, pointing at the "
    "spinach. The girl looks up at him, puzzled. Natural motion, static camera.",
    "The brother quickly lifts the dripping spinach up out of the basin with both hands, turns to the side and drops it "
    "into a separate blue plastic bucket full of cold water standing on the ground next to the platform. The girl "
    "watches with wide eyes. Natural motion.",
    "Both children lean over the bucket and peek at the bright green spinach, then the girl claps her hands and "
    "giggles, the brother grins proudly. Natural motion, gentle slow push-in.",
]
NEGATIVE = (
    "cartoon, anime, 3d render, illustration, painting, deformed hands, extra fingers, fused fingers, extra limbs, "
    "distorted face, asymmetric eyes, blurry face, text, subtitles, watermark, logo, steam, fire, knife, injury, "
    "crying, static frame, low quality, jpeg artifacts"
)
W, H = 720, 1280


@app.function(image=image, volumes={MODELS: models}, timeout=3600, cpu=4, memory=16384)
def download() -> str:
    from huggingface_hub import snapshot_download

    t = time.time()
    snapshot_download(IMAGE_MODEL)
    snapshot_download(VIDEO_MODEL)
    try:
        snapshot_download(LORA_REPO, allow_patterns=[f"{LORA_DIR}/*"])
    except Exception as e:  # noqa: BLE001 — 저장소 구조가 바뀌었으면 목록을 보여 준다
        from huggingface_hub import list_repo_files

        print("LoRA 내려받기 실패:", e)
        print("\n".join(list_repo_files(LORA_REPO)[:200]))
        raise
    models.commit()
    return f"download {time.time() - t:.0f}s"


@app.function(image=image, gpu="L40S", volumes={MODELS: models, OUT: outputs}, timeout=1200)
def images(count: int = 6) -> list[str]:
    import torch
    from diffusers import ZImagePipeline

    t0 = time.time()
    pipe = ZImagePipeline.from_pretrained(IMAGE_MODEL, torch_dtype=torch.bfloat16).to("cuda")
    load = time.time() - t0
    names = []
    for seed in range(count):
        t = time.time()
        img = pipe(
            OPENING, height=H, width=W, num_inference_steps=9, guidance_scale=0.0,
            generator=torch.Generator("cuda").manual_seed(1000 + seed),
        ).images[0]
        name = f"opening_{seed}.png"
        img.save(f"{OUT}/{name}")
        names.append(name)
        print(f"{name} {time.time() - t:.1f}s")
    outputs.commit()
    print(json.dumps({"load_s": round(load), "total_s": round(time.time() - t0)}))
    return names


@app.function(image=image, gpu="H100", volumes={MODELS: models, OUT: outputs}, timeout=2400, memory=98304)
def video(start: str, clips: int = 4, steps: int = 4) -> list[str]:
    import torch
    from diffusers import WanImageToVideoPipeline
    from diffusers.utils import export_to_video
    from PIL import Image

    t0 = time.time()
    pipe = WanImageToVideoPipeline.from_pretrained(VIDEO_MODEL, torch_dtype=torch.bfloat16)
    from huggingface_hub import hf_hub_download

    high = hf_hub_download(LORA_REPO, f"{LORA_DIR}/high_noise_model.safetensors")
    low = hf_hub_download(LORA_REPO, f"{LORA_DIR}/low_noise_model.safetensors")
    pipe.load_lora_weights(high, adapter_name="fast")
    pipe.load_lora_weights(low, adapter_name="fast_2", load_into_transformer_2=True)
    pipe.set_adapters(["fast", "fast_2"], adapter_weights=[1.0, 1.0])
    pipe.enable_model_cpu_offload()  # 두 전문가 모델(각 14B)을 번갈아 GPU에 올린다
    load = time.time() - t0
    print(f"load {load:.0f}s")

    # 고른 첫 장면에 맞는 아이 설명 (nat_<번호>_* 는 자연스러운 얼굴 판)
    cast = NATURAL_CASTS[int(start.split("_")[1])] if start.startswith("nat_") else CAST
    frame = Image.open(f"{OUT}/{start}").convert("RGB").resize((W, H))
    names, stats, all_frames = [], [], []
    for i, prompt in enumerate(CLIPS[:clips]):
        t = time.time()
        out = pipe(
            image=frame, prompt=f"{cast}. {prompt} Photorealistic, hanok courtyard, winter morning.",
            negative_prompt=NEGATIVE, height=H, width=W, num_frames=81,
            num_inference_steps=steps, guidance_scale=1.0, guidance_scale_2=1.0,
            generator=torch.Generator("cuda").manual_seed(7 + i),
        ).frames[0]
        name = f"clip_{i + 1}.mp4"
        export_to_video(out, f"{OUT}/{name}", fps=16)
        names.append(name)
        all_frames.extend(out if i == 0 else out[1:])
        last = out[-1]
        frame = last if isinstance(last, Image.Image) else Image.fromarray((last * 255).clip(0, 255).astype("uint8"))
        stats.append(round(time.time() - t, 1))
        print(f"{name} {stats[-1]}s")
        outputs.commit()
    export_to_video(all_frames, f"{OUT}/story.mp4", fps=16)
    names.append("story.mp4")
    outputs.commit()
    print(json.dumps({"load_s": round(load), "clip_s": stats, "total_s": round(time.time() - t0)}))
    return names


# 더 귀엽게 (사용자 요청 2026-12-01): 더 어린 나이, 동그란 얼굴, 큰 눈, 볼살. 다른 계정 캐릭터 생김새는 따라 하지 않는다.
CUTE_FACE = (
    "extremely cute baby-faced features: big round sparkling dark eyes, chubby rosy cheeks, tiny button nose, "
    "soft smooth skin, small rosebud lips"
)
CUTE_CASTS = [
    "two adorable Korean siblings: a 3-year-old toddler girl with short black hair and a tiny red hair clip, wearing a "
    "pastel pink quilted padded jacket; and her 5-year-old brother with a round mushroom haircut, wearing a mustard "
    "knit vest over a cream sweater; both with " + CUTE_FACE,
    "two adorable Korean siblings: a 3-year-old chubby toddler girl wearing a cream knitted bonnet with ear flaps and "
    "a little red padded vest; and her 5-year-old brother wearing a navy pompom beanie and a green quilted jacket; "
    "both with " + CUTE_FACE,
    "two adorable Korean siblings: a 3-year-old toddler girl with two tiny pigtails, wearing a lavender fleece jacket; "
    "and her 5-year-old brother with short soft hair and round cheeks, wearing a brown corduroy padded jacket; both "
    "with " + CUTE_FACE,
]
CUTE_SCENE = (
    "Photorealistic vertical photo, warm soft winter morning light. In the courtyard of a traditional Korean hanok "
    "house in the countryside, {cast}. The little girl kneels on a low wooden platform next to a wide shallow aluminum "
    "basin of clear water with a bunch of fresh green spinach in it; she holds a tiny pink towel and gently pats the "
    "spinach as if giving it a bath, lips pursed in concentration. Her brother stands right behind her, curious. "
    "Clay roof tiles, earthen walls, dried persimmons hanging, 50mm lens, shallow depth of field, candid family "
    "photo, faces in sharp focus, high detail, heartwarming."
)

# 아이 목소리 후보 (VoxCPM2 목소리 설계: 녹음 없이 글 설명으로 만든다). 고른 결과는 나중에 기준 녹음으로 고정한다.
GIRL_VOICES = [
    "a cute 3-year-old Korean toddler girl, very high-pitched, soft, slightly lisping baby voice, cheerful",
    "a sweet 4-year-old Korean little girl, bright and bubbly, high voice, playful sing-song tone",
    "a shy little Korean girl about 4 years old, tiny gentle high voice, speaks slowly and adorably",
]
BOY_VOICES = [
    "a 5-year-old Korean little boy, high childish voice, energetic and serious like a little big brother",
    "a 6-year-old Korean boy, clear young child voice, excited and a bit bossy, fast speech",
    "a cute 5-year-old Korean boy, soft high voice, earnest and surprised",
]
GIRL_LINES = ["시금치야, 목욕하자~ 뽀득뽀득.", "우와, 초록색 됐다!"]
BOY_LINES = ["안 돼! 시금치는 목욕 오래 하면 기운 빠진대!", "찬물에 퐁당!"]

# 자연스럽게 (사용자 피드백 2026-12-02: "무섭게 생겼어, 볼이 이상해"): 볼 홍조·볼살 과장·입 내밀기를 빼고
# 실제 가족사진 같은 자연스러운 얼굴과 밝은 미소로.
NATURAL_FACE = (
    "naturally cute and sweet faces like a real child in a family snapshot: bright friendly eyes, gentle happy smile, "
    "natural healthy skin tone with no blush and no makeup, natural face proportions, soft natural hair"
)
NATURAL_CASTS = [c.replace(CUTE_FACE, NATURAL_FACE).replace("chubby toddler", "toddler").replace(" and round cheeks", "")
                 for c in CUTE_CASTS]
NATURAL_SCENE = (
    "Realistic candid family photo, vertical, soft natural winter morning daylight, true-to-life colors. In the "
    "courtyard of a traditional Korean hanok house in the countryside, {cast}. The little girl kneels on a low wooden "
    "platform next to a wide shallow aluminum basin of clear water with a bunch of fresh green spinach in it; she holds "
    "a tiny pink towel and gently pats the spinach as if giving it a bath, smiling sweetly. Her brother stands right "
    "behind her, looking at the basin with a curious smile. Clay roof tiles, earthen walls, dried persimmons hanging, "
    "medium shot, 50mm lens, natural depth of field, unretouched photo, high detail."
)

# 고른 목소리 (사용자 선택 2026-12-02: 동생 B, 오빠 B). 같은 목소리를 유지하려고 평서문 기준 문장을 한 번 만든 뒤
# 그 녹음을 기준으로 모든 대사를 만든다 (원칙 5: 기준 녹음 문장은 평서문으로 끝난다).
CHOSEN = {
    "girl": (GIRL_VOICES[1], "나는 오늘 오빠랑 마당에서 놀았어요. 아주 재미있었어요."),
    "boy": (BOY_VOICES[1], "나는 동생이랑 마당에서 시금치를 씻었어요. 내가 오빠니까 잘 알아요."),
}
STORY_LINES = [
    ("girl", "시금치, 목욕하자~ 뽀득뽀득."),
    ("boy", "안 돼! 시금치는 목욕 오래 하면 기운 빠진대!"),
    ("boy", "찬물에 퐁당!"),
    ("girl", "우와, 초록색 됐다!"),
]

voice_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    .pip_install("torch==2.8.0", "torchaudio==2.8.0", "voxcpm>=2.0.3", "soundfile", "huggingface_hub[hf_transfer]")
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "HF_HOME": f"{MODELS}/hf"})
)


@app.function(image=image, gpu="L40S", volumes={MODELS: models, OUT: outputs}, timeout=1200)
def cute_images(per_cast: int = 3, natural: bool = False) -> list[str]:
    import torch
    from diffusers import ZImagePipeline

    pipe = ZImagePipeline.from_pretrained(IMAGE_MODEL, torch_dtype=torch.bfloat16).to("cuda")
    names = []
    casts, scene, prefix = (NATURAL_CASTS, NATURAL_SCENE, "nat") if natural else (CUTE_CASTS, CUTE_SCENE, "cute")
    for c, cast in enumerate(casts):
        for k in range(per_cast):
            img = pipe(
                scene.format(cast=cast), height=H, width=W, num_inference_steps=9, guidance_scale=0.0,
                generator=torch.Generator("cuda").manual_seed(2000 + c * 10 + k),
            ).images[0]
            name = f"{prefix}_{c}_{k}.png"
            img.save(f"{OUT}/{name}")
            names.append(name)
    outputs.commit()
    return names


@app.function(image=voice_image, gpu="L4", volumes={MODELS: models, OUT: outputs}, timeout=1800)
def voices(takes: int = 1) -> list[str]:
    import soundfile as sf
    from voxcpm import VoxCPM

    t0 = time.time()
    model = VoxCPM.from_pretrained("openbmb/VoxCPM2", load_denoiser=False)
    print(f"voice load {time.time() - t0:.0f}s")
    names = []
    for who, descs, lines in (("girl", GIRL_VOICES, GIRL_LINES), ("boy", BOY_VOICES, BOY_LINES)):
        for v, desc in enumerate(descs):
            for li, line in enumerate(lines):
                for take in range(takes):
                    t = time.time()
                    wav = model.generate(
                        text=f"({desc}){line}", cfg_value=2.0, inference_timesteps=10,
                        max_len=min(4096, max(256, len(line) * 6)),
                    )
                    name = f"voice_{who}{v}_line{li + 1}_t{take}.wav"
                    sf.write(f"{OUT}/{name}", wav, model.tts_model.sample_rate)
                    names.append(name)
                    print(f"{name} {time.time() - t:.1f}s")
    outputs.commit()
    return names


@app.function(image=voice_image, gpu="L4", volumes={MODELS: models, OUT: outputs}, timeout=1800)
def story_voices(takes: int = 2) -> list[str]:
    import soundfile as sf
    from voxcpm import VoxCPM

    model = VoxCPM.from_pretrained("openbmb/VoxCPM2", load_denoiser=False)
    sr = model.tts_model.sample_rate
    names = []
    refs = {}
    for who, (desc, sentence) in CHOSEN.items():
        wav = model.generate(text=f"({desc}){sentence}", cfg_value=2.0, inference_timesteps=10, max_len=512)
        refs[who] = f"{OUT}/ref_{who}.wav"
        sf.write(refs[who], wav, sr)
        names.append(f"ref_{who}.wav")
    for i, (who, line) in enumerate(STORY_LINES):
        for take in range(takes):
            wav = model.generate(
                text=line, reference_wav_path=refs[who], cfg_value=2.0, inference_timesteps=10,
                max_len=min(4096, max(256, len(line) * 6)),
            )
            name = f"line{i + 1}_{who}_t{take}.wav"
            sf.write(f"{OUT}/{name}", wav, sr)
            names.append(name)
            print(name)
    outputs.commit()
    return names


# ── 여러 레시피 이야기 (2026-12-02) ─────────────────────────────────────────────
# 같은 두 아이(NATURAL_CASTS[1], 1-1 니트 모자)가 계속 나오는 시리즈. 불·기름·칼·뜨거운 물은 아이 장면에 넣지 않는다
# (호두정과처럼 튀기는 요리는 아이 장면으로 쓰지 않는다). 재료·분량·순서는 레시피 카드에서만 보여 준다.
SERIES_CAST = 1
HANOK = ("In the courtyard of a traditional Korean hanok house in the countryside, clay roof tiles, earthen walls, "
         "dried persimmons hanging, soft natural winter daylight")
STORIES = {
    "spinach": {
        "opening": "The little girl kneels on a low wooden platform next to a wide shallow aluminum basin of clear water "
                   "with a bunch of fresh green spinach in it, gently patting the spinach with a tiny pink towel as if "
                   "giving it a bath, smiling sweetly. Right next to the basin on the platform stands a bright blue "
                   "plastic bucket full of cold water. Her brother stands behind her, curious.",
        "clips": [
            "The little girl gently pats the spinach in the basin with the tiny towel, humming and swaying her head "
            "happily like she is bathing a baby doll. Static camera.",
            "The brother looks into the basin, his eyes go wide, he shakes his head and points at the spinach. The girl "
            "looks up at him, puzzled. Static camera.",
            "The brother grabs the spinach out of the basin with both hands and drops it straight into the blue bucket "
            "of cold water next to it with a small splash. The girl watches with her mouth open. Static camera.",
            "Both children lean over the blue bucket and peek at the bright green spinach inside, then the girl claps "
            "her hands and giggles and the brother grins proudly. Gentle slow push-in.",
        ],
        "lines": [("girl", "시금치, 목욕하자~ 뽀득뽀득."), ("boy", "안 돼! 시금치는 목욕 오래 하면 기운 빠진대!"),
                  ("boy", "찬물에 퐁당!"), ("girl", "우와, 초록색 됐다!")],
    },
    "jeon": {
        "opening": "The two children sit at a low wooden table on the hanok wooden floor (maru). On the table is a "
                   "plate of golden crispy kimchi pancakes (kimchijeon) that are already cooked and cooled, and next to "
                   "it an empty round metal cooling rack. The little girl is carefully stacking the pancakes one on top "
                   "of another into a tall tower, very proud. Her brother sits beside her watching. No stove, no fire.",
        "clips": [
            "The little girl carefully places another pancake on top of the tall pancake tower, concentrating, then "
            "smiles proudly with both hands up. Static camera.",
            "The brother gasps, his eyes go wide, and he waves both hands, shaking his head at the pancake tower. The "
            "girl looks at him, puzzled. Static camera.",
            "The brother takes the pancakes off the tower one by one and lays them side by side, not overlapping, on "
            "the round metal cooling rack. The girl watches curiously. Static camera.",
            "Both children each pick up a pancake piece from the rack and take a bite with a loud crunch, then look at "
            "each other with delighted happy faces. Gentle slow push-in.",
        ],
        "lines": [("girl", "전 탑 쌓기! 높이높이~"), ("boy", "안 돼! 전은 겹쳐 두면 눅눅해진대!"),
                  ("boy", "한 장씩 쫙~ 펴 놓자."), ("girl", "바삭바삭! 맛있다!")],
    },
    "egg": {
        "opening": "The two children sit at a low wooden table on the hanok wooden floor (maru). On the table is a "
                   "small bowl of already boiled, cooled white eggs in their shells, and next to it a clear glass bowl "
                   "of water with ice cubes. The little girl holds one egg up close to her face and gently knocks on "
                   "it with one finger, like knocking on a door. Her brother sits beside her watching. No stove, no fire.",
        "clips": [
            "The little girl knocks on the egg with one tiny finger and puts her ear to it as if waiting for someone "
            "to open a door, very serious. Static camera.",
            "The brother giggles, shakes his head, and points at the glass bowl of ice water. The girl looks at him, "
            "curious. Static camera.",
            "The brother holds one whole hard-boiled egg under the ice water in the glass bowl and slowly peels off "
            "small pieces of white eggshell with his fingers; the egg stays whole and solid, smooth white boiled egg "
            "white showing, nothing spills, no yolk, the water stays clear. The girl leans in, watching. Static camera.",
            "The brother lifts out a whole, smooth, perfectly peeled shiny white hard-boiled egg and holds it up "
            "between his fingers; the egg is intact and solid, no yolk visible. The girl gasps with delight and claps "
            "her hands. Gentle slow push-in.",
        ],
        "lines": [("girl", "똑똑, 달걀아. 문 열어 줘."), ("boy", "얼음물에 들어가면 옷을 잘 벗는대!"),
                  ("boy", "물속에서 살살~"), ("girl", "우와, 쏙 벗겨졌다!")],
    },
}


def _story_prompt(sid: str) -> str:
    cast = NATURAL_CASTS[SERIES_CAST]
    return ("Realistic candid family photo, vertical, true-to-life colors. " + HANOK + ", " + cast + ". "
            + STORIES[sid]["opening"] + " Medium shot, 50mm lens, natural depth of field, unretouched photo, high detail.")


@app.function(image=image, gpu="L40S", volumes={MODELS: models, OUT: outputs}, timeout=1200)
def story_openings(ids: list[str], per_story: int = 4) -> list[str]:
    import torch
    from diffusers import ZImagePipeline

    pipe = ZImagePipeline.from_pretrained(IMAGE_MODEL, torch_dtype=torch.bfloat16).to("cuda")
    names = []
    for s, sid in enumerate(ids):
        for k in range(per_story):
            img = pipe(_story_prompt(sid), height=H, width=W, num_inference_steps=9, guidance_scale=0.0,
                       generator=torch.Generator("cuda").manual_seed(3000 + s * 10 + k)).images[0]
            name = f"{sid}_open_{k}.png"
            img.save(f"{OUT}/{name}")
            names.append(name)
    outputs.commit()
    return names


@app.function(image=image, gpu="H100", volumes={MODELS: models, OUT: outputs}, timeout=6000, memory=98304)
def story_videos(picks: dict[str, str], takes: int = 2, steps: int = 4) -> list[str]:
    """이야기마다 클립 4개 × 다시 뽑기 2개. a판은 앞 클립 마지막 장면에서 이어 가고, b판은 같은 시작 장면에서
    다른 씨앗으로 만든다 (어색한 장면이 나오면 컷마다 고른다)."""
    import torch
    from diffusers import WanImageToVideoPipeline
    from diffusers.utils import export_to_video
    from huggingface_hub import hf_hub_download
    from PIL import Image

    t0 = time.time()
    pipe = WanImageToVideoPipeline.from_pretrained(VIDEO_MODEL, torch_dtype=torch.bfloat16)
    pipe.load_lora_weights(hf_hub_download(LORA_REPO, f"{LORA_DIR}/high_noise_model.safetensors"), adapter_name="fast")
    pipe.load_lora_weights(hf_hub_download(LORA_REPO, f"{LORA_DIR}/low_noise_model.safetensors"),
                           adapter_name="fast_2", load_into_transformer_2=True)
    pipe.set_adapters(["fast", "fast_2"], adapter_weights=[1.0, 1.0])
    pipe.enable_model_cpu_offload()
    print(f"load {time.time() - t0:.0f}s")
    cast = NATURAL_CASTS[SERIES_CAST]
    names = []

    def to_img(x):
        return x if isinstance(x, Image.Image) else Image.fromarray((x * 255).clip(0, 255).astype("uint8"))

    for sid, start in picks.items():
        frame = Image.open(f"{OUT}/{start}").convert("RGB").resize((W, H))
        for i, prompt in enumerate(STORIES[sid]["clips"]):
            first = None
            for take in range(takes):
                t = time.time()
                out = pipe(
                    image=frame, prompt=f"{cast}. {prompt} Photorealistic, hanok, winter daylight, natural motion.",
                    negative_prompt=NEGATIVE + ", duplicate, ghosting, double image, two hats, morphing",
                    height=H, width=W, num_frames=81, num_inference_steps=steps, guidance_scale=1.0,
                    guidance_scale_2=1.0, generator=torch.Generator("cuda").manual_seed(11 + i * 7 + take * 101),
                ).frames[0]
                name = f"{sid}_clip{i + 1}_{'ab'[take]}.mp4"
                export_to_video(out, f"{OUT}/{name}", fps=16)
                names.append(name)
                if take == 0:
                    first = out
                print(f"{name} {time.time() - t:.0f}s")
                outputs.commit()
            frame = to_img(first[-1])
    print(f"total {time.time() - t0:.0f}s")
    return names


@app.function(image=voice_image, gpu="L4", volumes={MODELS: models, OUT: outputs}, timeout=1800)
def story_lines(ids: list[str], takes: int = 4) -> list[str]:
    """고정 기준 녹음(ref_girl.wav, ref_boy.wav: 동생 B·오빠 B로 만든 평서문)으로 모든 대사를 만든다."""
    import soundfile as sf
    from voxcpm import VoxCPM

    model = VoxCPM.from_pretrained("openbmb/VoxCPM2", load_denoiser=False)
    sr = model.tts_model.sample_rate
    names = []
    for sid in ids:
        for i, (who, line) in enumerate(STORIES[sid]["lines"]):
            for take in range(takes):
                wav = model.generate(text=line, reference_wav_path=f"{OUT}/ref_{who}.wav", cfg_value=2.0,
                                     inference_timesteps=10, max_len=min(4096, max(256, len(line) * 6)))
                name = f"{sid}_line{i + 1}_{who}_t{take}.wav"
                sf.write(f"{OUT}/{name}", wav, sr)
                names.append(name)
    outputs.commit()
    return names


@app.function(image=image, gpu="H100", volumes={MODELS: models, OUT: outputs}, timeout=3600, memory=98304)
def story_redo(sid: str, clips: list[int], from_video: str, takes: int = 3, steps: int = 4) -> list[str]:
    """어색한 컷만 다시: from_video의 마지막 장면에서 이어 clips(1부터)를 takes판씩 다시 만든다."""
    import imageio.v3 as iio
    import torch
    from diffusers import WanImageToVideoPipeline
    from diffusers.utils import export_to_video
    from huggingface_hub import hf_hub_download
    from PIL import Image

    pipe = WanImageToVideoPipeline.from_pretrained(VIDEO_MODEL, torch_dtype=torch.bfloat16)
    pipe.load_lora_weights(hf_hub_download(LORA_REPO, f"{LORA_DIR}/high_noise_model.safetensors"), adapter_name="fast")
    pipe.load_lora_weights(hf_hub_download(LORA_REPO, f"{LORA_DIR}/low_noise_model.safetensors"),
                           adapter_name="fast_2", load_into_transformer_2=True)
    pipe.set_adapters(["fast", "fast_2"], adapter_weights=[1.0, 1.0])
    pipe.enable_model_cpu_offload()
    frames = iio.imread(f"{OUT}/{from_video}")
    frame = Image.fromarray(frames[-1]).convert("RGB").resize((W, H))
    cast = NATURAL_CASTS[SERIES_CAST]
    names = []
    for i in clips:
        first = None
        for take in range(takes):
            out = pipe(
                image=frame, prompt=f"{cast}. {STORIES[sid]['clips'][i - 1]} Photorealistic, hanok, winter daylight.",
                negative_prompt=NEGATIVE + ", duplicate, ghosting, double image, morphing, broken egg, raw egg, yolk",
                height=H, width=W, num_frames=81, num_inference_steps=steps, guidance_scale=1.0, guidance_scale_2=1.0,
                generator=torch.Generator("cuda").manual_seed(500 + i * 13 + take * 101),
            ).frames[0]
            name = f"{sid}_clip{i}_r{take}.mp4"
            export_to_video(out, f"{OUT}/{name}", fps=16)
            names.append(name)
            first = out if take == 0 else first
            outputs.commit()
        last = first[-1]
        frame = last if isinstance(last, Image.Image) else Image.fromarray((last * 255).clip(0, 255).astype("uint8"))
    return names


# 프레임 보간 (시험 1): Practical-RIFE 4.25 (코드·가중치 MIT). 16 fps 클립을 사이 장면을 계산해 32 fps로.
rife_image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git", "ffmpeg", "unzip")
    .pip_install("torch==2.4.1", "numpy<2", "opencv-python-headless", "imageio[ffmpeg]", "gdown")
    .run_commands(
        "git clone --depth 1 https://github.com/hzwer/Practical-RIFE /rife",
        # 구글 드라이브 하루 한도에 걸리면 다음 판으로: 4.26 → 4.25 → 4.25.lite → 4.22 (모두 같은 MIT 저장소의 공식 링크)
        "cd /tmp && for id in 1gViYvvQrtETBgU1w8axZSsr7YUuw31uy 1ZKjcbmt1hypiFprJPIKW0Tt0lr_2i7bg 1zlKblGuKNatulJNFf5jdB-emp9AqGK05 1qh2DSA9a1eZUTtZG9U9RQKO7N7OaUJ0_; do gdown $id -O rife.zip && break; sleep 5; done && unzip -o -q rife.zip -d rife425",
        "d=$(dirname $(find /tmp/rife425 -name flownet.pkl | head -1)) && mkdir -p /rife/train_log && cp $d/*.py $d/flownet.pkl /rife/train_log/",
    )
)


@app.function(image=rife_image, gpu="L4", volumes={OUT: outputs}, timeout=1800)
def rife(names: list[str]) -> list[str]:
    import sys

    import imageio.v3 as iio
    import numpy as np
    import torch
    from torch.nn import functional as F

    sys.path.insert(0, "/rife")
    from train_log.RIFE_HDv3 import Model

    model = Model()
    model.load_model("/rife/train_log", -1)
    model.eval()
    model.device()
    dev = torch.device("cuda")
    out_names = []
    for n in names:
        frames = iio.imread(f"{OUT}/{n}")  # (N, H, W, 3)
        h, w = frames.shape[1:3]
        ph, pw = ((h - 1) // 128 + 1) * 128, ((w - 1) // 128 + 1) * 128

        def t(x):
            x = torch.from_numpy(x.copy()).to(dev).permute(2, 0, 1).float().unsqueeze(0) / 255.0
            return F.pad(x, (0, pw - w, 0, ph - h))

        res = []
        with torch.no_grad():
            for i in range(len(frames) - 1):
                a, b = t(frames[i]), t(frames[i + 1])
                mid = model.inference(a, b, timestep=0.5, scale=1.0)
                res.append(frames[i])
                res.append((mid[0] * 255.0).clamp(0, 255).byte().permute(1, 2, 0).cpu().numpy()[:h, :w])
        res.append(frames[-1])
        res.append(frames[-1])
        on = n.replace(".mp4", "_rife32.mp4")
        iio.imwrite(f"{OUT}/{on}", np.stack(res), fps=32, codec="libx264", macro_block_size=8)
        out_names.append(on)
        print(on, len(res))
    outputs.commit()
    return out_names


@app.function(image=modal.Image.debian_slim(), volumes={OUT: outputs})
def fetch(names: list[str]) -> dict[str, bytes]:
    return {n: Path(f"{OUT}/{n}").read_bytes() for n in names}


@app.local_entrypoint()
def main(stage: str = "images", start: str = "opening_0.png", clips: int = 4, count: int = 6, picks: str = ""):
    out = Path(os.environ.get("KIDLAB_OUT", "kidlab-out"))
    out.mkdir(parents=True, exist_ok=True)
    if stage == "download":
        print(download.remote())
        return
    if stage == "round2":
        a, b = cute_images.spawn(), voices.spawn()
        names = a.get() + b.get()
    elif stage == "openings":
        names = story_openings.remote(list(STORIES))
    elif stage == "stories":
        chosen = dict(p.split(":") for p in picks.split(",") if p)
        a, b = story_videos.spawn(chosen), story_lines.spawn(list(chosen))
        names = b.get() + a.get()
    elif stage == "rife":
        names = rife.remote(picks.split(","))
    elif stage == "redo":
        sid, idx, src = picks.split(":")
        names = story_redo.remote(sid, [int(x) for x in idx.split("+")], src)
    elif stage == "round3":
        a, b = cute_images.spawn(4, True), story_voices.spawn()
        names = a.get() + b.get()
    elif stage == "images":
        names = images.remote(count)
    else:
        names = video.remote(start, clips)
    for n, b in fetch.remote(names).items():
        (out / n).write_bytes(b)
        print("saved", out / n, len(b))
