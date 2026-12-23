import * as THREE from 'three';
import { BloomEffect, Effect, EffectAttribute, EffectComposer, EffectPass, RenderPass, SMAAEffect, SMAAPreset } from 'postprocessing';
import { N8AOPostPass } from 'n8ao';

const BLUR = /* glsl */ `
uniform float amount; uniform vec2 center;
void mainImage(const in vec4 inputColor,const in vec2 uv,const in float depth,out vec4 outputColor){
  vec4 src=inputColor; if(any(isnan(src))||any(isinf(src)))src=vec4(0.,0.,0.,1.); src.rgb=clamp(src.rgb,0.,90.);
  vec2 dir=uv-center; float r=length(dir*vec2(aspect,1.)); float m=smoothstep(.16,.95,r)*amount;
  m*=smoothstep(8.,15.,-getViewZ(depth));
  if(m<.0015){outputColor=src;return;}
  float j=fract(sin(dot(uv,vec2(12.9898,78.233)))*43758.5453); vec3 c=vec3(0.);
  for(int i=0;i<9;i++){float t=(float(i)+j)/9.;vec3 q=texture2D(inputBuffer,uv-dir*m*t).rgb;if(!any(isnan(q)))c+=clamp(q,0.,90.);}
  outputColor=vec4(c/9.,src.a);
}`;

/** Speed blur that leaves the player's car sharp. */
class SpeedBlur extends Effect {
  constructor() {
    super('SpeedBlur', BLUR, {
      attributes: EffectAttribute.DEPTH | EffectAttribute.CONVOLUTION,
      uniforms: new Map<string, THREE.Uniform>([['amount', new THREE.Uniform(0)], ['center', new THREE.Uniform(new THREE.Vector2(0.5, 0.52))]]),
    });
  }
}

const GRADE = /* glsl */ `
uniform float exposure,satur,vig,grain,flash,fade; uniform vec3 tint;
vec3 fit_(vec3 v){vec3 a=v*(v+.0245786)-.000090537;vec3 b=v*(.983729*v+.4329510)+.238081;return a/b;}
void mainImage(const in vec4 inputColor,const in vec2 uv,out vec4 outputColor){
  const mat3 A=mat3(.59719,.07600,.02840,.35458,.90834,.13383,.04823,.01566,.83777);
  const mat3 B=mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602);
  vec3 c=max(inputColor.rgb,0.)*exposure*tint; c=clamp(B*fit_(A*c),0.,1.);
  float l=dot(c,vec3(.2126,.7152,.0722)); c=mix(vec3(l),c,satur);
  float v=length((uv-.5)*vec2(1.15,1.)); c*=1.-vig*smoothstep(.3,.95,v);
  c+=(fract(sin(dot(uv+fract(time),vec2(12.9898,78.233)))*43758.5453)-.5)*grain*(.35+c);
  c=mix(c,vec3(1.,.96,.9),flash); c*=1.-fade;
  outputColor=vec4(max(c,0.),inputColor.a);
}`;

/** Filmic tone mapping, colour grading, vignette and film grain in one pass. */
class Grade extends Effect {
  constructor() {
    super('Grade', GRADE, {
      uniforms: new Map<string, THREE.Uniform>([
        ['exposure', new THREE.Uniform(1.4)], ['satur', new THREE.Uniform(1.12)], ['vig', new THREE.Uniform(0.34)], ['grain', new THREE.Uniform(0.022)],
        ['flash', new THREE.Uniform(0)], ['fade', new THREE.Uniform(0)], ['tint', new THREE.Uniform(new THREE.Color(1, 1, 1))],
      ]),
    });
  }
}

export interface PostOptions {
  ao: boolean;
  blur: boolean;
  bloom: boolean;
  msaa: number;
}

export class Post {
  readonly composer: EffectComposer;
  private grade = new Grade();
  private blur = new SpeedBlur();
  private bloom: BloomEffect | null = null;
  private motion = true;
  constructor(renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private camera: THREE.PerspectiveCamera) {
    this.composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType });
  }
  configure(o: PostOptions) {
    const c = this.composer;
    c.removeAllPasses();
    c.multisampling = o.msaa;
    this.grade = new Grade();
    this.blur = new SpeedBlur();
    c.addPass(new RenderPass(this.scene, this.camera));
    if (o.ao) {
      const size = c.getRenderer().getSize(new THREE.Vector2());
      const ao = new N8AOPostPass(this.scene, this.camera, size.x, size.y);
      Object.assign(ao.configuration, { aoRadius: 1.7, distanceFalloff: 0.9, intensity: 2.6, halfRes: true, depthAwareUpsampling: true, gammaCorrection: false });
      ao.setQualityMode('Medium');
      c.addPass(ao);
    }
    // always present: it also removes invalid pixels before they reach the bloom
    this.motion = o.blur;
    c.addPass(new EffectPass(this.camera, this.blur));
    this.bloom = o.bloom ? new BloomEffect({ intensity: 0.75, luminanceThreshold: 1.25, luminanceSmoothing: 0.35, mipmapBlur: true, radius: 0.7 }) : null;
    c.addPass(new EffectPass(this.camera, ...(this.bloom ? [this.bloom] : []), this.grade));
    if (!o.msaa) c.addPass(new EffectPass(this.camera, new SMAAEffect({ preset: SMAAPreset.MEDIUM })));
  }
  set(k: 'exposure' | 'satur' | 'vig' | 'grain' | 'flash' | 'fade', v: number) {
    this.grade.uniforms.get(k)!.value = v;
  }
  tint(r: number, g: number, b: number) {
    (this.grade.uniforms.get('tint')!.value as THREE.Color).setRGB(r, g, b);
  }
  speed(v: number, cx = 0.5, cy = 0.52) {
    this.blur.uniforms.get('amount')!.value = this.motion ? v : 0;
    this.blur.uniforms.get('center')!.value.set(cx, cy);
  }
  bloomLevel(threshold: number, intensity: number) {
    if (!this.bloom) return;
    this.bloom.luminanceMaterial.threshold = threshold;
    this.bloom.intensity = intensity;
  }
  size(w: number, h: number) {
    this.composer.setSize(w, h);
  }
  render(dt: number) {
    this.composer.render(dt);
  }
}

/** Glowing metal sparks. */
export class Sparks {
  private readonly n = 220;
  private p = new Float32Array(this.n * 3);
  private c = new Float32Array(this.n * 3);
  private v = new Float32Array(this.n * 3);
  private life = new Float32Array(this.n);
  private i = 0;
  private readonly pts: THREE.Points;
  constructor(scene: THREE.Scene) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.p, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.c, 3).setUsage(THREE.DynamicDrawUsage));
    this.pts = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.07, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.pts.frustumCulled = false;
    scene.add(this.pts);
  }
  burst(pos: THREE.Vector3, dir: THREE.Vector3, count: number, power: number) {
    for (let k = 0; k < count; k++) {
      const i = (this.i = (this.i + 1) % this.n);
      this.p.set([pos.x + (Math.random() - 0.5) * 0.3, pos.y + Math.random() * 0.3, pos.z + (Math.random() - 0.5) * 0.3], i * 3);
      this.v.set([dir.x * power * (0.4 + Math.random()) + (Math.random() - 0.5) * 6, 1 + Math.random() * 5, dir.z * power * (0.4 + Math.random()) + (Math.random() - 0.5) * 6], i * 3);
      this.life[i] = 0.35 + Math.random() * 0.55;
    }
  }
  update(dt: number, floor: number) {
    for (let i = 0; i < this.n; i++) {
      const o = i * 3;
      if (this.life[i] <= 0) {
        this.c.fill(0, o, o + 3);
        continue;
      }
      this.life[i] -= dt;
      this.v[o + 1] -= 13 * dt;
      for (let k = 0; k < 3; k++) this.p[o + k] += this.v[o + k] * dt;
      if (this.p[o + 1] < floor + 0.02) {
        this.p[o + 1] = floor + 0.02;
        this.v[o + 1] *= -0.4;
      }
      const l = Math.max(0, this.life[i]) * 9;
      this.c.set([l, l * 0.55, l * 0.18], o);
    }
    this.pts.geometry.attributes.position.needsUpdate = true;
    this.pts.geometry.attributes.color.needsUpdate = true;
  }
  shift(d: THREE.Vector3) {
    for (let i = 0; i < this.n; i++) {
      this.p[i * 3] -= d.x;
      this.p[i * 3 + 1] -= d.y;
      this.p[i * 3 + 2] -= d.z;
    }
  }
}

/** Soft billboards for tyre smoke, engine smoke and road spray. */
export class Smoke {
  private readonly n = 90;
  private readonly mesh: THREE.InstancedMesh;
  private parts = Array.from({ length: this.n }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), life: 0, max: 1, size: 1, a: 0, tone: 1 }));
  private i = 0;
  private readonly mat: THREE.ShaderMaterial;
  constructor(scene: THREE.Scene) {
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: { light: { value: new THREE.Color(0.5, 0.5, 0.5) } },
      vertexShader: `varying vec2 q; varying vec3 k; void main(){ vec4 mv=viewMatrix*vec4(instanceMatrix[3].xyz,1.); float s=length(instanceMatrix[0].xyz); mv.xy+=position.xy*s; q=position.xy*2.; k=instanceColor; gl_Position=projectionMatrix*mv; }`,
      fragmentShader: `varying vec2 q; varying vec3 k; uniform vec3 light;
        float h(vec2 p){vec3 a=fract(vec3(p.xyx)*.1031);a+=dot(a,a.yzx+33.33);return fract((a.x+a.y)*a.z);} float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
        void main(){ float r=length(q); if(r>1.)discard; float a=pow(1.-r,1.5)*(.45+.75*n(q*2.6+k.z*31.)); gl_FragColor=vec4(light*k.y,a*k.x); }`,
    });
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), this.mat, this.n);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.n * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 15;
    scene.add(this.mesh);
  }
  light(r: number, g: number, b: number) {
    (this.mat.uniforms.light.value as THREE.Color).setRGB(r, g, b);
  }
  puff(p: THREE.Vector3, v: THREE.Vector3, size: number, alpha: number, life: number, tone = 1) {
    const q = this.parts[(this.i = (this.i + 1) % this.n)];
    q.p.copy(p);
    q.v.copy(v);
    Object.assign(q, { life, max: life, size, a: alpha, tone });
  }
  update(dt: number) {
    const m = new THREE.Matrix4();
    let n = 0;
    this.parts.forEach((q, i) => {
      if (q.life <= 0) return;
      q.life -= dt;
      q.p.addScaledVector(q.v, dt);
      q.v.multiplyScalar(Math.exp(-1.6 * dt));
      const k = 1 - Math.max(0, q.life) / q.max;
      m.makeScale(q.size * (0.5 + k * 1.9), 1, 1).setPosition(q.p);
      m.toArray(this.mesh.instanceMatrix.array, n * 16);
      this.mesh.instanceColor!.setXYZ(n, q.a * (1 - k) * Math.min(1, k * 9), q.tone, i * 0.013);
      n++;
    });
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }
  shift(d: THREE.Vector3) {
    for (const q of this.parts) q.p.sub(d);
  }
}

/** Rain streaks computed on the GPU, slanted by the driving speed. */
export class Rain {
  readonly mesh: THREE.LineSegments;
  private readonly mat: THREE.ShaderMaterial;
  private off = new THREE.Vector3();
  constructor(scene: THREE.Scene) {
    const n = 3800;
    const seed = new Float32Array(n * 6), end = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const s = [Math.random(), Math.random(), Math.random()];
      seed.set([...s, ...s], i * 6);
      end[i * 2 + 1] = 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(seed, 3));
    g.setAttribute('end', new THREE.BufferAttribute(end, 1));
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { off: { value: this.off }, vel: { value: new THREE.Vector3() }, cam: { value: new THREE.Vector3() }, light: { value: new THREE.Color(0.6, 0.65, 0.7) } },
      vertexShader: `attribute float end; uniform vec3 off,vel,cam; varying float a;
        void main(){ vec3 B=vec3(44.,18.,44.); vec3 p=mod(position*B+off-cam,B)-.5*B; float d=length(p.xz); a=(1.-end*.8)*smoothstep(22.,9.,d)*smoothstep(.6,2.5,d); p+=cam-vel*end*.03; gl_Position=projectionMatrix*viewMatrix*vec4(p,1.); }`,
      fragmentShader: `uniform vec3 light; varying float a; void main(){ gl_FragColor=vec4(light,a*.34); }`,
    });
    this.mesh = new THREE.LineSegments(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 18;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }
  update(dt: number, cam: THREE.Vector3, speed: THREE.Vector3) {
    if (!this.mesh.visible) return;
    this.off.x += 0.9 * dt;
    this.off.y -= 11.5 * dt;
    this.mat.uniforms.vel.value.set(0.9 - speed.x, -11.5 - speed.y, -speed.z);
    this.mat.uniforms.cam.value.copy(cam);
  }
  light(r: number, g: number, b: number) {
    (this.mat.uniforms.light.value as THREE.Color).setRGB(r, g, b);
  }
}
