# Builds the interim heirloom art set from the master painting.
# Run: python3 scripts/build-art.py [master.png] [out_dir]   (defaults: artwork/source/..., public/art)
# Interim pieces: the phone scene is a crop of the computer painting, night is a moonlight grade of the day painting,
# and the tree-view backdrops come from the oak-free left side. Replace each with a real painting when one exists.
import numpy as np
from PIL import Image, ImageFilter
import sys; SRC=sys.argv[1] if len(sys.argv)>1 else 'artwork/source/scene-desk-day-master.png'; OUT=sys.argv[2] if len(sys.argv)>2 else 'public/art'
import os; os.makedirs(OUT,exist_ok=True)
im=Image.open(SRC).convert('RGB'); W,H=im.size
TRUNK_X, ROOT_Y, CROWN_Y = 1000, 795, 520   # in master pixels
def up(img,size): return img.resize(size,Image.LANCZOS).filter(ImageFilter.UnsharpMask(radius=1.2,percent=35,threshold=2))
def night(img, glow=None, stars=True, seed=7):
    a=np.asarray(img).astype(np.float32)/255
    lum=(a*[.299,.587,.114]).sum(2,keepdims=True)
    a=a*.35+lum*.65                                   # desaturate toward moonlight
    a=np.power(a,1.35)                                # deepen shadows
    a=a*np.array([.42,.52,.80])+np.array([.035,.045,.085])  # cool blue moonlight, lifted blacks to ink navy
    h,w=a.shape[:2]; yy,xx=np.mgrid[0:h,0:w]
    v=1-.35*(((xx-w/2)/(w/1.2))**2+((yy-h*.45)/(h/1.1))**2); a*=np.clip(v,.55,1)[...,None]   # soft vignette
    if glow:
        gx,gy,gr=glow; d=np.sqrt(((xx-gx)/gr)**2+((yy-gy)/(gr*.55))**2)
        g=np.clip(1-d,0,1)**2.2; a+=g[...,None]*np.array([.55,.36,.14])*.55   # warm lantern light at the roots
    out=Image.fromarray((np.clip(a,0,1)*255).astype(np.uint8))
    if stars:
        rng=np.random.default_rng(seed); s=Image.new('L',out.size,0); px=s.load()
        for _ in range(int(w*h/9000)):
            x=int(rng.integers(0,w)); y=int(rng.integers(0,int(h*.26)))
            px[x,y]=int(rng.integers(90,200))
        s=s.filter(ImageFilter.GaussianBlur(.7)); st=np.asarray(s).astype(np.float32)[...,None]/255
        o=np.asarray(out).astype(np.float32)/255; o=o+st*np.array([.9,.92,1.0])*.8
        out=Image.fromarray((np.clip(o,0,1)*255).astype(np.uint8))
    return out
def save(img,name):
    img.save(f'{OUT}/{name}.webp','WEBP',quality=84,method=6)   # runtime copies; the master PNG stays the lossless source
# welcome, computer: the master as painted
save(im,'scene-desk-day')
save(night(im,glow=(TRUNK_X,ROOT_Y,300)),'scene-desk-night')
# welcome, phone: a portrait of the oak, centered on the trunk
cw=round(H*786/1700); x0=max(0,min(W-cw,TRUNK_X-cw//2))
ph=up(im.crop((x0,0,x0+cw,H)),(786,1700)); save(ph,'scene-phone-day')
sx=786/cw; save(night(ph,glow=((TRUNK_X-x0)*sx,ROOT_Y*1700/H,300*sx)),'scene-phone-night')
# tree view: the oak-free left side of the painting, softened like depth of field
bp=up(im.crop((470-cw,0,470,H)),(786,1700)).filter(ImageFilter.GaussianBlur(4))
save(bp,'backdrop-phone-day'); save(night(bp),'backdrop-phone-night')
bh=round(470*900/1600); bd=im.crop((0,430,470,430+bh)).resize((1600,900),Image.LANCZOS).filter(ImageFilter.GaussianBlur(6))
save(bd,'backdrop-desk-day'); save(night(bd),'backdrop-desk-night')
import json
meta={'scene-desk':{'hero':[TRUNK_X/W, CROWN_Y/H]},'scene-phone':{'hero':[(TRUNK_X-x0)/cw, CROWN_Y/H]}}
json.dump(meta,open(f'{OUT}/meta.json','w'),indent=1); print(meta)
for f in sorted(os.listdir(OUT)):
    if f.endswith('.webp'): print(f, os.path.getsize(f'{OUT}/{f}')//1024,'KB')
