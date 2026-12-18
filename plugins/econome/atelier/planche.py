# Assemble plusieurs captures côte à côte en une planche réduite (pour juger un design en une image).
# Usage : python -I planche.py sortie.png img1.png img2.png ... [--h 900]
import sys
from PIL import Image
args = [a for a in sys.argv[1:]]
h = 900
if '--h' in args:
    i = args.index('--h'); h = int(args[i + 1]); del args[i:i + 2]
out, imgs = args[0], [Image.open(p).convert('RGB') for p in args[1:]]
imgs = [im.resize((int(im.width * h / im.height), h)) for im in imgs]
W = sum(im.width for im in imgs) + 12 * (len(imgs) - 1)
planche = Image.new('RGB', (W, h), (60, 60, 60))
x = 0
for im in imgs:
    planche.paste(im, (x, 0)); x += im.width + 12
planche.save(out)
print(out, planche.size)
