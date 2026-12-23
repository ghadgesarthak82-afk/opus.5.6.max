import * as THREE from 'three';

/** Uniforms shared by every patched material, updated once per frame. */
export const U = {
  uTime: { value: 0 },
  uWet: { value: 0 },
  uLamp: { value: 0 },
  uNight: { value: 0 },
  uLampC: { value: new THREE.Color(1, 0.7, 0.4) },
  // Street-canyon reflections: road frame at the player's position
  uRef: { value: null as THREE.Texture | null },
  uRefI: { value: 1 },
  uFC: { value: new THREE.Vector3() },
  uFR: { value: new THREE.Vector3(1, 0, 0) },
  uFT: { value: new THREE.Vector3(0, 0, -1) },
  uFS: { value: 0 },
  uRoadC: { value: new THREE.Color(0.1, 0.1, 0.1) },
  uLeafT: { value: new THREE.Color(0.05, 0.06, 0.03) },
};

type Shader = THREE.WebGLProgramParametersWithUniforms;

const NOISE = /* glsl */ `
float h11(float p){p=fract(p*.1031);p*=p+33.33;p*=p+p;return fract(p);}
float h21(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y);}
`;

/** Street lamps every 40 m on alternating sides, evaluated analytically (no light objects needed). */
const LAMPS = /* glsl */ `
uniform float uLamp; uniform vec3 uLampC;
vec3 lampPos(float k){return vec3(mod(k,2.)<.5?7.8:-7.8,8.4,k*40.+20.);}
vec3 lampE(vec3 p,vec3 n){float E=0.;float k0=floor(p.z/40.);for(int i=-1;i<=1;i++){vec3 L=lampPos(k0+float(i))-p;E+=max(dot(n,L),0.)/(dot(L,L)+34.);}return uLampC*(E*34.*uLamp);}
`;

/** Glossy surfaces reflect the facades that slide past, using a cheap ray/plane test. */
const CORRIDOR = /* glsl */ `
uniform sampler2D uRef; uniform float uRefI,uFS; uniform vec3 uFC,uFR,uFT,uRoadC;
varying vec3 vWPos;
vec3 roadFrame(vec3 w){vec3 P=w-uFC;return vec3(dot(P,uFR),P.y,dot(P,uFT));}
vec3 corridor(vec3 sky,vec3 R,float rough){
  vec3 P=roadFrame(vWPos);float rx=dot(R,uFR),rs=dot(R,uFT);
  float sd=rx>0.?1.:-1.;float t=max((15.-P.x*sd)/max(abs(rx),.002),0.);
  float h=max(P.y,.02)+R.y*t;float s=P.z+rs*t+uFS;float soft=.5+rough*12.+t*.015;
  float lod=log2(1.+rough*rough*80.+t*.03);
  vec4 b=textureLod(uRef,vec2((s+(sd>0.?0.:97.))/240.,clamp(h,.3,31.5)/32.),lod);
  vec3 c=mix(sky,b.rgb*uRefI,b.a*exp(-t*.0055)*smoothstep(32.,28.,h));
  c=mix(c,uRoadC,smoothstep(soft*.3,-soft*.3,h));
  return mix(sky,c,smoothstep(.8,.5,rough));
}
`;
const ENV_CHUNK = THREE.ShaderChunk.envmap_physical_pars_fragment.replace(
  'return envMapColor.rgb * envMapIntensity;',
  'return corridor( envMapColor.rgb * envMapIntensity, reflectVec, roughness );',
);

const WPOS_V = /* glsl */ `
{ vec4 wp_=vec4(transformed,1.);
#ifdef USE_INSTANCING
wp_=instanceMatrix*wp_;
#endif
vWPos=(modelMatrix*wp_).xyz; }
`;

const add = (sh: Shader, extra: Record<string, THREE.IUniform> = {}) => Object.assign(sh.uniforms, U, extra);

/**
 * Generic patch for objects standing in the street: lamp lighting at night,
 * facade reflections, and (for traffic) a per-instance paint colour through a mask.
 */
export function streetPatch<T extends THREE.MeshStandardMaterial>(mat: T, o: { paintMask?: boolean; soft?: boolean } = {}) {
  mat.onBeforeCompile = (sh) => {
    add(sh);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n' + WPOS_V);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + LAMPS + CORRIDOR)
      .replace('#include <envmap_physical_pars_fragment>', ENV_CHUNK)
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `#include <emissivemap_fragment>
        if(uLamp>.01){ vec3 Pf=roadFrame(vWPos); vec3 nw=inverseTransformDirection(normal,viewMatrix);
          vec3 nr_=vec3(dot(nw,uFR),nw.y,dot(nw,uFT)); vec3 E=lampE(vec3(Pf.x,Pf.y,Pf.z+uFS),nr_);
          E=mix(E,uLampC*uLamp*(.35+.35*max(nw.y,0.)),smoothstep(35.,95.,abs(Pf.z)));
          totalEmissiveRadiance+=diffuseColor.rgb*(E*.3183+uLampC*uLamp*.05); }`,
      );
    if (o.paintMask)
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <color_fragment>',
        `#if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
         diffuseColor.rgb*=mix(vec3(1.),vColor,texture2D(roughnessMap,vRoughnessMapUv).r);
         #endif`,
      );
  };
  mat.customProgramCacheKey = () => `street${o.paintMask ? 1 : 0}`;
  return mat;
}

export type GroundKind = 'road' | 'walk' | 'curb' | 'grass' | 'lot';

const GROUND_BODY: Record<GroundKind, string> = {
  road: /* glsl */ `
    vec2 p=vRd; float d=p.x,s=p.y,ad=abs(d); float fd=max(fwidth(d),1e-4),fs=max(fwidth(s),1e-4);
    float si=min(s,240.-s);
    vec3 a1=texture2D(tC,p*.25).rgb; float al=dot(a1,vec3(.3333));
    float mac=dot(texture2D(tC,vec2(p.y*.0375,p.x*.05)+.37).rgb,vec3(.3333))*3.2;
    vec4 nr=texture2D(tN,p*.25); float nk=.55;
    vec3 col=a1*(.36*mix(.72,1.18,clamp(mac*.8,0.,1.)))*vec3(.97,.99,1.03);
    float rg=clamp(nr.b*1.02,.6,1.);
    float dl=min(abs(ad-1.9),abs(ad-5.55)); float onLane=smoothstep(7.6,7.2,ad)*smoothstep(12.,20.,si)*.8+.2;
    float trk=exp(-pow((dl-.78)/.33,2.))*onLane; col*=1.-.17*trk; rg-=.07*trk;
    col*=1.-.16*exp(-pow(dl/.32,2.))*vn(p*vec2(1.4,.22))*onLane;
    { float c=floor(s/20.); float r=h11(c*7.31+step(0.,d)*3.17+1.); if(r>.42){ float q=(r-.42)/.58; float x0=.25+floor(q*3.99)*1.8; vec2 b=vec2(ad-x0,mod(s,20.)-2.5); vec2 L=vec2(1.7,3.5+q*11.);
      vec2 e=min(b,L-b); float ins=smoothstep(0.,.03+fd,e.x)*smoothstep(0.,.03+fs,e.y); float edge=ins*(1.-smoothstep(.04,.09+fd+fs*.5,min(e.x,e.y)));
      col*=mix(1.,mix(.78,.9,h11(c)),ins); col*=1.-.4*edge*clamp(.08/(fd+fs*.3),0.,1.); } }
    col*=1.-.45*smoothstep(8.9,9.6,ad);
    float inb=smoothstep(12.3,12.6,si);
    float wear=clamp(smoothstep(.12,.34,al+vn(p*2.3)*.14-.05)*1.1,0.,1.)*(1.-.35*trk);
    #define LN(x,c,w,f) (smoothstep(w+f,w-f,abs(x-c))*min(1.,w/f+.15))
    float yl=LN(ad,.17,.065,fd)*inb;
    float ds=mod(s,8.); float dsh=fs>3.?.4:smoothstep(-fs,fs,ds)*smoothstep(3.2+fs,3.2-fs,ds);
    float wl=LN(ad,3.72,.07,fd)*dsh*inb;
    float pk=smoothstep(17.,17.5,si);
    wl+=LN(ad,7.5,.05,fd)*pk;
    wl+=smoothstep(7.5-fd,7.5+fd,ad)*smoothstep(9.3+fd,9.3-fd,ad)*LN(mod(s,6.)-3.,0.,.05,fs)*pk;
    float zz=mod(d+.3,1.2); float zb=fd>.6?.5:smoothstep(-fd,fd,zz)*smoothstep(.6+fd,.6-fd,zz);
    wl+=smoothstep(7.4-fs,7.4+fs,si)*smoothstep(10.7+fs,10.7-fs,si)*zb*step(ad,9.3);
    float st=d>0.?240.-s:s; wl+=LN(st,12.15,.22,fs)*step(.25,ad)*step(ad,7.45);
    { float ax=min(abs(ad-1.9),abs(ad-5.55)); float ay=(d>0.?240.-s:s)-19.; ay=3.6-ay; float stem=smoothstep(.08+fd,.08-fd,ax)*step(0.,ay)*step(ay,2.3); float hw=.36*(3.6-ay)/1.3; float hd=smoothstep(hw+fd,hw-fd,ax)*step(2.3,ay)*step(ay,3.6); wl+=max(stem,hd)*step(ad,7.4); }
    wl=clamp(wl,0.,1.)*wear; yl=clamp(yl,0.,1.)*wear;
    col=mix(col,vec3(.62,.62,.6)*(.7+al*.6),wl); col=mix(col,vec3(.66,.42,.055)*(.7+al*.7),yl);
    rg=mix(rg,.62,max(wl,yl)); nk*=1.-.5*max(wl,yl);
    float pud=smoothstep(.5,.72,vn(p*vec2(.42,.13)+7.)*.75+vn(p*vec2(1.7,.6))*.25+smoothstep(8.6,9.5,ad)*.3-.12*smoothstep(.3,0.,dl));
  `,
  walk: /* glsl */ `
    vec2 p=vRd; float fd=max(fwidth(p.x),1e-4); vec3 a1=texture2D(tC,p/2.4).rgb; vec4 nr=texture2D(tN,p/2.4); float nk=.9;
    float mac=vn(p*.35)*.6+vn(p*1.9)*.4; vec3 col=a1*mix(.62,.98,mac)*vec3(.94,.96,1.);
    float rg=clamp(nr.b,.55,1.); col*=1.-.4*smoothstep(14.2,15.05,abs(p.x)); col*=1.-.25*smoothstep(.62,.8,vn(p*.9+3.))*vn(p*7.);
    float pud=smoothstep(.62,.8,vn(p*.5+3.));
  `,
  curb: /* glsl */ `
    vec2 p=vRd; vec3 a1=texture2D(tC,vec2(p.x*.4+.02,p.y/2.4)).rgb; vec4 nr=vec4(.5,.5,.8,1.); float nk=0.;
    float jt=abs(mod(p.y,1.2)-.6); vec3 col=vec3(dot(a1,vec3(.333)))*vec3(1.15,1.13,1.08)*mix(.8,1.05,vn(p*vec2(9.,1.2))); col*=mix(.45,1.,smoothstep(.0,.02+fwidth(p.y),abs(jt-.6)));
    col*=mix(.5,1.,smoothstep(0.,.12,vH)); float rg=.88; float pud=.2;
  `,
  grass: /* glsl */ `
    vec2 p=vRd; vec3 a1=texture2D(tC,p/3.).rgb; vec4 nr=texture2D(tN,p/3.); float nk=1.;
    float m1=vn(p*.12)*.6+vn(p*.55)*.4; vec3 col=a1*mix(vec3(.55,.62,.42),vec3(1.05,1.08,.8),m1)*.95;
    float mow=smoothstep(-.2,.2,sin(p.x*1.1))*.09; col*=1.-mow; float rg=.95; float pud=0.;
  `,
  lot: /* glsl */ `
    vec2 p=vRd; vec3 a1=texture2D(tC,p*.2).rgb; vec4 nr=texture2D(tN,p*.2); float nk=.6; vec3 col=a1*.62*mix(.7,1.1,vn(p*.2)); float rg=.92; float pud=smoothstep(.6,.8,vn(p*.4));
  `,
};

/** Ground surfaces: textures plus procedural lane paint, wear, puddles and lamp light. */
export function groundMaterial(kind: GroundKind, color: THREE.Texture, data: THREE.Texture) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    add(sh, { tC: { value: color }, tN: { value: data } });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aT; varying vec2 vRd; varying vec3 vT; varying float vH; varying vec3 vWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n vRd=uv; vH=position.y; vT=(modelViewMatrix*vec4(aT,0.)).xyz;' + WPOS_V);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tC,tN; uniform float uWet,uTime; varying vec2 vRd; varying vec3 vT; varying float vH;\n' + NOISE + LAMPS + CORRIDOR)
      .replace('#include <envmap_physical_pars_fragment>', ENV_CHUNK)
      .replace('#include <map_fragment>', GROUND_BODY[kind] + '\ncol*=mix(1.,.52,uWet); diffuseColor.rgb=col;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor=mix(rg,mix(.3,.045,pud),uWet); nk*=mix(1.,mix(.3,.02,pud),uWet);')
      .replace(
        '#include <normal_fragment_maps>',
        `vec3 T_=normalize(vT),F_=cross(normal,T_); vec2 nx=(nr.xy*2.-1.)*nk;
         if(uWet>.01){ vec2 rp=vRd*7.; vec2 ri=floor(rp); float ph=fract(uTime*1.7+h21(ri)); vec2 rc=fract(rp)-.5-(vec2(h21(ri+3.1),h21(ri+7.7))-.5)*.6; float rl=length(rc); nx+=rc/max(rl,.05)*sin((rl-ph*.45)*46.)*smoothstep(.09,0.,abs(rl-ph*.45))*(1.-ph)*.22*pud*uWet*smoothstep(26.,8.,length(vViewPosition)); }
         normal=normalize(normal+T_*nx.x+F_*nx.y);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `if(uLamp>.01){ vec3 q=vec3(vRd.x,0.,vRd.y); totalEmissiveRadiance+=diffuseColor.rgb*(.3183*lampE(q,vec3(0.,1.,0.))+uLampC*uLamp*.03);
          vec3 V=normalize(vViewPosition),Rv=reflect(-V,normal),Tn=normalize(vT),Nn=nonPerturbedNormal,Fn=cross(Nn,Tn); vec3 Rr=vec3(dot(Rv,Tn)*mix(1.,2.4,uWet),dot(Rv,Nn),dot(Rv,Fn)); Rr=normalize(Rr);
          float k0=floor(vRd.y/40.),sp=0.; for(int i=-1;i<=3;i++){ for(int j=0;j<2;j++){ float k=k0+float(j==0?i:-i); if(j==1&&i<2)continue; vec3 L=normalize(lampPos(k)-q); sp+=pow(max(dot(Rr,L),0.),mix(28.,420.,uWet)); } }
          float fr=.05+.95*pow(clamp(1.-dot(V,Nn),0.,1.),5.); totalEmissiveRadiance+=uLampC*uLamp*sp*fr*mix(1.4,9.,uWet)*(1.-roughnessFactor*.7); }`,
      )
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n reflectedLight.indirectSpecular*=mix(.32,1.,uWet);');
  };
  m.customProgramCacheKey = () => 'ground' + kind;
  return m;
}

/** Photo facades: glass becomes reflective and windows light up at night. */
export function facadeMaterial(map: THREE.Texture, mask: THREE.Texture, cols: number, floorH: number) {
  const m = new THREE.MeshStandardMaterial({ map, roughness: 0.92, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    add(sh, { tMask: { value: mask }, uCols: { value: cols }, uFloor: { value: floorH } });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aX; varying vec4 vX; varying vec3 vLp; varying vec3 vWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n vX=aX; vLp=position;' + WPOS_V);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tMask; uniform float uCols,uFloor,uNight; varying vec4 vX; varying vec3 vLp;\n' + NOISE + LAMPS + CORRIDOR)
      .replace('#include <envmap_physical_pars_fragment>', ENV_CHUNK)
      .replace('#include <map_fragment>', '#include <map_fragment>\nvec3 rawC=diffuseColor.rgb; vec2 wm=texture2D(tMask,vMapUv).gb; diffuseColor.rgb*=mix(.5,1.,smoothstep(-.2,2.6,vLp.y));')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor=mix(.92,.07,max(wm.x,wm.y*.8));')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor=.4*wm.x;')
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `if(uNight>.01){ float fl=floor(vLp.y/uFloor),cx=floor(vMapUv.x*uCols); float r=h21(vec2(cx*3.17+vX.z*91.7,fl*5.71+vX.z*37.3)); float lit=step(.52,r);
          vec3 warm=mix(vec3(1.,.6,.26),vec3(.8,.88,1.),step(.82,fract(r*17.3))); float lum=dot(rawC,vec3(.3,.6,.1));
          totalEmissiveRadiance+=warm*(.2+1.5*lum)*(.45+.55*fract(r*7.7))*lit*wm.x*uNight*1.5; totalEmissiveRadiance+=rawC*vec3(1.1,1.,.86)*wm.y*uNight*2.1;
          vec3 q=vec3(vX.y*15.,vLp.y,vX.x-vX.y*vLp.x); totalEmissiveRadiance+=diffuseColor.rgb*(.3183*lampE(q,vec3(-vX.y,0.,0.))+uLampC*uLamp*.035*exp(-vLp.y*.09)); }`,
      );
  };
  m.customProgramCacheKey = () => 'facade';
  return m;
}

/** High-rise facades in the second row. */
export function towerMaterial(map: THREE.Texture, emissive: THREE.Texture | null) {
  const m = new THREE.MeshStandardMaterial({ map, roughness: 0.5, metalness: 0.1, emissive: 0xffffff, emissiveMap: emissive, emissiveIntensity: 0 });
  if (!emissive) m.emissive.set(0x000000);
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <roughnessmap_fragment>', 'float tl=dot(diffuseColor.rgb,vec3(.333)); float glz=smoothstep(.16,.05,tl); float roughnessFactor=mix(.9,.1,glz);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor=.55*glz; diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*1.6+.03,glz);');
  };
  m.customProgramCacheKey = () => 'tower' + (emissive ? 1 : 0);
  return m;
}

/** Leaf cards: soft crown normals, wind, and light bleeding through. */
export function leafMaterial(map: THREE.Texture, tint: number, sway = 1) {
  const m = new THREE.MeshStandardMaterial({ map, color: tint, roughness: 0.75, metalness: 0, alphaTest: 0.42, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    add(sh);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime; varying vec3 vWPos;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        { float ph=0.;
        #ifdef USE_INSTANCING
        ph=instanceMatrix[3].x*.7+instanceMatrix[3].z*.45;
        #endif
        float w=${sway.toFixed(2)}*.012*position.y; transformed.x+=sin(uTime*1.4+ph+position.y*.6)*w; transformed.z+=cos(uTime*1.1+ph+position.x*.8)*w; transformed.y+=sin(uTime*3.1+position.x*3.+position.z*2.+ph)*w*.35; }`,
      )
      .replace('#include <project_vertex>', '#include <project_vertex>\n' + WPOS_V);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uLeafT;\n' + LAMPS + CORRIDOR)
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        { vec2 q=vMapUv*512.; float mip=max(0.,.5*log2(max(dot(dFdx(q),dFdx(q)),dot(dFdy(q),dFdy(q))))); diffuseColor.a*=1.+mip*.3; }`,
      )
      .replace('#include <normal_fragment_begin>', 'float faceDirection=1.; vec3 normal=normalize(vNormal); vec3 nonPerturbedNormal=normal;')
      .replace(
        '#include <emissivemap_fragment>',
        `totalEmissiveRadiance+=diffuseColor.rgb*uLeafT; if(uLamp>.01){ vec3 P=roadFrame(vWPos); totalEmissiveRadiance+=diffuseColor.rgb*uLampC*uLamp*(.5*exp(-pow((P.y-6.)/5.,2.))); }`,
      );
  };
  m.customProgramCacheKey = () => 'leaf' + sway;
  return m;
}

/** Camera facing light flares for lamps, indicators and sirens. */
export function glowMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uFog: { value: 0.002 } },
    vertexShader: /* glsl */ `
      varying vec2 vQ; varying vec3 vC; varying float vF; uniform float uFog;
      void main(){ vec4 mv=viewMatrix*vec4(instanceMatrix[3].xyz,1.); float sc=length(instanceMatrix[0].xyz); float dist=length(mv.xyz);
        mv.xyz+=normalize(-mv.xyz)*min(.35,dist*.1); mv.xy+=position.xy*sc*(1.+dist*.006); vQ=position.xy*2.; vC=instanceColor; vF=exp(-uFog*uFog*dist*dist); gl_Position=projectionMatrix*mv; }`,
    fragmentShader: /* glsl */ `
      varying vec2 vQ; varying vec3 vC; varying float vF;
      void main(){ float r=length(vQ); if(r>1.)discard; float a=pow(1.-r,2.6)*.55+pow(max(0.,1.-r*3.2),1.2)*1.6; gl_FragColor=vec4(vC*a*vF,1.); }`,
  });
}

/** Long light streaks on the road surface below each lamp (visible on wet or dark asphalt). */
export function streakMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uI: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vQ; varying vec3 vC;
      void main(){ vec3 c=instanceMatrix[3].xyz; float w=length(instanceMatrix[0].xyz),h=length(instanceMatrix[1].xyz); vec2 dir=cameraPosition.xz-c.xz; float D=max(length(dir),.1); dir/=D;
        float ch=max(cameraPosition.y-(c.y-h),.4); float mid=D*h/(h+ch); float len=min(mid*.8+1.2,16.); vec2 sd=vec2(-dir.y,dir.x); float along=mid+position.y*len; vec2 xz=c.xz+dir*max(along,.05)+sd*position.x*w*(1.1+D*.012);
        vQ=position.xy*2.; vC=instanceColor; gl_Position=projectionMatrix*viewMatrix*vec4(xz.x,c.y-h+.03,xz.y,1.); gl_Position.z-=.0006*gl_Position.w; }`,
    fragmentShader: /* glsl */ `
      varying vec2 vQ; varying vec3 vC; uniform float uI;
      void main(){ float a=pow(max(0.,1.-abs(vQ.x)),2.)*pow(max(0.,1.-abs(vQ.y)),1.4); gl_FragColor=vec4(vC*a*uI,1.); }`,
  });
}

/** Soft contact shadow placed under every vehicle. */
export function blobTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.filter = 'blur(11px)';
  g.fillStyle = 'rgba(0,0,0,1)';
  g.beginPath();
  g.roundRect(26, 26, 76, 204, 20);
  g.fill();
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
