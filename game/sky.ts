import * as THREE from 'three';
import info from '../assets/sky/info.json';

export type TimeId = 'day' | 'sunset' | 'night' | 'rain';

export interface Weather {
  id: TimeId;
  label: string;
  /** Sun azimuth (degrees clockwise from the driving direction) and elevation. */
  az: number;
  el: number;
  sun: number;
  sunI: number;
  sky: number;
  sat: number;
  ground: [number, number, number];
  wall: [number, number, number];
  fog: [number, number, number];
  fogD: number;
  exposure: number;
  night: number;
  wet: number;
  lamp: number;
  refI: number;
  road: [number, number, number];
  leaf: [number, number, number];
}

export const WEATHER: Record<TimeId, Weather> = {
  day: {
    id: 'day', label: 'Midday', az: 138, el: 47, sun: 0xfff0da, sunI: 5.0, sky: 1.25, sat: 1.04, ground: [0.27, 0.26, 0.24], wall: [0.4, 0.36, 0.31],
    fog: [0.6, 0.67, 0.78], fogD: 0.0018, exposure: 1.5, night: 0, wet: 0, lamp: 0, refI: 1.0, road: [0.13, 0.13, 0.135], leaf: [0.13, 0.16, 0.06],
  },
  sunset: {
    id: 'sunset', label: 'Golden hour', az: -17, el: 15, sun: 0xffa062, sunI: 4.4, sky: 0.92, sat: 1.35, ground: [0.14, 0.11, 0.09], wall: [0.24, 0.17, 0.13],
    fog: [0.68, 0.47, 0.35], fogD: 0.0021, exposure: 1.6, night: 0.4, wet: 0, lamp: 0.24, refI: 0.5, road: [0.07, 0.06, 0.055], leaf: [0.09, 0.07, 0.025],
  },
  night: {
    id: 'night', label: 'Night', az: 52, el: 40, sun: 0x9db8ff, sunI: 0.32, sky: 0.075, sat: 1.1, ground: [0.045, 0.034, 0.024], wall: [0.085, 0.06, 0.04],
    fog: [0.03, 0.032, 0.044], fogD: 0.0024, exposure: 1.95, night: 1, wet: 0.35, lamp: 1, refI: 0.75, road: [0.02, 0.016, 0.012], leaf: [0.006, 0.007, 0.004],
  },
  rain: {
    id: 'rain', label: 'Heavy rain', az: 60, el: 62, sun: 0xdfe8f5, sunI: 0.35, sky: 0.62, sat: 0.95, ground: [0.09, 0.095, 0.1], wall: [0.14, 0.14, 0.145],
    fog: [0.24, 0.255, 0.28], fogD: 0.0041, exposure: 1.6, night: 0.55, wet: 1, lamp: 0.42, refI: 0.42, road: [0.045, 0.048, 0.052], leaf: [0.04, 0.05, 0.025],
  },
};

const SKY_FRAG = /* glsl */ `
uniform sampler2D map; uniform float off,gain,sat,isEnv,stars; uniform vec3 fogC,groundC,wallC,sunDir,sunC; varying vec3 vDir;
void main(){
  vec3 d=normalize(vDir); float u=atan(d.z,d.x)/6.2831853+.5+off; float v=asin(clamp(d.y,0.,1.))/1.5707963;
  vec3 x=pow(texture2D(map,vec2(u,v)).rgb,vec3(2.2)); vec3 c=x/(1.004-x)*gain;
  float l=dot(c,vec3(.3,.6,.1)); c=max(mix(vec3(l),c,sat),0.);
  c=mix(c,fogC,exp(-max(d.y,0.)*(isEnv>.5?9.:11.))*.92);
  float sd=max(dot(d,sunDir),0.);
  if(isEnv>.5){
    c=min(c,vec3(7.*gain+.05));
    float side=smoothstep(.25,.75,abs(d.x)/max(length(d.xz),1e-3))*smoothstep(.5,.2,d.y); c=mix(c,wallC,side*.72);
    c=mix(c,groundC,smoothstep(.02,-.05,d.y));
  } else {
    c+=sunC*(smoothstep(.99982,.99994,sd)*14.+pow(sd,700.)*.5+pow(sd,40.)*.09);
    c=mix(c,fogC,smoothstep(.004,-.004,d.y));
  }
  gl_FragColor=vec4(c,1.);
}`;

export class Sky {
  readonly sun = new THREE.DirectionalLight(0xffffff, 1);
  readonly sunDir = new THREE.Vector3(0, 1, 0);
  readonly fog = new THREE.FogExp2(0xffffff, 0.002);
  weather = WEATHER.day;
  private readonly dome: THREE.Mesh;
  private readonly mat: THREE.ShaderMaterial;
  private readonly envMat: THREE.ShaderMaterial;
  private readonly envScene = new THREE.Scene();
  private readonly skyline: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  private readonly pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private half = 52;
  private bx = new THREE.Vector3();
  private by = new THREE.Vector3();

  constructor(renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private maps: Record<string, THREE.Texture>, skylineTex: THREE.Texture) {
    for (const t of Object.values(maps)) {
      t.minFilter = THREE.LinearFilter;
      t.generateMipmaps = false;
      t.wrapT = THREE.ClampToEdgeWrapping;
    }
    const make = (env: number) =>
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
        fog: false,
        uniforms: {
          map: { value: maps.day }, off: { value: 0 }, gain: { value: 1 }, sat: { value: 1 }, isEnv: { value: env }, stars: { value: 0 },
          fogC: { value: new THREE.Color() }, groundC: { value: new THREE.Color() }, wallC: { value: new THREE.Color() },
          sunDir: { value: this.sunDir }, sunC: { value: new THREE.Color() },
        },
        vertexShader: 'varying vec3 vDir; void main(){ vDir=(modelMatrix*vec4(position,0.)).xyz; gl_Position=projectionMatrix*mat4(mat3(viewMatrix))*vec4(vDir,1.); }',
        fragmentShader: SKY_FRAG,
      });
    this.mat = make(0);
    this.envMat = make(1);
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(50, 48, 24), this.mat);
    this.dome.renderOrder = -1000;
    this.dome.frustumCulled = false;
    scene.add(this.dome);
    this.envScene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 48, 24), this.envMat));

    skylineTex.wrapS = THREE.RepeatWrapping;
    skylineTex.wrapT = THREE.ClampToEdgeWrapping;
    this.skyline = new THREE.Mesh(
      new THREE.CylinderGeometry(950, 950, 285, 72, 1, true),
      new THREE.ShaderMaterial({
        side: THREE.BackSide, transparent: true, depthWrite: false, fog: false,
        uniforms: { map: { value: skylineTex }, tint: { value: new THREE.Color() }, fogC: { value: new THREE.Color() }, night: { value: 0 }, haze: { value: 0.5 } },
        vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
        fragmentShader: /* glsl */ `
          uniform sampler2D map; uniform vec3 tint,fogC; uniform float night,haze; varying vec2 vUv;
          float h(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
          void main(){ vec2 u=vec2(vUv.x*5.,vUv.y); vec4 t=texture2D(map,u); if(t.a<.02)discard; vec3 c=t.rgb*tint;
            vec2 g=vec2(u.x*420.,u.y*96.); float r=h(floor(g)); vec2 f=abs(fract(g)-.5); float w=step(.8,r)*step(f.x,.3)*step(f.y,.28)*smoothstep(1.,.35,u.y); c+=mix(vec3(1.,.62,.3),vec3(.7,.85,1.),step(.95,r))*w*night*.5;
            float k=mix(haze+.28,haze,smoothstep(0.,.5,vUv.y)); gl_FragColor=vec4(mix(c,fogC,clamp(k,0.,1.)),t.a); }`,
      }),
    );
    this.skyline.renderOrder = -900;
    this.skyline.frustumCulled = false;
    scene.add(this.skyline);

    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.00035;
    this.sun.shadow.normalBias = 0.035;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 380;
    scene.add(this.sun, this.sun.target);
    scene.fog = this.fog;
  }

  setShadow(size: number, half: number) {
    const s = this.sun.shadow;
    this.half = half;
    s.mapSize.set(size, size);
    s.map?.dispose();
    s.map = null as unknown as THREE.WebGLRenderTarget;
    s.radius = size > 2048 ? 2.4 : 1.6;
    Object.assign(s.camera, { left: -half, right: half, top: half, bottom: -half });
    s.camera.updateProjectionMatrix();
  }

  apply(w: Weather) {
    this.weather = w;
    const az = THREE.MathUtils.degToRad(w.az);
    const el = THREE.MathUtils.degToRad(w.el);
    this.sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
    this.bx.set(0, 1, 0).cross(this.sunDir).normalize();
    this.by.copy(this.sunDir).cross(this.bx).normalize();
    this.sun.color.set(w.sun);
    this.sun.intensity = w.sunI;
    this.sun.castShadow = w.id !== 'rain';
    const u = Math.atan2(this.sunDir.z, this.sunDir.x) / (Math.PI * 2) + 0.5;
    for (const m of [this.mat, this.envMat]) {
      const q = m.uniforms;
      q.map.value = this.maps[w.id];
      q.off.value = info[w.id].sunU - u;
      q.gain.value = w.sky;
      q.sat.value = w.sat;
      q.fogC.value.setRGB(...w.fog);
      q.groundC.value.setRGB(...w.ground);
      q.wallC.value.setRGB(...w.wall);
      q.sunC.value.set(w.sun).multiplyScalar(w.id === 'rain' ? 0 : w.id === 'night' ? 0.04 : w.sunI * 0.5);
    }
    this.fog.color.setRGB(...w.fog);
    this.fog.density = w.fogD;
    const s = this.skyline.material.uniforms;
    s.fogC.value.setRGB(...w.fog);
    s.tint.value.setRGB(...w.wall).multiplyScalar(w.id === 'night' ? 0.35 : 1.7);
    s.night.value = w.night;
    s.haze.value = w.id === 'rain' ? 0.72 : w.id === 'night' ? 0.25 : 0.4;
    const rt = this.pmrem.fromScene(this.envScene, 0, 0.1, 50);
    this.envRT?.dispose();
    this.envRT = rt;
    this.scene.environment = rt.texture;
  }

  /** Keep the shadow frustum glued to the action, snapped to texels to avoid shimmer. */
  follow(focus: THREE.Vector3, cam: THREE.Vector3) {
    const t = (2 * this.half) / this.sun.shadow.mapSize.x;
    const px = focus.dot(this.bx);
    const py = focus.dot(this.by);
    const f = this.sun.target.position.copy(focus);
    f.addScaledVector(this.bx, Math.round(px / t) * t - px).addScaledVector(this.by, Math.round(py / t) * t - py);
    this.sun.position.copy(f).addScaledVector(this.sunDir, 190);
    this.skyline.position.set(cam.x, cam.y + 285 / 2 - 34, cam.z);
  }
}
