import { useState } from 'react';
import type { Game } from '../game/engine';
import { CAR_SPECS, PAINT_SWATCHES } from '../game/player';
import { WEATHER, type TimeId } from '../game/sky';
import { useUi, type Quality } from '../game/store';
import { LeftIcon, RightIcon, SoundIcon } from './icons';

const TIMES: TimeId[] = ['day', 'sunset', 'night', 'rain'];
const QUALITIES: Quality[] = ['low', 'medium', 'high'];

const KEYS: [string, string][] = [
  ['W A S D', 'Drive and steer'],
  ['Shift', 'Nitro'],
  ['C', 'Camera'],
  ['H', 'Horn'],
];

export function Menu({ game }: { game: Game }) {
  const ui = useUi();
  const [credits, setCredits] = useState(false);
  const car = CAR_SPECS[ui.car];

  return (
    <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
      <div className="absolute inset-0 -z-10 bg-[linear-gradient(90deg,rgb(8_10_12/0.82)_0%,rgb(8_10_12/0.5)_27%,transparent_52%)] max-md:bg-[linear-gradient(0deg,rgb(8_10_12/0.94)_0%,rgb(8_10_12/0.72)_46%,transparent_66%)]" />

      <header className="flex items-start justify-between gap-4 p-4 md:p-8 short:p-5">
        <div>
          <h1 className="legible text-3xl leading-none font-bold italic md:text-4xl">Boulevard Rush</h1>
          {ui.best > 0 && <p className="legible num mt-1.5 text-lg text-white/80">Best score {ui.best.toLocaleString('en-US')}</p>}
        </div>
        <div className="pointer-events-auto flex items-center gap-2">
          <div className="flex rounded-md bg-ink/75 p-1" role="group" aria-label="Graphics quality">
            {QUALITIES.map((q) => (
              <button key={q} onClick={() => game.setQuality(q)} aria-pressed={ui.quality === q} className={`rounded px-2.5 py-1 text-base font-semibold capitalize transition-colors md:px-3 ${ui.quality === q ? 'bg-white text-ink' : 'text-white/75 hover:text-white'}`}>
                {q}
              </button>
            ))}
          </div>
          <button onClick={() => game.toggleMute()} aria-label={ui.muted ? 'Turn sound on' : 'Turn sound off'} className="grid size-10 place-items-center rounded-md bg-ink/75 text-white/85 transition-colors hover:text-white">
            <SoundIcon off={ui.muted} />
          </button>
        </div>
      </header>

      <div className="flex items-end justify-between gap-8 p-4 md:p-8 short:p-5">
        <section className="pointer-events-auto w-full max-w-md" aria-label="Garage">
          <div className="flex items-center gap-2">
            <button onClick={() => game.setCar(ui.car - 1)} aria-label="Previous car" className="grid size-11 place-items-center rounded-md bg-white/12 transition-colors hover:bg-white/25">
              <LeftIcon />
            </button>
            <button onClick={() => game.setCar(ui.car + 1)} aria-label="Next car" className="grid size-11 place-items-center rounded-md bg-white/12 transition-colors hover:bg-white/25">
              <RightIcon />
            </button>
            <span className="num ml-2 text-lg text-white/70">{ui.car + 1} of {CAR_SPECS.length}</span>
          </div>

          <div key={car.id} className="rise">
            <h2 className="legible mt-3 text-5xl leading-[0.95] font-bold italic md:text-7xl short:mt-1.5 short:text-5xl">{car.name}</h2>
            <p className="legible mt-1.5 text-xl text-white/85">{car.tag}</p>
            <dl className="num mt-4 flex gap-7 short:mt-2">
              {[['Power', car.power], ['0 to 100 km/h', car.sprint], ['Top speed', `${car.top} km/h`]].map(([k, v]) => (
                <div key={k}>
                  <dt className="text-base text-white/65">{k}</dt>
                  <dd className="text-2xl leading-tight font-semibold">{v}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="mt-5 flex flex-wrap gap-2.5 short:mt-3" role="group" aria-label="Paint colour">
            {PAINT_SWATCHES.map((p, i) => (
              <button key={p.name} title={p.name} aria-label={p.name} aria-pressed={ui.paint === i} onClick={() => game.setPaint(i)}
                className={`size-9 short:size-7 rounded-full border-2 transition-transform hover:scale-110 ${ui.paint === i ? 'scale-110 border-white' : 'border-white/25'}`}
                style={{ background: `radial-gradient(circle at 34% 28%, rgb(255 255 255 / .75) 0 6%, transparent 30%), #${p.hex.toString(16).padStart(6, '0')}` }} />
            ))}
          </div>

          <div className="mt-5 grid short:mt-3 grid-cols-4 gap-1 rounded-md bg-ink/70 p-1" role="group" aria-label="Time and weather">
            {TIMES.map((t) => (
              <button key={t} onClick={() => game.setTime(t)} aria-pressed={ui.time === t} className={`rounded px-1 py-2 text-lg leading-none font-semibold transition-colors ${ui.time === t ? 'bg-white text-ink' : 'text-white/80 hover:bg-white/10'}`}>
                {WEATHER[t].label}
              </button>
            ))}
          </div>

          <button onClick={() => game.startRun()} className="mt-4 w-full rounded-md bg-signal py-3.5 text-3xl short:mt-3 short:py-2.5 leading-none font-bold italic transition-[filter,transform] hover:brightness-110 active:scale-[0.985]">
            Drive
          </button>
        </section>

        <aside className="legible hidden text-right text-lg md:block">
          <ul className="space-y-1">
            {KEYS.map(([k, v]) => (
              <li key={k} className="flex items-baseline justify-end gap-3 text-white/85">
                {v}
                <kbd className="min-w-20 rounded bg-ink/75 px-2 py-0.5 text-center font-sans font-semibold text-white">{k}</kbd>
              </li>
            ))}
          </ul>
          <button onClick={() => setCredits(true)} className="pointer-events-auto mt-4 text-white/75 underline decoration-white/35 underline-offset-4 hover:text-white">
            Model and texture credits
          </button>
        </aside>
      </div>

      {credits && <Credits close={() => setCredits(false)} />}
    </div>
  );
}

const CREDITS: [string, string][] = [
  ['458 Spider', 'vicent091036, CC BY, via the three.js examples'],
  ['R34, RX-7, 300 SL, 200SX', 'Lexyc16, CC BY'],
  ['Passenger car pack', 'Comrade1280, CC BY'],
  ['Taxi and police sedan', '8sianDude, CC BY'],
  ['Delivery van and truck cab', 'Max, CC BY'],
  ['SUV', 'minghauLoh, CC BY'],
  ['City bus', 'Milionna, CC BY'],
  ['People and motion capture', 'Microsoft Rocketbox, MIT'],
  ['Trees', 'EZ-Tree by Daniel Greenheck, MIT'],
  ['Bench', 'RBG_illustrations, CC BY'],
  ['Fire hydrant', 'Fayruso, CC BY'],
  ['Waste bin', 'Holydust, CC BY'],
  ['Barriers and cones', 'Sabri Ayeş, CC BY'],
  ['Scooter', 'Liberi Arcano, CC BY'],
  ['Skies and ground textures', 'Poly Haven, CC0'],
  ['High-rise facades and grass', 'ambientCG, CC0'],
];

function Credits({ close }: { close: () => void }) {
  return (
    <div className="pointer-events-auto absolute inset-0 grid place-items-center bg-ink/80 p-4" onClick={close}>
      <div className="max-h-full w-full max-w-lg overflow-auto rounded-lg bg-ink p-6" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Credits">
        <h2 className="text-3xl font-bold italic">Credits</h2>
        <p className="mt-1 text-lg text-white/75">Models were resized and simplified for the game.</p>
        <dl className="mt-4 divide-y divide-white/10 text-lg">
          {CREDITS.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-6 py-1.5">
              <dt className="font-semibold">{k}</dt>
              <dd className="text-right text-white/75">{v}</dd>
            </div>
          ))}
        </dl>
        <button onClick={close} className="mt-5 w-full rounded-md bg-white py-2.5 text-xl font-bold text-ink">Close</button>
      </div>
    </div>
  );
}
