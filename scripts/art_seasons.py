# Seasonal grades of the master painting (one painting, four seasons). Used by scripts/build-art.py.
# A real painting at artwork/source/scene-<season>.png replaces the grade for that season.
import cv2,numpy as np,sys
def noise(h,w,scale,seed):
    r=np.random.default_rng(seed).random((max(2,h//scale),max(2,w//scale))).astype(np.float32)
    return cv2.resize(r,(w,h),interpolation=cv2.INTER_CUBIC)
def masks(im):
    hsv=cv2.cvtColor(im,cv2.COLOR_BGR2HSV).astype(np.float32);H,S,V=cv2.split(hsv);h,w=H.shape
    leaf=np.clip((H-19)/5,0,1)*np.clip((50-H)/6,0,1)*np.clip((S-55)/40,0,1)
    yy=np.mgrid[0:h,0:w][0]/h
    leaf*=np.clip((yy-.28)/.04,0,1)
    leaf=cv2.GaussianBlur(leaf,(0,0),1.0)
    ground=np.clip((yy-.80)/.06,0,1)          # foreground meadow
    sky=np.clip((.33-yy)/.05,0,1)*(1-leaf)
    return hsv,leaf,ground,sky,yy
def recolor(hsv,mask,hue,sat_mul,val_mul,hue_mix=1.0):
    H,S,V=cv2.split(hsv.copy())
    H=H*(1-mask*hue_mix)+hue*mask*hue_mix
    S=S*(1+(sat_mul-1)*mask); V=V*(1+(val_mul-1)*mask)
    return cv2.merge([H,np.clip(S,0,255),np.clip(V,0,255)])
def tobgr(hsv): return cv2.cvtColor(hsv.astype(np.uint8),cv2.COLOR_HSV2BGR)
def autumn(im):
    hsv,leaf,ground,sky,yy=masks(im);h,w=leaf.shape
    n=noise(h,w,40,3); n2=noise(h,w,9,5)
    hue=4+n*11+(n2-.5)*4                       # russet (4) .. amber (15)
    canopy=leaf*(1-ground*.6)
    out=recolor(hsv,canopy,hue,1.18,.96)
    grass=leaf*ground
    out=recolor(out,grass,np.full_like(hue,16)+(n2-.5)*3,.78,1.0,.85)   # straw-gold meadow
    bgr=tobgr(out).astype(np.float32)
    bgr=bgr*np.array([.95,.98,1.04])           # warmer light overall
    return np.clip(bgr,0,255).astype(np.uint8)
def spring(im):
    hsv,leaf,ground,sky,yy=masks(im)
    H,S,V=cv2.split(hsv); H=H+leaf*8; S=S*(1+.05*leaf); V=V*(1+.09*leaf)
    out=tobgr(cv2.merge([H,np.clip(S,0,255),np.clip(V,0,255)])).astype(np.float32)
    return np.clip(out*np.array([1.02,1.01,.99]),0,255).astype(np.uint8)
def summer(im):
    hsv,leaf,ground,sky,yy=masks(im)
    H,S,V=cv2.split(hsv); H=H+leaf*4; S=S*(1+.16*leaf); V=V*(1-.10*leaf)
    return tobgr(cv2.merge([H,np.clip(S,0,255),np.clip(V,0,255)]))
def winter(im):
    hsv,leaf,ground,sky,yy=masks(im);h,w=leaf.shape
    H,S,V=cv2.split(hsv)
    xx=np.mgrid[0:h,0:w][1]/w
    f=im.astype(np.float32)/255
    lum=(f*[.114,.587,.299]).sum(2)
    n=noise(h,w,7,11)
    # bark: warm brown, not leafy, inside the oak's column -> never snowed over, only dusted
    bark=np.clip((20-H)/4,0,1)*np.clip((S-30)/30,0,1)*(1-leaf)*np.clip((yy-.45)/.05,0,1)*np.clip(1-np.abs(xx-.6)/.12,0,1)
    bark=cv2.GaussianBlur(bark,(0,0),3)
    # oaks hold dry russet leaves through winter: dull, thin brown canopy
    canopy=leaf*(1-ground)
    hs=recolor(hsv,canopy,np.full((h,w),11,np.float32)+(n-.5)*4,.62,.74)
    f2=tobgr(hs).astype(np.float32)/255
    lb=cv2.GaussianBlur(lum,(0,0),1.2)
    detail=lum-cv2.GaussianBlur(lum,(0,0),5)
    snowtop=np.clip((lb-.55)/.25,0,1)*canopy*.7
    field=np.clip((yy-.63)/.06,0,1)
    snowfield=np.clip(field*(.35+1.0*leaf+.45*ground),0,1)*(1-bark*.85)
    dust=np.clip((lb-.6)/.2,0,1)*bark*.45            # light dusting on the root flare
    snow=np.clip(np.maximum(np.maximum(snowtop,snowfield),dust),0,1)
    snow=snow*(.85+.3*n); snow=np.clip(snow,0,1)[...,None]
    shade=np.clip(cv2.GaussianBlur(lum,(0,0),2.5)*1.15+detail[...,None][...,0]*2.2,0,1)[...,None]
    depth=np.clip((yy-.63)/.3,0,1)[...,None]            # distance: snow sits greyer and bluer far away
    snowcol=np.array([.93,.90,.87])*(.58+.38*shade)+np.array([.09,.03,-.02])*(1-shade)
    snowcol=snowcol*(.9+.1*depth)+np.array([.03,.01,0])*(1-depth)
    f3=f2*(1-snow)+snowcol*snow
    g=(f3*[.114,.587,.299]).sum(2,keepdims=True)
    f3=f3*.78+g*.22
    f3=f3*np.array([1.05,1.0,.95])
    f3=.04+f3*.92
    return np.clip(f3*255,0,255).astype(np.uint8)
fall=autumn
if __name__=='__main__':
    im=cv2.imread(sys.argv[1] if len(sys.argv)>1 else 'master.png')
    for nm,fn in (('spring',spring),('summer',summer),('fall',autumn),('winter',winter)):
        cv2.imwrite(f'sea-{nm}.png',fn(im))
