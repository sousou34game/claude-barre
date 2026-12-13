# Serveur de voix persistant (edge-tts) : une requête JSON par ligne sur stdin,
# {"id", "texte", "voix", "debit"} → répond {"id", "fichier"} (mp3) ou {"id", "erreur"}.
import asyncio, json, os, sys, tempfile, threading

import edge_tts

# Windows lit stdin en cp1252 par défaut : « é » arrivait en « Ã© » et la voix disait « copyright »
sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")

DOSSIER = os.path.join(tempfile.gettempdir(), "claude-barre-voix")
os.makedirs(DOSSIER, exist_ok=True)
sortie = threading.Lock()


def repondre(d):
    with sortie:
        sys.stdout.write(json.dumps(d) + "\n")
        sys.stdout.flush()


async def synthese(r):
    f = os.path.join(DOSSIER, f"{os.getpid()}-{r['id']}.mp3")
    erreur = ""
    for _ in range(2):  # un raté réseau passager : on réessaie une fois
        try:
            await edge_tts.Communicate(r["texte"], r.get("voix") or "fr-FR-VivienneMultilingualNeural", rate=r.get("debit") or "+0%").save(f)
            repondre({"id": r["id"], "fichier": f})
            return
        except Exception as e:  # réseau, texte vide…
            erreur = str(e)
    repondre({"id": r["id"], "erreur": erreur})


async def principal():
    boucle = asyncio.get_running_loop()
    while True:
        ligne = await boucle.run_in_executor(None, sys.stdin.readline)
        if not ligne:
            return
        try:
            r = json.loads(ligne)
        except ValueError:
            continue
        boucle.create_task(synthese(r))


asyncio.run(principal())
