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
    global modele
    if modele is None:
        import torch, whisper
        gpu = torch.cuda.is_available()
        modele = whisper.load_model("medium" if gpu else "small", device="cuda" if gpu else "cpu")
    return modele


def veille():
    while True:
        time.sleep(30)
        if time.time() - derniere > 600:
            os._exit(0)


threading.Thread(target=veille, daemon=True).start()
for ligne in sys.stdin:
    try:
        r = json.loads(ligne)
    except ValueError:
        continue
    derniere = time.time()
    try:
        m = charger()
        res = m.transcribe(r["fichier"], language="fr", fp16=m.device.type == "cuda",
                           initial_prompt="Bonjour Claude, peux-tu m'aider ?")
        repondre({"id": r["id"], "texte": res["text"].strip()})
    except Exception as e:
        repondre({"id": r["id"], "erreur": str(e)[:300]})
    derniere = time.time()
