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


# ── 시험 2: 립싱크 (2026-12-07) ─────────────────────────────────────────────────
# LatentSync 1.6 (코드 Apache-2.0, 가중치 OpenRAIL++). 원래 얼굴 찾기에 쓰는 InsightFace 모델은 비상업 전용이라
# MediaPipe Face Mesh(Apache-2.0)로 바꾼다 (LatentSync는 눈썹 가운데 2점 + 코 1점만 쓴다).
# 말하는 아이 얼굴 둘레만 잘라 립싱크하고 원래 화면에 다시 붙인다. 듣는 아이 얼굴은 모델을 거치지 않는다.
LIP_JOBS = [
    {"name": "spinach_best", "clip": "spinach_clip1_a.mp4", "voice": "spinach_line1_girl_t1.wav", "side": "left"},
    {"name": "jeon_best", "clip": "jeon_clip2_a.mp4", "voice": "jeon_line2_boy_t1.wav", "side": "right"},
    {"name": "jeon_hard", "clip": "jeon_clip3_b.mp4", "voice": "jeon_line3_boy_t1.wav", "side": "right"},
    {"name": "egg_hard", "clip": "egg_clip4_r1.mp4", "voice": "egg_line4_girl_t1.wav", "side": "left"},
]
MP_FACE_DETECTOR = '''
import mediapipe as mp
import numpy as np


class FaceDetector:
    """InsightFace 대신 MediaPipe Face Mesh (Apache-2.0)."""

    def __init__(self, device="cuda"):
        self.mesh = mp.solutions.face_mesh.FaceMesh(static_image_mode=False, max_num_faces=1, refine_landmarks=False,
                                                    min_detection_confidence=0.3, min_tracking_confidence=0.3)

    def __call__(self, frame, threshold=0.5):
        img = np.ascontiguousarray(np.asarray(frame).astype(np.uint8))
        h, w = img.shape[:2]
        res = self.mesh.process(img)
        if not res.multi_face_landmarks:
            # 잠깐 못 찾으면 바로 앞 프레임 값을 쓴다 (고개 숙임 등)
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
)


@app.function(image=lip_image, gpu="L4", volumes={MODELS: models, OUT: outputs}, timeout=3600)
def lipsync_test(jobs: list[dict]) -> list[str]:
    import re
    import shutil
    import subprocess as sp

    import cv2
    import mediapipe as mp
    import numpy as np
    from huggingface_hub import hf_hub_download

    ls = "/LatentSync"
    Path(f"{ls}/latentsync/utils/face_detector.py").write_text(MP_FACE_DETECTOR)
    ck = Path(f"{ls}/checkpoints")
    for f in ["latentsync_unet.pt", "whisper/tiny.pt", "auxiliary/syncnet_v2.model", "auxiliary/sfd_face.pth"]:
        p = hf_hub_download("ByteDance/LatentSync-1.6", f)
        (ck / f).parent.mkdir(parents=True, exist_ok=True)
        if not (ck / f).exists():
            shutil.copy(p, ck / f)
    models.commit()

    def run(cmd, **kw):
        r = sp.run(cmd, shell=True, capture_output=True, text=True, **kw)
        if r.returncode:
            print(r.stdout[-3000:], r.stderr[-3000:])
            raise RuntimeError(cmd[:120])
        return r.stdout + r.stderr

    def sync_conf(video):
        out = run(f"cd {ls} && python -m eval.eval_sync_conf --video_path {video} --temp_dir /tmp/sc_{Path(video).stem}")
        m = re.search(r"SyncNet confidence: ([\d.\-]+)", out)
        o = re.search(r"AV offset: (-?\d+)", out)
        return (float(m.group(1)) if m else None, int(o.group(1)) if o else None)

    names, report = [], []
    work = Path("/tmp/lip")
    work.mkdir(exist_ok=True)
    for j in jobs:
        n = j["name"]
        try:
            t0 = time.time()
            # 5초 원본(16fps 80장) → 25fps, 대사는 0.5초 뒤 시작, 길이 5초
            run(f"ffmpeg -y -loglevel error -i {OUT}/{j['clip']} -vf 'trim=end_frame=80,setpts=PTS-STARTPTS,fps=25' "
                f"-c:v libx264 -crf 14 -pix_fmt yuv420p {work}/{n}_v25.mp4")
            run(f"ffmpeg -y -loglevel error -i {OUT}/{j['voice']} -af 'adelay=500|500,apad,atrim=0:5' -ac 1 -ar 16000 "
                f"{work}/{n}_a.wav")
            # 말하는 아이 얼굴 찾기 (MediaPipe 얼굴 감지, 왼쪽/오른쪽으로 고름) → 고정 자르기 상자
            cap = cv2.VideoCapture(f"{work}/{n}_v25.mp4")
            W, H = int(cap.get(3)), int(cap.get(4))
            boxes, i = [], 0
            det = mp.solutions.face_detection.FaceDetection(model_selection=1, min_detection_confidence=0.3)
            while True:
                ok, fr = cap.read()
                if not ok:
                    break
                if i % 5 == 0:
                    res = det.process(cv2.cvtColor(fr, cv2.COLOR_BGR2RGB))
                    cands = []
                    for d in res.detections or []:
                        b = d.location_data.relative_bounding_box
                        cands.append((b.xmin * W, b.ymin * H, b.width * W, b.height * H))
                    # 말하는 아이 쪽 절반에 중심이 있는 얼굴만 (한쪽만 잡힌 장면에서 다른 아이를 고르지 않게)
                    half = [c for c in cands if ((c[0] + c[2] / 2) < W / 2) == (j["side"] == "left")]
                    if half:
                        boxes.append(max(half, key=lambda c: c[2] * c[3]))
                i += 1
            if not boxes:
                raise RuntimeError("speaker face not found")
            bx = np.array(boxes)
            x1, y1 = bx[:, 0].min(), bx[:, 1].min()
            x2, y2 = (bx[:, 0] + bx[:, 2]).max(), (bx[:, 1] + bx[:, 3]).max()
            cx, cy, bw, bh = (x1 + x2) / 2, (y1 + y2) / 2, (x2 - x1) * 1.9, (y2 - y1) * 2.1
            # 상자는 그 아이 쪽 절반 + 화면 폭 8%까지만 (다른 아이 얼굴이 들어오지 않게)
            lo, hi = (0, W * 0.58) if j["side"] == "left" else (W * 0.42, W)
            bw = min(bw, hi - lo)
            cx = min(max(cx, lo + bw / 2), hi - bw / 2)
            cx1, cy1 = int(max(0, cx - bw / 2)) // 2 * 2, int(max(0, cy - bh / 2)) // 2 * 2
            cw = int(min(W - cx1, bw)) // 2 * 2
            chh = int(min(H - cy1, bh)) // 2 * 2
            crop = f"crop={cw}:{chh}:{cx1}:{cy1}"
            run(f"ffmpeg -y -loglevel error -i {work}/{n}_v25.mp4 -vf {crop} -c:v libx264 -crf 14 {work}/{n}_crop.mp4")
            # 립싱크
            run(f"cd {ls} && python -m scripts.inference --unet_config_path configs/unet/stage2_512.yaml "
                f"--inference_ckpt_path checkpoints/latentsync_unet.pt --inference_steps 20 --guidance_scale 1.5 "
                f"--enable_deepcache --seed 1247 --video_path {work}/{n}_crop.mp4 --audio_path {work}/{n}_a.wav "
                f"--video_out_path {work}/{n}_crop_synced.mp4")
            # 원래 화면에 다시 붙이기 + 비교용
            run(f"ffmpeg -y -loglevel error -i {work}/{n}_v25.mp4 -i {work}/{n}_crop_synced.mp4 -filter_complex "
                f"'[0:v][1:v]overlay={cx1}:{cy1}:shortest=1[v]' -map '[v]' -map 1:a -c:v libx264 -crf 16 -c:a aac "
                f"{OUT}/{n}_synced.mp4")
            run(f"ffmpeg -y -loglevel error -i {work}/{n}_v25.mp4 -i {work}/{n}_a.wav -map 0:v -map 1:a -c:v copy "
                f"-c:a aac -shortest {OUT}/{n}_orig.mp4")
            run(f"ffmpeg -y -loglevel error -i {work}/{n}_crop.mp4 -i {work}/{n}_a.wav -map 0:v -map 1:a -c:v copy "
                f"-c:a aac -shortest {work}/{n}_crop_orig.mp4")
            run(f"ffmpeg -y -loglevel error -i {OUT}/{n}_orig.mp4 -i {OUT}/{n}_synced.mp4 -filter_complex "
                f"'[0:v][1:v]hstack=2[v]' -map '[v]' -map 1:a -c:v libx264 -crf 18 -c:a aac {OUT}/{n}_sbs.mp4")
            before, after = sync_conf(f"{work}/{n}_crop_orig.mp4"), sync_conf(f"{work}/{n}_crop_synced.mp4")
            report.append({"name": n, "crop": [cx1, cy1, cw, chh], "syncnet_conf_before": before,
                           "syncnet_conf_after": after, "sec": round(time.time() - t0)})
            names += [f"{n}_synced.mp4", f"{n}_orig.mp4", f"{n}_sbs.mp4"]
        except Exception as e:  # noqa: BLE001 — 한 장면이 실패해도 나머지는 계속
            report.append({"name": n, "error": str(e)[:300]})
        print(json.dumps(report[-1]))
        outputs.commit()
    Path(f"{OUT}/lipsync_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    outputs.commit()
    return names + ["lipsync_report.json"]


@app.function(image=lip_image, cpu=4, memory=8192, volumes={OUT: outputs}, timeout=1800)
def lip_measure(jobs: list[dict]) -> list[str]:
    """시험 2 측정: 두 아이 입 벌림(MediaPipe 입술 점 13·14 거리 ÷ 얼굴 높이 10·152)을 원본·립싱크본에서 프레임마다 재고
    대사 소리 크기와의 상관, 듣는 아이 입 변화량을 계산한다. 말하는 아이 얼굴 확대 비교 영상도 만든다."""
    import subprocess as sp

    import cv2
    import mediapipe as mp
    import numpy as np

    def faces(path):
        cap = cv2.VideoCapture(path)
        W = int(cap.get(3))
        mesh = mp.solutions.face_mesh.FaceMesh(static_image_mode=True, max_num_faces=2, refine_landmarks=False,
                                               min_detection_confidence=0.3)
        rows = []
        while True:
            ok, fr = cap.read()
            if not ok:
                break
            res = mesh.process(cv2.cvtColor(fr, cv2.COLOR_BGR2RGB))
            h, w = fr.shape[:2]
            got = {}
            for lm in res.multi_face_landmarks or []:
                p = np.array([[q.x * w, q.y * h] for q in lm.landmark])
                side = "left" if p[:, 0].mean() < W / 2 else "right"
                face_h = np.linalg.norm(p[10] - p[152]) + 1e-6
                got[side] = (float(np.linalg.norm(p[13] - p[14]) / face_h), p[[13, 14]].mean(0).tolist())
            rows.append(got)
        return rows

    def energy(path, n):
        raw = sp.run(["ffmpeg", "-loglevel", "error", "-i", path, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                     capture_output=True).stdout
        a = np.frombuffer(raw, np.float32)
        hop = 16000 // 25
        e = np.array([np.sqrt(np.mean(a[i * hop:(i + 1) * hop] ** 2)) if (i + 1) * hop <= len(a) else 0 for i in range(n)])
        return e

    def corr(x, y):
        x, y = np.asarray(x, float), np.asarray(y, float)
        m = ~np.isnan(x) & ~np.isnan(y)
        if m.sum() < 10 or np.std(x[m]) == 0 or np.std(y[m]) == 0:
            return None
        return round(float(np.corrcoef(x[m], y[m])[0, 1]), 3)

    report, names = [], []
    for j in jobs:
        n, spk = j["name"], j["side"]
        lis = "right" if spk == "left" else "left"
        o, s = faces(f"{OUT}/{n}_orig.mp4"), faces(f"{OUT}/{n}_synced.mp4")
        k = min(len(o), len(s))
        e = energy(f"{OUT}/{n}_orig.mp4", k)
        ap = lambda rows, side: [r[side][0] if side in r else np.nan for r in rows[:k]]  # noqa: E731
        so, ss, lo, lsy = ap(o, spk), ap(s, spk), ap(o, lis), ap(s, lis)
        # 말하는 동안(소리 > 최대의 15%)만, 대사 전후 0.3초 포함
        speech = e > e.max() * 0.15
        win = np.convolve(speech.astype(float), np.ones(15), "same") > 0
        sel = lambda v: np.where(win, v, np.nan)  # noqa: E731
        lis_change = np.nanmean(np.abs(np.array(lsy) - np.array(lo))) if not np.all(np.isnan(lo)) else None
        report.append({
            "name": n, "speaker": spk, "frames": k,
            "speaker_aperture_vs_speech_corr_orig": corr(sel(so), e), "speaker_aperture_vs_speech_corr_synced": corr(sel(ss), e),
            "speaker_detected_frames_orig": int(np.sum(~np.isnan(so))), "speaker_detected_frames_synced": int(np.sum(~np.isnan(ss))),
            "listener_aperture_mean_abs_change": None if lis_change is None else round(float(lis_change), 4),
            "listener_aperture_vs_speech_corr": corr(sel(lo), e),
            "speaker_aperture_series_orig": [None if np.isnan(v) else round(v, 4) for v in so],
            "speaker_aperture_series_synced": [None if np.isnan(v) else round(v, 4) for v in ss],
            "speech_energy": [round(float(v), 5) for v in e],
        })
        # 말하는 아이 얼굴 확대 비교 영상 (원본 | 립싱크, 소리 포함)
        pts = [r[spk][1] for r in s[:k] if spk in r] or [r[spk][1] for r in o[:k] if spk in r]
        if pts:
            cx, cy = np.median(np.array(pts), axis=0)
            size = 300
            x0 = int(min(max(cx - size / 2, 0), 720 - size)) // 2 * 2
            y0 = int(min(max(cy - size * 0.62, 0), 1280 - size)) // 2 * 2
            crop = f"crop={size}:{size}:{x0}:{y0},scale=360:360"
            sp.run(f"ffmpeg -y -loglevel error -i {OUT}/{n}_orig.mp4 -i {OUT}/{n}_synced.mp4 -filter_complex "
                   f"'[0:v]{crop}[a];[1:v]{crop}[b];[a][b]hstack=2[v]' -map '[v]' -map 1:a -c:v libx264 -crf 18 "
                   f"-c:a aac {OUT}/{n}_facezoom.mp4", shell=True, check=True)
            names.append(f"{n}_facezoom.mp4")
        print(json.dumps({k2: v for k2, v in report[-1].items() if not k2.endswith(("series_orig", "series_synced", "energy"))}))
    Path(f"{OUT}/lip_measure.json").write_text(json.dumps(report))
    outputs.commit()
    return names + ["lip_measure.json"]


# ── 시험 3·4 (2026-12-07): 캐릭터 시트 + 참고 그림 첫 장면, 처음·끝 그림(FLF) + 설정 비교 ─────────────────────
# 그림: FLUX.2 klein 4B (Apache-2.0, 참고 그림 여러 장). 9B는 비상업이라 쓰지 않는다.
KLEIN = "black-forest-labs/FLUX.2-klein-4B"
GIRL_LOCK = ("a 3-year-old Korean toddler girl with a short black bob and straight bangs, wearing a close-fitting cream "
             "ribbed knit bonnet that hugs her head, with ear flaps and a small rounded top and no pompom, its cream ties "
             "tied in a neat bow under her chin, a red quilted padded vest with snap buttons over a cream fleece top")
BOY_LOCK = ("a 5-year-old Korean boy with a short bowl cut, wearing a navy ribbed knit beanie with one navy pompom on top "
            "and an olive-green quilted hooded puffer jacket with snap buttons")
SHEET_VIEWS = {
    "front": "standing, full body, facing the camera",
    "three_quarter": "standing, full body, three-quarter view turned slightly to the left",
    "profile": "standing, full body, side profile view facing left",
    "back": "standing, full body, seen from behind",
    "head": "close-up portrait of the head and shoulders, facing the camera",
}
REALISM = "Realistic candid photo, true-to-life colors, natural soft daylight, unretouched, high detail."
SCENE_OPEN = {
    "spinach": "In a traditional Korean hanok courtyard, the little girl kneels on a low wooden platform next to a wide "
               "aluminum basin of clear water with a bunch of fresh dark-green spinach with pinkish roots, holding a "
               "small soft pink cotton washcloth; a bright blue plastic bucket of clear cold water stands beside the "
               "basin; her brother kneels on her right, both facing the camera, the basin in the middle of the frame.",
    "jeon": "In a traditional Korean hanok courtyard, the two children sit behind a low wooden table; on the table a "
            "plate with a short stack of four thin, plate-wide red-orange kimchi pancakes with visible chopped kimchi "
            "and lacy crispy edges, and an empty round metal cooling rack next to it, both fully in frame in the middle; "
            "the children face the camera.",
    "egg": "In a traditional Korean hanok courtyard, the two children sit behind a low wooden table; on the table a "
           "small bowl with four boiled brown eggs and a clear glass bowl of water with ice cubes, both in the middle of "
           "the frame; the girl holds one brown egg at chest height; the children face the camera.",
}
# 시험 4: 손동작 비트마다 처음·끝 그림
BEATS = {
    "spinach_move": (
        "In a traditional Korean hanok courtyard, the boy kneels by a wide aluminum basin of clear water holding a whole "
        "bunch of fresh dark-green spinach with pinkish roots in both hands just above the water; a bright blue plastic "
        "bucket of clear cold water stands right beside the basin; the girl watches. Basin and bucket in the middle of the frame.",
        "Same scene: the aluminum basin is now empty except clear water; the whole bunch of bright green spinach is inside "
        "the blue bucket of cold water; the boy's hands rest on the bucket rim; the girl smiles.",
        "The boy lifts the whole bunch of spinach out of the basin and puts all of it into the blue bucket of cold water. "
        "The basin is left empty. Natural motion, static camera."),
    "egg_peel": (
        "In a traditional Korean hanok courtyard at a low wooden table, the boy holds one whole boiled brown egg with both "
        "hands fully under the water inside a clear glass bowl of ice water, the girl watches; the glass bowl in the middle "
        "of the frame, close medium shot.",
        "Same scene: the boy holds up a whole smooth glossy white peeled boiled egg above the glass bowl, small brown shell "
        "flakes float in the ice water, the girl claps.",
        "The boy peels the boiled egg under the water with his fingers, small shell flakes come off, then he lifts the whole "
        "smooth peeled egg out. The egg stays whole, no yolk. Natural motion, static camera."),
    "jeon_rack": (
        "In a traditional Korean hanok courtyard at a low wooden table, a plate with a short stack of four thin plate-wide "
        "red-orange kimchi pancakes and an empty round metal cooling rack next to it, both in the middle of the frame; the "
        "boy reaches for the top pancake; the girl watches.",
        "Same scene: the plate is empty and the four red-orange kimchi pancakes lie side by side on the round metal cooling "
        "rack with gaps between them, not overlapping; the boy points at them proudly.",
        "The boy takes the kimchi pancakes from the plate one at a time and lays each one flat on the cooling rack, side "
        "by side, not touching. Natural motion, static camera."),
}
PROFILE_TURN = (
    "The girl kneeling by the basin, facing the camera, smiling.",
    "Same scene: the girl has turned her head to the side to look at her brother, side profile of her face, the bonnet "
    "still close-fitting on her head.",
    "The girl slowly turns her head to look at her brother. The close-fitting bonnet stays the same size. Natural motion.")
VW, VH = 720, 1280


@app.function(image=image, gpu="L40S", volumes={MODELS: models, OUT: outputs}, timeout=2400)
def t34_keyframes() -> list[str]:
    import torch
    from diffusers import Flux2KleinPipeline
    from PIL import Image

    pipe = Flux2KleinPipeline.from_pretrained(KLEIN, torch_dtype=torch.bfloat16).to("cuda")
    models.commit()

    def gen(prompt, refs, seed, w=VW, h=VH):
        kw = {"image": refs} if refs else {}
        return pipe(prompt=prompt, height=h, width=w, guidance_scale=1.0, num_inference_steps=4,
                    generator=torch.Generator("cuda").manual_seed(seed), **kw).images[0]

    names = []
    src = Image.open(f"{OUT}/nat_1_1.png").convert("RGB")  # 사용자가 고른 두 아이 (1-1)
    face_ref = {"girl": src.crop((0, 480, 420, 1280)), "boy": src.crop((300, 420, 720, 1220))}
    sheet = {}
    for kid, lock in (("girl", GIRL_LOCK), ("boy", BOY_LOCK)):
        for view, desc in SHEET_VIEWS.items():
            for seed in (1, 2):
                img = gen(f"Character turnaround reference photo of the same child as in the reference image: {lock}. "
                          f"{desc}. Plain light grey studio background. {REALISM}", [face_ref[kid]], 100 + seed,
                          768, 1024)
                n = f"t3_sheet_{kid}_{view}_{seed}.png"
                img.save(f"{OUT}/{n}")
                names.append(n)
                if seed == 1:
                    sheet[(kid, view)] = img
    refs2 = [sheet[("girl", "front")], sheet[("boy", "front")]]
    who = f"The two children from the reference images: the girl ({GIRL_LOCK}) on the left and the boy ({BOY_LOCK}) on the right."
    for sid, scene in SCENE_OPEN.items():
        for seed in (1, 2):
            n = f"t3_scene_{sid}_{seed}.png"
            gen(f"{who} {scene} Medium shot, 50mm lens. {REALISM}", refs2, 300 + seed).save(f"{OUT}/{n}")
            names.append(n)
    # 옆모습 돌기: 처음 그림(정면) → 끝 그림(옆모습, 시트의 옆모습 참고)
    start = gen(f"{who} {SCENE_OPEN['spinach']} {PROFILE_TURN[0]} {REALISM}", refs2, 401)
    start.save(f"{OUT}/t3_turn_start.png")
    end = gen(f"{who} {PROFILE_TURN[1]} Keep everything else identical to the first reference image. {REALISM}",
              [start, sheet[("girl", "profile")]], 402)
    end.save(f"{OUT}/t3_turn_end.png")
    names += ["t3_turn_start.png", "t3_turn_end.png"]
    for b, (s_txt, e_txt, _) in BEATS.items():
        s_img = gen(f"{who} {s_txt} Medium shot, 50mm lens. {REALISM}", refs2, 500)
        s_img.save(f"{OUT}/t4_{b}_start.png")
        e_img = gen(f"{e_txt} Keep the same children, clothes, camera and background as the first reference image. {REALISM}",
                    [s_img] + refs2, 501)
        e_img.save(f"{OUT}/t4_{b}_end.png")
        names += [f"t4_{b}_start.png", f"t4_{b}_end.png"]
    outputs.commit()
    return names


T4_END_EDITS = {
    "spinach_move": "Edit this photo: remove all the spinach from the boy's hands and from the basin. Put the whole bunch "
                    "of bright green spinach inside the blue bucket, leaves floating in the water of the bucket. The "
                    "aluminum basin now holds only clear water. The boy's hands rest on the rim of the blue bucket. Keep the "
                    "children, clothes, camera angle and background exactly the same.",
    "jeon_rack": "Edit this photo: the white plate is now completely empty. The four red-orange kimchi pancakes lie flat on "
                 "the round metal cooling rack, spread out side by side with clear gaps between them, none overlapping, "
                 "none stacked. The boy points at the rack. Keep the children, clothes, camera angle and background exactly "
                 "the same.",
}


@app.function(image=image, gpu="L40S", volumes={MODELS: models, OUT: outputs}, timeout=1200)
def t4_endfix() -> list[str]:
    import torch
    from diffusers import Flux2KleinPipeline
    from PIL import Image

    pipe = Flux2KleinPipeline.from_pretrained(KLEIN, torch_dtype=torch.bfloat16).to("cuda")
    names = []
    for b, txt in T4_END_EDITS.items():
        start = Image.open(f"{OUT}/t4_{b}_start.png").convert("RGB")
        for seed in (11, 12, 13):
            img = pipe(prompt=txt, image=[start], height=VH, width=VW, guidance_scale=1.0, num_inference_steps=4,
                       generator=torch.Generator("cuda").manual_seed(seed)).images[0]
            n = f"t4_{b}_end_s{seed}.png"
            img.save(f"{OUT}/{n}")
            names.append(n)
    outputs.commit()
    return names


@app.function(image=image, gpu="H100", volumes={MODELS: models, OUT: outputs}, timeout=5400, memory=98304)
def t34_videos(frames: int = 49, extra: bool = False) -> list[str]:
    """시험 4 설정 비교: A=지금(고속 4단계, CFG 1, 처음 그림만) / B=혼합(12단계, 고노이즈는 고속판 없이 CFG 3.5)
    / C=B + 끝 그림(FLF). 시험 3: 옆모습 돌기 (A, C)."""
    import torch
    from diffusers import WanImageToVideoPipeline
    from diffusers.utils import export_to_video
    from huggingface_hub import hf_hub_download
    from PIL import Image

    pipe = WanImageToVideoPipeline.from_pretrained(VIDEO_MODEL, torch_dtype=torch.bfloat16)
    pipe.load_lora_weights(hf_hub_download(LORA_REPO, f"{LORA_DIR}/high_noise_model.safetensors"), adapter_name="fast")
    pipe.load_lora_weights(hf_hub_download(LORA_REPO, f"{LORA_DIR}/low_noise_model.safetensors"),
                           adapter_name="fast_2", load_into_transformer_2=True)
    pipe.enable_model_cpu_offload()
    neg = NEGATIVE + ", plastic, rigid cloth, extra objects, floating objects, duplicate, morphing, yolk, broken egg, pizza, cheese"
    settings = {
        "A": dict(lora=(1.0, 1.0), steps=4, g1=1.0, g2=1.0, flf=False),
        "B": dict(lora=(0.0, 1.0), steps=12, g1=3.5, g2=1.0, flf=False),
        "C": dict(lora=(0.0, 1.0), steps=12, g1=3.5, g2=1.0, flf=True),
    }
    # 끝 그림: 김치전은 다시 만든 판(s13), 시금치는 편집이 세 번 다 실패해 C(끝 그림 방식)를 빼고 A·B만 비교
    end_file = {"spinach_move": None, "egg_peel": "t4_egg_peel_end.png", "jeon_rack": "t4_jeon_rack_end_s13.png"}
    if extra:
        # 빠진 칸: D = A(고속 4단계, CFG 1) + 끝 그림. 씨앗 2개, C도 두 번째 씨앗으로 한 번 더 (n=1 보완)
        settings["D"] = dict(lora=(1.0, 1.0), steps=4, g1=1.0, g2=1.0, flf=True)
        jobs = [(b, BEATS[b][2], f"t4_{b}_start.png", end_file[b], k, sd)
                for b in ("egg_peel", "jeon_rack") for k, sd in (("D", 21), ("D", 22), ("C", 22))]
    else:
        jobs = [(b, BEATS[b][2], f"t4_{b}_start.png", end_file[b], k, 21) for b in BEATS for k in "ABC"
                if not (k == "C" and end_file[b] is None)]
        jobs += [("turn", PROFILE_TURN[2], "t3_turn_start.png", "t3_turn_end.png", k, 21) for k in "AC"]
    names, log = [], []
    for b, motion, s, e, k, sd in jobs:
        st = settings[k]
        pipe.set_adapters(["fast", "fast_2"], adapter_weights=list(st["lora"]))
        t = time.time()
        kw = {"last_image": Image.open(f"{OUT}/{e}").convert("RGB").resize((VW, VH))} if st["flf"] else {}
        out = pipe(image=Image.open(f"{OUT}/{s}").convert("RGB").resize((VW, VH)),
                   prompt=f"{GIRL_LOCK}; {BOY_LOCK}. {motion} Photorealistic, hanok courtyard, winter daylight.",
                   negative_prompt=neg, height=VH, width=VW, num_frames=frames, num_inference_steps=st["steps"],
                   guidance_scale=st["g1"], guidance_scale_2=st["g2"], generator=torch.Generator("cuda").manual_seed(sd),
                   **kw).frames[0]
        n = (f"t4_{b}_{k}.mp4" if sd == 21 else f"t4_{b}_{k}_s{sd}.mp4") if b != "turn" else f"t3_turn_{k}.mp4"
        export_to_video(out, f"{OUT}/{n}", fps=16)
        names.append(n)
        log.append({"clip": n, "sec": round(time.time() - t)})
        print(json.dumps(log[-1]))
        outputs.commit()
    Path(f"{OUT}/t34_log{'_extra' if extra else ''}.json").write_text(json.dumps(log))
    outputs.commit()
    return names + [f"t34_log{'_extra' if extra else ''}.json"]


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
    elif stage == "t34key":
        names = t34_keyframes.remote()
    elif stage == "t4endfix":
        names = t4_endfix.remote()
    elif stage == "t34video":
        names = t34_videos.remote()
    elif stage == "t4extra":
        names = t34_videos.remote(extra=True)
    elif stage == "lipmeasure":
        names = lip_measure.remote(LIP_JOBS)
    elif stage == "lipsync":
        names = lipsync_test.remote(LIP_JOBS)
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
