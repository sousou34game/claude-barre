# Serveur de voix naturelle locale (Qwen3-TTS accéléré par CUDA graphs, faster-qwen3-tts).
# Même protocole que voix.py : une requête JSON par ligne sur stdin {"id", "texte", "voix"}
# → {"id", "fichier"} (wav) ou {"id", "erreur"}. Annonce {"pret": true} une fois le modèle chauffé.
# Les voix sont des extraits de référence <dossier>/<nom>.wav + <nom>.txt (créés par concevoir.py).
import json, os, sys, tempfile, threading, warnings

warnings.filterwarnings("ignore")
sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")
VOIX = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.expanduser("~"), "claude-barre-voix", "voix")
MODELE = os.environ.get("BARRE_QWEN", "Qwen/Qwen3-TTS-12Hz-1.7B-Base")
DOSSIER = os.path.join(tempfile.gettempdir(), "claude-barre-voix")
os.makedirs(DOSSIER, exist_ok=True)
sortie = threading.Lock()


def repondre(d):
    with sortie:
        sys.stdout.write(json.dumps(d) + "\n")
        sys.stdout.flush()


import soundfile as sf  # noqa: E402
from faster_qwen3_tts import FasterQwen3TTS  # noqa: E402

# la sortie des bibliothèques ne doit pas polluer le protocole
_stdout, sys.stdout = sys.stdout, sys.stderr
modele = FasterQwen3TTS.from_pretrained(MODELE)


def ref(nom):
    a = os.path.join(VOIX, nom + ".wav")
    return a, open(os.path.join(VOIX, nom + ".txt"), encoding="utf-8").read().strip()


# chauffe : capture des graphes CUDA + extraits de référence en cache
for n in sorted(f[:-4] for f in os.listdir(VOIX) if f.endswith(".txt")):
    try:
        a, t = ref(n)
        modele.generate_voice_clone(text="Bonjour.", language="French", ref_audio=a, ref_text=t)
    except Exception as e:
        print("chauffe", n, e, file=sys.stderr)
sys.stdout = _stdout
repondre({"pret": True})

# la barre écrit dans ce fichier le plus petit id encore voulu (l'utilisateur a coupé la voix / relancé une demande)
ANNULE = sys.argv[2] if len(sys.argv) > 2 else os.path.join(DOSSIER, "annule.txt")


def annule(i):
    try:
        return i < int(open(ANNULE).read().strip() or 0)
    except (OSError, ValueError):
        return False


# chaque phrase est envoyée par morceaux (~0,8 s de son) dès qu'ils sont calculés : la voix démarre presque tout de suite
for ligne in sys.stdin:  # lu seulement une fois prêt (avant, la barre parle avec edge)
    try:
        r = json.loads(ligne)
    except ValueError:
        continue
    i = r.get("id")
    if annule(i):
        repondre({"id": i, "fin": True})
        continue
    try:
        a, t = ref(r.get("voix") or "malik")
        _stdout, sys.stdout = sys.stdout, sys.stderr
        k = 0
        try:
            for w, sr, _ in modele.generate_voice_clone_streaming(text=r["texte"], language="French", ref_audio=a, ref_text=t, chunk_size=10):
                if annule(i):
                    break
                f = os.path.join(DOSSIER, f"q{os.getpid()}-{i}-{k}.wav")
                sf.write(f, w, sr)
                sys.stdout = _stdout
                repondre({"id": i, "morceau": f})
                sys.stdout = sys.stderr
                k += 1
        finally:
            sys.stdout = _stdout
        repondre({"id": i, "fin": True})
    except Exception as e:
        repondre({"id": i, "erreur": str(e)})
