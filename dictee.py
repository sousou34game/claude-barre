# Dictée du téléphone : serveur Whisper persistant (une requête JSON par ligne sur stdin).
# {"id", "fichier"} → {"id", "texte"} ou {"id", "erreur"}. Le modèle se charge à la 1re dictée
# et le processus s'arrête seul après 10 min sans dictée (la mémoire de la carte graphique est rendue).
import json, os, sys, threading, time

sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")

modele = None
derniere = time.time()


def repondre(d):
    sys.stdout.write(json.dumps(d, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def charger():
    # Whisper d'OpenAI (carte graphique) s'il est là, sinon faster-whisper (léger, tourne bien sur le processeur)
    global modele
    if modele is None:
        try:
            import torch, whisper
            gpu = torch.cuda.is_available()
            m = whisper.load_model("medium" if gpu else "small", device="cuda" if gpu else "cpu")
            modele = lambda f: m.transcribe(f, language="fr", fp16=gpu, initial_prompt=AMORCE)["text"]
        except ImportError:
            from faster_whisper import WhisperModel
            m = WhisperModel("small", device="auto", compute_type="int8")
            modele = lambda f: "".join(s.text for s in m.transcribe(decoder(f), language="fr", initial_prompt=AMORCE, vad_filter=True)[0])
    return modele


AMORCE = "Bonjour Claude, peux-tu m'aider ?"


def decoder(f):
    # audio (m4a de l'iPhone, webm…) → 16 kHz mono : fait ici, le décodeur de faster-whisper casse avec les PyAV récents
    import av, numpy as np
    morceaux = []
    with av.open(f) as c:
        rs = av.AudioResampler(format="s16", layout="mono", rate=16000)
        for trame in c.decode(audio=0):
            morceaux += [x.to_ndarray().reshape(-1) for x in rs.resample(trame)]
        morceaux += [x.to_ndarray().reshape(-1) for x in rs.resample(None)]
    return np.concatenate(morceaux).astype(np.float32) / 32768.0


def veille():
    while True:
        time.sleep(30)
        if time.time() - derniere > 600:
            os._exit(0)


if "--prechauffer" in sys.argv:  # télécharge le modèle une fois (après l'installation automatique)
    charger()
    sys.exit(0)
threading.Thread(target=veille, daemon=True).start()
for ligne in sys.stdin:
    try:
        r = json.loads(ligne)
    except ValueError:
        continue
    derniere = time.time()
    try:
        repondre({"id": r["id"], "texte": charger()(r["fichier"]).strip()})
    except Exception as e:
        repondre({"id": r["id"], "erreur": str(e)[:300]})
    derniere = time.time()
