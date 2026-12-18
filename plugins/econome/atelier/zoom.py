# zoom : découpe une zone d'une image (capture, rendu) et l'agrandit, pour lire un détail sans relire toute l'image.
#   python -I zoom.py image.png x y w h [--fois 2] [--sortie zoom.png]
#   python -I zoom.py image.png --grille [--pas 100]     copie de l'image avec une grille de coordonnées (pour choisir x y w h)
#   python -I zoom.py video.mp4 --images 3 [--sortie planche.png]   N images régulières d'une vidéo en une planche (ffmpeg)
# x y w h en pixels de l'image d'origine ; valeurs entre 0 et 1 = fractions (0.5 0 0.5 0.5 = quart haut droit).
import sys, os, subprocess, tempfile
from PIL import Image, ImageDraw
sys.stdout.reconfigure(encoding='utf-8')

a = sys.argv[1:]
def opt(n, d=None):
    if n in a:
        i = a.index(n); v = a[i + 1] if i + 1 < len(a) and not a[i + 1].startswith('--') else True; return v
    return d
if not a:
    print(__doc__ if __doc__ else open(__file__, encoding='utf-8').read().split('import')[0]); sys.exit(2)
src = a[0]
base, _ = os.path.splitext(src)

if opt('--images'):
    n = int(opt('--images'))
    dur = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', src], capture_output=True, text=True).stdout.strip() or 0)
    tmp = tempfile.mkdtemp(); ims = []
    for i in range(n):
        t = dur * (i + 0.5) / n; f = os.path.join(tmp, f'{i}.png')
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{t:.2f}', '-i', src, '-frames:v', '1', f])
        if os.path.exists(f): ims.append((t, Image.open(f).convert('RGB')))
    h = 540; ims = [(t, im.resize((int(im.width * h / im.height), h))) for t, im in ims]
    W = sum(im.width for _, im in ims) + 10 * (len(ims) - 1)
    pl = Image.new('RGB', (W, h + 24), (40, 40, 40)); d = ImageDraw.Draw(pl); x = 0
    for t, im in ims: pl.paste(im, (x, 24)); d.text((x + 4, 4), f'{t:.1f} s', fill=(230, 230, 230)); x += im.width + 10
    out = opt('--sortie', base + '-images.png'); pl.save(out); print(out, pl.size, f'durée {dur:.1f} s'); sys.exit(0)

im = Image.open(src).convert('RGB')
if opt('--grille'):
    pas = int(opt('--pas', 100)); g = im.copy(); d = ImageDraw.Draw(g)
    for x in range(0, im.width, pas): d.line([(x, 0), (x, im.height)], fill=(255, 0, 80), width=1); d.text((x + 2, 2), str(x), fill=(255, 255, 0))
    for y in range(0, im.height, pas): d.line([(0, y), (im.width, y)], fill=(255, 0, 80), width=1); d.text((2, y + 2), str(y), fill=(255, 255, 0))
    out = opt('--sortie', base + '-grille.png'); g.save(out); print(out, im.size); sys.exit(0)

nums = [float(v) for v in a[1:5]]
if all(v <= 1 for v in nums):
    nums = [nums[0] * im.width, nums[1] * im.height, nums[2] * im.width, nums[3] * im.height]
x, y, w, h = [int(v) for v in nums]
z = im.crop((x, y, min(x + w, im.width), min(y + h, im.height)))
f = float(opt('--fois', 0) or 0) or min(2.0, 1000 / max(z.width, z.height))
if f != 1: z = z.resize((int(z.width * f), int(z.height * f)), Image.LANCZOS)
out = opt('--sortie', f'{base}-zoom-{x}-{y}.png'); z.save(out)
print(out, z.size, f'(zone {x},{y} {w}x{h} de {im.width}x{im.height}, ×{f:.2f})')
