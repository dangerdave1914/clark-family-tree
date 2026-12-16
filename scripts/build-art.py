# Builds the heirloom art set: four seasons x (welcome scene, tree-view backdrop) x (computer, phone) x (day, night).
# Run: python3 scripts/build-art.py            -> static/art/v2/<season>/*.webp (served by Cloudflare static assets)
# Source: artwork/source/scene-desk-day-master.png, graded per season by scripts/art_seasons.py.
#   Drop a real painting at artwork/source/scene-<season>.png (same composition) to replace that season's grade.
# Still derived, not painted: the phone scene is a crop of the computer painting, night is a moonlight grade,
# and the tree-view backdrops come from the oak-free left side of the painting.
import numpy as np
from PIL import Image, ImageFilter
import sys,os,json,cv2
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import art_seasons
SRC='artwork/source/scene-desk-day-master.png'; ROOT='static/art/v2'
master=cv2.imread(SRC)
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
def build(im,OUT):
    os.makedirs(OUT,exist_ok=True); W,H=im.size
    def save(img,name): img.save(f'{OUT}/{name}.webp','WEBP',quality=84,method=6)
    # welcome, computer: the painting as painted
    save(im,'scene-desk-day'); save(night(im,glow=(TRUNK_X,ROOT_Y,300)),'scene-desk-night')
    # welcome, phone: a portrait of the oak, centered on the trunk
    cw=round(H*786/1700); x0=max(0,min(W-cw,TRUNK_X-cw//2))
    ph=up(im.crop((x0,0,x0+cw,H)),(786,1700)); save(ph,'scene-phone-day')
    sx=786/cw; save(night(ph,glow=((TRUNK_X-x0)*sx,ROOT_Y*1700/H,300*sx)),'scene-phone-night')
    # tree view: the oak-free left side of the painting, softened like depth of field
    bp=up(im.crop((470-cw,0,470,H)),(786,1700)).filter(ImageFilter.GaussianBlur(4))
    save(bp,'backdrop-phone-day'); save(night(bp),'backdrop-phone-night')
    bh=round(470*900/1600); bd=im.crop((0,430,470,430+bh)).resize((1600,900),Image.LANCZOS).filter(ImageFilter.GaussianBlur(6))
    save(bd,'backdrop-desk-day'); save(night(bd),'backdrop-desk-night')
    return {'scene-desk':{'hero':[TRUNK_X/W, CROWN_Y/H]},'scene-phone':{'hero':[(TRUNK_X-x0)/cw, CROWN_Y/H]}}
total=0
for season in ('spring','summer','fall','winter'):
    own=f'artwork/source/scene-{season}.png'
    src=cv2.imread(own) if os.path.exists(own) else getattr(art_seasons,season)(master)
    im=Image.fromarray(cv2.cvtColor(src,cv2.COLOR_BGR2RGB))
    meta=build(im,f'{ROOT}/{season}')
    size=sum(os.path.getsize(f'{ROOT}/{season}/{f}') for f in os.listdir(f'{ROOT}/{season}')); total+=size
    print(season,'painted' if os.path.exists(own) else 'graded from master',size//1024,'KB')
json.dump(meta,open(f'{ROOT}/meta.json','w'),indent=1); print('total',total//1024,'KB')
