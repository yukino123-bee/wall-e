# Draws the fake desktop for the operate harness from a JSON state. Fake only: nothing touches the real screen.
import json, sys
from PIL import Image, ImageDraw, ImageFont
st = json.load(open(sys.argv[1]))
W, H = 1280, 720
im = Image.new('RGB', (W, H), (40, 60, 90))
d = ImageDraw.Draw(im)
try:
    f = ImageFont.truetype('/usr/share/fonts/google-noto/NotoSans-Regular.ttf', 18)
    big = ImageFont.truetype('/usr/share/fonts/google-noto/NotoSans-Regular.ttf', 34)
except Exception:
    f = big = ImageFont.load_default()
d.rectangle([0, 0, W, 28], fill=(0, 0, 0))
d.text((10, 4), 'Activities', fill='white', font=f)
d.text((600, 4), 'Tue 01:40', fill='white', font=f)
# Wall-e chat panel (its own window) on the right
d.rectangle([980, 40, 1270, 700], fill=(25, 25, 35), outline=(120, 120, 200))
d.text((990, 50), 'Wall-e', fill='white', font=f)
d.text((990, 600), 'yes', fill=(200, 200, 255), font=f)
d.rectangle([990, 650, 1200, 690], outline='gray'); d.text((1000, 658), 'Type a message', fill='gray', font=f)
d.rectangle([1210, 650, 1260, 690], fill=(90, 90, 200)); d.text((1222, 658), 'Send', fill='white', font=f)
if st['view'] == 'overview':
    d.rectangle([390, 60, 890, 100], fill='white')
    d.text((400, 68), st['search'] or 'Type to search', fill='black' if st['search'] else 'gray', font=f)
    if 'calc' in st['search'].lower():
        d.rectangle([560, 160, 720, 280], fill=(70, 70, 70))
        d.ellipse([610, 175, 670, 235], fill=(230, 140, 40))
        d.text((585, 245), 'Calculator', fill='white', font=f)
if st['view'] == 'calc':
    d.rectangle([300, 80, 700, 620], fill=(235, 235, 235), outline='black')
    d.rectangle([300, 80, 700, 110], fill=(200, 200, 200)); d.text((310, 85), 'Calculator', fill='black', font=f)
    d.rectangle([320, 130, 680, 200], fill='white'); d.text((330, 145), st['display'] or '0', fill='black', font=big)
    keys = ['7','8','9','/','4','5','6','*','1','2','3','-','0','C','=','+']
    for i, k in enumerate(keys):
        x = 320 + (i % 4) * 92; y = 220 + (i // 4) * 98
        d.rectangle([x, y, x + 80, y + 85], fill=(250, 250, 250), outline='gray')
        d.text((x + 32, y + 25), k, fill='black', font=big)
im.save(sys.argv[2])
