"""아이 얼굴 시안: 옷·모자는 그대로 두고 얼굴 인상만 바꾼 기준 그림 후보를 만든다 (모두 지어낸 인물).

사용자가 고른 시안의 그림을 tools/kid-lab/cast/{girl,boy}_front.png로 바꾸고, produce.py의 GIRL_LOCK·BOY_LOCK에
같은 얼굴 설명을 넣는다. 실행: modal run tools/kid-lab/cast_faces.py (L40S 몇 분)
"""

import os
from pathlib import Path

import modal

HERE = Path(__file__).resolve().parent
app = modal.App("matlab-kidfaces")
models = modal.Volume.from_name("kidlab-models", create_if_missing=True, version=2)
MODELS = "/models"
image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install("torch==2.8.0", "diffusers==0.43.0", "transformers>=4.51", "accelerate", "sentencepiece",
                 "huggingface_hub[hf_transfer]", "safetensors", "pillow")
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1", "HF_HOME": f"{MODELS}/hf"})
    .add_local_dir(HERE / "cast", "/cast")
)

CLOTHES = {
    "girl": ("3-year-old Korean toddler girl wearing a close-fitting cream ribbed knit bonnet with ear flaps, its ties in a "
             "bow under her chin, a red quilted padded vest over a cream fleece top"),
    "boy": ("5-year-old Korean boy wearing a navy ribbed knit beanie with one navy pompom on top and an olive-green "
            "quilted hooded puffer jacket"),
}
FACES = {
    # 1차(2026-12-26): A 볼 빨간 아이(볼이 발진처럼 나와 탈락), B 장난꾸러기, C 옛날 사진 속 아이. D는 B와 C를 섞고 볼은 살짝만
    "D": {
        "girl": "wide flat round sun-tanned country face, puffy cheeks with only a faint natural pink, small single-eyelid eyes, a "
                "snub button nose with a few light freckles, short blunt crooked home-cut bangs, a stubborn, naughty little smirk",
        "boy": "wide round sun-tanned country face, puffy cheeks with only a faint natural pink, small single-eyelid half-moon "
               "eyes, thick eyebrows with one raised, a snub button nose with a few light freckles, ears sticking out a little, "
               "short blunt crooked home-cut fringe, a naughty lopsided grin",
    },
}
REAL = ("Realistic candid photo of an ordinary, plain-looking country child, not a child model, true-to-life colors, natural "
        "skin texture, soft daylight, unretouched, high detail.")


@app.function(image=image, gpu="L40S", volumes={MODELS: models}, timeout=1200)
def faces() -> dict[str, bytes]:
    import io

    import torch
    from diffusers import Flux2KleinPipeline
    from PIL import Image

    pipe = Flux2KleinPipeline.from_pretrained("black-forest-labs/FLUX.2-klein-4B", torch_dtype=torch.bfloat16).to("cuda")
    out: dict[str, bytes] = {}

    def gen(name, prompt, refs, seed, w, h):
        kw = {"image": refs} if refs else {}
        im = pipe(prompt=prompt, height=h, width=w, guidance_scale=1.0, num_inference_steps=4,
                  generator=torch.Generator("cuda").manual_seed(seed), **kw).images[0]
        buf = io.BytesIO()
        im.save(buf, "PNG")
        out[name] = buf.getvalue()
        return im

    old = {k: Image.open(f"/cast/{k}_front.png").convert("RGB") for k in CLOTHES}
    for v, spec in FACES.items():
        pick = {}
        for kid in CLOTHES:
            for s in (1, 2, 3):  # 지금 기준 그림에서 얼굴만 바꾸기 (글로만 만들면 얼굴이 평범해진다)
                im = gen(f"{v}_{kid}_e{s}.png", "Keep the hat, clothes, pose and the plain light grey studio background of the reference "
                         f"photo exactly. Replace the face with a clearly different child's face: {spec[kid]}. {REAL}",
                         [old[kid]], 40 + s, 768, 1024)
                pick.setdefault(kid, im)
        for s in (1, 2, 3):
            gen(f"{v}_pair{s}.png", f"The two children from the reference images: the girl ({CLOTHES['girl']}, with a {spec['girl']}) on "
                f"the left and the boy ({CLOTHES['boy']}, with a {spec['boy']}) on the right. They sit side by side at a low "
                "wooden table in a cozy traditional Korean hanok kitchen, warm window daylight, one thin reddish-orange Korean "
                "kimchi pancake on a round metal cooling rack in front of them; the girl looks at the pancake with a naughty "
                f"grin while the boy eyes her suspiciously. Medium shot, 50mm lens. {REAL}", [pick["girl"], pick["boy"]], 70 + s, 720, 1280)
    return out


@app.local_entrypoint()
def main():
    d = Path(os.environ.get("KIDLAB_OUT", "kidlab-out"))
    d.mkdir(parents=True, exist_ok=True)
    for n, b in faces.remote().items():
        (d / n).write_bytes(b)
        print(n)
