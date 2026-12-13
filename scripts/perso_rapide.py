# Même chose que perso.py mais avec FasterQwen3TTS (graphes CUDA) : ~5x plus rapide. Saute les répliques déjà faites.
import os, sys, numpy as np, soundfile as sf
from faster_qwen3_tts import FasterQwen3TTS
from perso_banque import BANQUE
ICI = os.path.dirname(os.path.abspath(__file__)); D = os.path.join(ICI, "perso")
REF = "Coucou ! Je suis là, je vais t'aider. On y va ensemble ?"
ref = os.path.join(D, "_ref.wav")
m = FasterQwen3TTS.from_pretrained("Qwen/Qwen3-TTS-12Hz-1.7B-Base")
cles = sys.argv[1:] or list(BANQUE)
for cle in cles:
    for i, t in enumerate(BANQUE[cle]):
        ft = os.path.join(D, f"{cle}-{i}.txt")
        if os.path.exists(ft) and open(ft, encoding="utf-8").read() == t: continue
        r = m.generate_voice_clone(text=t, language="French", ref_audio=ref, ref_text=REF)
        w, sr = r[0], r[1]
        if isinstance(w, (list, tuple)): w = w[0]
        w = np.asarray(w, dtype=np.float32).reshape(-1)
        sf.write(os.path.join(D, f"{cle}-{i}.wav"), w, sr)
        open(ft, "w", encoding="utf-8").write(t)
        print(cle, i, t, flush=True)
print("FINI", flush=True)
