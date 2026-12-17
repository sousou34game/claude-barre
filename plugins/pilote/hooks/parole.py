# Voix du personnage pilote : petit serveur persistant (lancé par overlay.exe).
# Entrée (stdin, une ligne par réplique) : id<TAB>fichier.mp3<TAB>texte
# Sortie (stdout) : id quand le fichier est prêt, « ! id » en cas d'échec.
import asyncio, sys
import edge_tts

VOIX = "fr-FR-EloiseNeural"   # voix d'enfant, vive et claire

async def dire(id_, fichier, texte):
    try:
        await edge_tts.Communicate(texte, VOIX, rate="+8%", pitch="+0Hz").save(fichier)
        print(id_, flush=True)
    except Exception:
        print("!", id_, flush=True)

def main():
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    boucle = asyncio.new_event_loop()
    for ligne in sys.stdin:
        p = ligne.rstrip("\r\n").split("\t", 2)
        if len(p) == 3 and p[2].strip():
            boucle.run_until_complete(dire(*p))

main()
