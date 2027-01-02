import { dot, ease, K, rgba, rnd } from "./pixels.js";
import type { FigureName } from "./types.js";
const ink = (s: string): readonly string[] =>
  s
    .trim()
    .split("\n")
    .map((r) => r.trim());
const COLORS: Readonly<Record<string, number>> = {
  o: K.ink,
  g: K.gold,
  p: K.pale,
  h: K.hot,
  s: K.sky,
  l: K.lilac,
  r: K.rose,
  w: K.white,
  a: K.amber,
  t: rgba("336a73"),
  b: rgba("86493e"),
};
export const FIGURES: Readonly<Record<FigureName, readonly string[]>> = {
  moon: ink(`.....gggg....
    ...ggppg.....
    ..ggpp.......
    .ggpp......p.
    .gpp......pwp
    ggpp.......p.
    ggpp.........
    ggpp.........
    gggpp........
    .gggppp...gg.
    .agggppppggg.
    ..aaggggggg..
    ....aaaaa....`),
  potion: ink(`....obbbo....
    ....obbbo....
    ....owsso....
    .....ows.....
    ....owsso....
    ...ow...so...
    ..ow.....so..
    .owlllwlllso.
    .ollwlllllso.
    .olllllwllro.
    .orlllllllro.
    ..orrrrrrro..
    ...ooooooo...`),
  crystal: ink(`......o......
    .....owo.....
    ....owsso....
    ....owsso....
    ...owwssto...
    ...owwssto...
    ...owssstoo..
    .ooowssstowo.
    owsowssstosto
    owsowssstosto
    owtosssttosto
    .oooottttooo.
    ....oooo.....`),
  key: ink(`...ooooo.....
    ..ogpppgo....
    .ogpoooggo...
    .ogo...ogo...
    .ogo...ogo...
    .oggoooggo...
    ..oagggao....
    ...oogoo.....
    ....ogo......
    ....oggggo...
    ....ogooo....
    ....ogggo....
    ....oaoo.....`),
  ghost: ink(`......oo.....
    .....otto....
    ....ottssoo..
    ...ottsssso..
    ..ottsssssso.
    ..otooooosso.
    ..otgoogossso
    ..otgoogossso
    ..ottooooosso
    .osswssssssso
    .osswwsssssto
    ..oswwssstto.
    ...ooossoo...`),
  planet: ink(`....ooooo....
    ...orrrrroo..
    ..orwrrrrroaa
    .orwwrrllraga
    .orwrrlllagro
    .orrrrllaglo.
    .orrrragglro.
    .orraaglllro.
    .oaggrllrrro.
    aagorrrrrro..
    aaa.orrrro...
    .....oooo....`),
};

export const FX = 13,
  FY = 74;
export function figure(name: FigureName, t: number, done: number, popY: number): void {
  const rows = FIGURES[name];
  let n = 0;
  rows.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      const c = COLORS[ch];
      if (c === undefined) return;
      n++;
      const tx = FX - 6 + x,
        ty = FY - 6 + y + popY,
        r = rnd(n),
        r2 = rnd(n + 500);
      if (done < 0) {
        const k = ease((t - r * 0.35 - (12 - y) * 0.02) / 0.42);
        if (k <= 0) return;
        const sx = 34 + r2 * 18,
          sy = 94,
          a = (1 - k) * 5 * (r - 0.5) * 2;
        dot(
          sx + (tx - sx) * k + Math.sin(k * 6 + r * 6) * a,
          sy + (ty - sy) * k - Math.sin(k * Math.PI) * (6 + 12 * r2),
          k < 0.97 ? (r < 0.5 ? K.gold : K.pale) : K.amber,
        );
      } else if (done === 99) dot(tx, ty, c);
      else {
        if (r < done * 0.9) return;
        const a = Math.atan2(y - 6, x - 6) + (r2 - 0.5),
          d = ease(done) * (8 + 12 * r2);
        dot(tx + Math.cos(a) * d, ty + Math.sin(a) * d - done * 8, r2 < 0.4 ? K.pale : r2 < 0.8 ? (c === K.ink ? K.gold : c) : K.gold);
      }
    }),
  );
}
