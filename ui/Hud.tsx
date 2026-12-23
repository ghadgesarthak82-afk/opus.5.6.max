import { useEffect, useRef, type PointerEvent, type ReactNode } from 'react';
import type { Game } from '../game/engine';
import { live, store, useUi } from '../game/store';
import { CameraIcon, LeftIcon, PauseIcon, RightIcon, SoundIcon } from './icons';

const SWEEP = 250;
const START = 145;
const R = 84;
const polar = (deg: number, r: number) => {
  const a = (deg * Math.PI) / 180;
  return [100 + Math.cos(a) * r, 100 + Math.sin(a) * r];
};
const arc = (from: number, to: number, r: number) => {
  const [x0, y0] = polar(from, r), [x1, y1] = polar(to, r);
  return `M${x0} ${y0}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1} ${y1}`;
};
const LEN = (SWEEP / 360) * 2 * Math.PI * R;

export function Hud({ game }: { game: Game }) {
  const ui = useUi();
  const speed = useRef<HTMLSpanElement>(null);
  const gear = useRef<HTMLSpanElement>(null);
  const rpm = useRef<SVGPathElement>(null);
  const needle = useRef<SVGGElement>(null);
  const nitro = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const score = useRef<HTMLSpanElement>(null);
  const dist = useRef<HTMLSpanElement>(null);
  const combo = useRef<HTMLSpanElement>(null);
  const comboBar = useRef<HTMLDivElement>(null);
  const wrong = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    let id = 0;
    const loop = () => {
      id = requestAnimationFrame(loop);
      const r = Math.min(1, Math.max(0, live.rpm));
      if (speed.current) speed.current.textContent = String(Math.round(live.speed));
      if (gear.current) gear.current.textContent = live.gear === 0 ? 'N' : String(live.gear);
      if (rpm.current) {
        rpm.current.style.strokeDashoffset = String(LEN * (1 - r));
        rpm.current.style.stroke = r > 0.88 ? '#ff4d1c' : '#fff';
      }
      if (needle.current) needle.current.style.transform = `rotate(${START + SWEEP * r}deg)`;
      if (nitro.current) nitro.current.style.transform = `scaleX(${live.nitro})`;
      if (body.current) {
        const h = 1 - live.damage / 100;
        body.current.style.transform = `scaleX(${h})`;
        body.current.style.background = h < 0.35 ? '#ff4d1c' : h < 0.65 ? '#ffb423' : '#fff';
      }
      if (score.current) score.current.textContent = Math.round(live.score).toLocaleString('en-US');
      if (dist.current) dist.current.textContent = live.dist < 1000 ? `${Math.max(0, Math.round(live.dist))} m` : `${(live.dist / 1000).toFixed(2)} km`;
      if (combo.current) {
        combo.current.textContent = `x${live.combo.toFixed(live.combo % 1 ? 2 : 0)}`;
        combo.current.style.opacity = live.combo > 1.02 ? '1' : '0';
      }
      if (comboBar.current) comboBar.current.style.transform = `scaleX(${live.combo > 1.02 ? Math.min(1, live.comboT / 4.5) : 0})`;
      if (wrong.current) wrong.current.style.opacity = live.wrong ? '1' : '0';
    };
    loop();
    return () => cancelAnimationFrame(id);
  }, []);

  const touch = game.touch.active;
  return (
    <div className="pointer-events-none absolute inset-0 select-none">
      <div className="legible absolute top-4 left-4 md:top-7 md:left-8">
        <div className="flex items-baseline gap-3">
          <span ref={score} className="num text-5xl leading-none font-bold italic md:text-6xl">0</span>
          <span ref={combo} className="num text-3xl leading-none font-bold text-amber italic opacity-0 transition-opacity">x1</span>
        </div>
        <div className="mt-1.5 h-1 w-44 overflow-hidden rounded-full bg-black/25">
          <div ref={comboBar} className="h-full w-full origin-left bg-amber" style={{ transform: 'scaleX(0)' }} />
        </div>
        <span ref={dist} className="num mt-1 block text-2xl font-semibold text-white/90">0 m</span>
        <p ref={wrong} className="text-xl font-semibold text-amber opacity-0 transition-opacity">Wrong side, score x1.6</p>
      </div>

      <div className="absolute top-4 right-4 flex gap-2 md:top-7 md:right-8">
        <Tool label={`Camera: ${ui.camera}`} onClick={() => game.nextCamera()}><CameraIcon /></Tool>
        <Tool label={ui.muted ? 'Turn sound on' : 'Turn sound off'} onClick={() => game.toggleMute()}><SoundIcon off={ui.muted} /></Tool>
        <Tool label="Pause" onClick={() => game.pause()}><PauseIcon /></Tool>
      </div>

      {ui.toast && (
        <div key={ui.toast.id} className="toast legible absolute inset-x-0 top-[17%] text-center">
          <p className={`text-4xl leading-none font-bold italic md:text-5xl ${ui.toast.hot ? 'text-amber' : ''}`}>{ui.toast.title}</p>
          <p className="num mt-1 text-2xl font-semibold">{ui.toast.sub}</p>
        </div>
      )}

      <div className={touch ? 'legible absolute top-4 left-1/2 w-40 -translate-x-1/2' : 'legible absolute bottom-7 left-8 w-56'}>
        <Bar label="Nitro"><div ref={nitro} className="h-full w-full origin-left bg-ice" /></Bar>
        <Bar label="Condition"><div ref={body} className="h-full w-full origin-left bg-white" /></Bar>
      </div>

      <div className={touch ? 'absolute right-2 bottom-36 w-32 opacity-95' : 'absolute right-6 bottom-5 w-52 lg:w-60'}>
        <svg viewBox="0 0 200 178" className="w-full overflow-visible">
          <circle cx="100" cy="100" r="96" fill="rgb(8 10 12 / 0.62)" />
          <path d={arc(START, START + SWEEP, R)} fill="none" stroke="rgb(255 255 255 / 0.16)" strokeWidth="7" />
          <path d={arc(START + SWEEP * 0.88, START + SWEEP, R)} fill="none" stroke="rgb(255 77 28 / 0.6)" strokeWidth="7" />
          <path ref={rpm} d={arc(START, START + SWEEP, R)} fill="none" stroke="#fff" strokeWidth="7" strokeDasharray={LEN} strokeDashoffset={LEN} />
          {Array.from({ length: 10 }, (_, i) => {
            const [x0, y0] = polar(START + (SWEEP * i) / 9, 76), [x1, y1] = polar(START + (SWEEP * i) / 9, 69), [tx, ty] = polar(START + (SWEEP * i) / 9, 59);
            return (
              <g key={i}>
                <path d={`M${x0} ${y0}L${x1} ${y1}`} stroke="#fff" strokeOpacity=".75" strokeWidth="1.6" />
                <text x={tx} y={ty + 4} textAnchor="middle" fontSize="12" fontWeight="600" fill={i > 7 ? '#ff7a55' : 'rgb(255 255 255 / .8)'}>{i}</text>
              </g>
            );
          })}
          <g ref={needle} style={{ transformOrigin: '100px 100px', transform: `rotate(${START}deg)` }}>
            <path d="M146 97.800L186 100L146 102.200Z" fill="#ff4d1c" />
          </g>
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center pt-3">
          <span ref={speed} className="num text-5xl leading-none font-bold italic lg:text-6xl">0</span>
          <span className="text-base leading-none text-white/75">km/h</span>
        </div>
        <span ref={gear} className="num absolute inset-x-0 bottom-[3%] text-center text-3xl leading-none font-bold">N</span>
      </div>

      {touch && <Touch game={game} />}
    </div>
  );
}

const Tool = ({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) => (
  <button aria-label={label} title={label} onClick={onClick} className="pointer-events-auto grid size-11 place-items-center rounded-md bg-ink/60 text-white/90 transition-colors hover:bg-ink/85">
    {children}
  </button>
);

const Bar = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="mt-2">
    <p className="text-lg leading-none font-semibold">{label}</p>
    <div className="mt-1 h-2.5 overflow-hidden rounded-sm bg-black/45">{children}</div>
  </div>
);

function Touch({ game }: { game: Game }) {
  const hold = (on: () => void, off: () => void) => ({
    onPointerDown: (e: PointerEvent) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      on();
    },
    onPointerUp: off,
    onPointerCancel: off,
    onContextMenu: (e: { preventDefault: () => void }) => e.preventDefault(),
  });
  const t = game.touch;
  const cls = 'pointer-events-auto grid touch-none place-items-center rounded-xl bg-ink/55 text-xl font-bold active:bg-white/30';
  return (
    <div className="absolute inset-x-3 bottom-4 flex items-end justify-between">
      <div className="flex gap-3">
        <button aria-label="Steer left" className={`${cls} h-24 w-22`} {...hold(() => (t.steer = -1), () => (t.steer = 0))}><LeftIcon /></button>
        <button aria-label="Steer right" className={`${cls} h-24 w-22`} {...hold(() => (t.steer = 1), () => (t.steer = 0))}><RightIcon /></button>
      </div>
      <div className="flex gap-3">
        <button className={`${cls} h-24 w-20`} {...hold(() => (t.brake = true), () => (t.brake = false))}>Brake</button>
        <button className={`${cls} h-24 w-20 text-ice`} {...hold(() => (t.boost = true), () => (t.boost = false))}>Nitro</button>
      </div>
    </div>
  );
}

export function Paused({ game }: { game: Game }) {
  return (
    <div className="absolute inset-0 grid place-items-center bg-ink/65 p-4">
      <div className="rise w-full max-w-xs text-center">
        <h2 className="text-6xl leading-none font-bold italic">Paused</h2>
        <div className="mt-7 space-y-2.5">
          <button autoFocus onClick={() => game.resume()} className="w-full rounded-md bg-signal py-3 text-2xl font-bold hover:brightness-110">Keep driving</button>
          <button onClick={() => game.startRun()} className="w-full rounded-md bg-white/15 py-3 text-2xl font-semibold hover:bg-white/25">Restart</button>
          <button onClick={() => game.toMenu()} className="w-full rounded-md bg-white/15 py-3 text-2xl font-semibold hover:bg-white/25">Back to garage</button>
        </div>
      </div>
    </div>
  );
}

export function Results({ game }: { game: Game }) {
  const { result: r } = useUi();
  if (!r) return null;
  const crossing = r.reason === 'crossing';
  return (
    <div className="absolute inset-0 grid place-items-center bg-[linear-gradient(0deg,rgb(8_10_12/0.85),rgb(8_10_12/0.35))] p-4">
      <div className="rise w-full max-w-md" style={{ animationDelay: crossing ? '0.2s' : '1.1s' }}>
        <h2 className="legible text-6xl leading-none font-bold italic md:text-7xl">{crossing ? 'Pedestrian at risk' : 'Wrecked'}</h2>
        <p className="mt-2 text-xl text-white/85">
          {crossing ? 'Someone was on the crossing. They got clear, but your run ends here. Slow down when people are crossing.' : 'The car took too much damage to go on.'}
        </p>
        <p className="num mt-6 text-7xl leading-none font-bold italic">{r.score.toLocaleString('en-US')}</p>
        <p className={`mt-1 text-xl font-semibold ${r.record ? 'text-amber' : 'text-white/75'}`}>{r.record ? 'New best score' : `Best ${store.get().best.toLocaleString('en-US')}`}</p>
        <dl className="num mt-5 grid grid-cols-3 gap-4 border-t border-white/20 pt-4">
          {[['Distance', `${(r.dist / 1000).toFixed(2)} km`], ['Top speed', `${Math.round(r.top)} km/h`], ['Near misses', String(r.near)]].map(([k, v]) => (
            <div key={k}>
              <dt className="text-lg text-white/70">{k}</dt>
              <dd className="text-2xl font-semibold">{v}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-7 flex gap-2.5">
          <button onClick={() => game.startRun()} className="flex-1 rounded-md bg-signal py-3 text-2xl font-bold italic hover:brightness-110">Drive again</button>
          <button onClick={() => game.toMenu()} className="flex-1 rounded-md bg-white/15 py-3 text-2xl font-semibold hover:bg-white/25">Garage</button>
        </div>
      </div>
    </div>
  );
}
