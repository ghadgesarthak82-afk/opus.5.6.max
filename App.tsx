import { useEffect, useRef, useState } from 'react';
import cover from './assets/env/bb_car.webp';
import { Game } from './game/engine';
import { store, useUi } from './game/store';
import { Hud, Paused, Results } from './ui/Hud';
import { Menu } from './ui/Menu';

export default function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const created = useRef<Game | null>(null);
  const [game, setGame] = useState<Game | null>(null);
  const ui = useUi();

  useEffect(() => {
    if (created.current || !canvas.current) return;
    const fail = (e: unknown) => {
      console.error(e);
      store.set({ error: 'This game needs WebGL 2. Turn on hardware acceleration in your browser settings, or open the page in a current version of Chrome, Edge, Firefox or Safari.' });
    };
    try {
      const g = (created.current = new Game(canvas.current));
      (window as unknown as { __game: Game }).__game = g;
      g.load().then(() => setGame(g)).catch(fail);
    } catch (e) {
      fail(e);
    }
  }, []);

  // drag to look around the car in the garage
  const drag = useRef<{ x: number; y: number } | null>(null);

  return (
    <main className="fixed inset-0 overflow-hidden font-sans font-medium">
      <canvas
        ref={canvas}
        className="block size-full touch-none"
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!drag.current || ui.phase !== 'menu') return;
          game?.drag(e.clientX - drag.current.x, e.clientY - drag.current.y);
          drag.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      />
      {game && ui.phase === 'menu' && <Menu game={game} />}
      {game && (ui.phase === 'playing' || ui.phase === 'paused') && <Hud game={game} />}
      {game && ui.phase === 'paused' && <Paused game={game} />}
      {game && ui.phase === 'over' && <Results game={game} />}
      <Loading done={!!game} />
    </main>
  );
}

function Loading({ done }: { done: boolean }) {
  const ui = useUi();
  const [gone, setGone] = useState(false);
  if (gone) return null;
  return (
    <div
      className={`absolute inset-0 bg-ink transition-opacity duration-700 ${done ? 'pointer-events-none opacity-0' : ''}`}
      onTransitionEnd={() => done && setGone(true)}
    >
      <img src={cover} alt="" className="absolute inset-0 size-full object-cover object-[86%_50%] opacity-80 md:scale-110" />
      <div className="absolute inset-0 bg-[linear-gradient(90deg,#0b0d10_18%,transparent_62%)] max-md:bg-[linear-gradient(0deg,#0b0d10_24%,transparent_70%)]" />
      <div className="absolute bottom-10 left-6 w-[min(24rem,82vw)] md:bottom-16 md:left-14">
        <h1 className="text-6xl leading-[0.9] font-bold italic md:text-8xl">Boulevard Rush</h1>
        {ui.error ? (
          <p role="alert" className="mt-5 text-xl text-white/85">{ui.error}</p>
        ) : (
          <>
            <div className="mt-7 h-1.5 overflow-hidden rounded-full bg-white/15">
              <div className="h-full w-full origin-left bg-signal transition-transform duration-200" style={{ transform: `scaleX(${ui.progress})` }} />
            </div>
            <p className="num mt-2.5 flex justify-between text-xl text-white/80">
              <span>{ui.label}</span>
              <span>{Math.round(ui.progress * 100)}%</span>
            </p>
          </>
        )}
      </div>
    </div>
  );
}
