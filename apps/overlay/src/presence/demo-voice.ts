const LEVEL_MS = 60;
const VOICE_FADE = 0.12;

const speechLevel = (sec: number): number =>
  Math.max(0, 0.42 + 0.3 * Math.sin(sec * 7.1) * Math.sin(sec * 2.3) + 0.18 * Math.sin(sec * 13));

export function demoVoice(isHeard: () => boolean, setLevel: (level: number) => void): () => void {
  let voice = 0;
  const levels = setInterval(() => {
    const goal = isHeard() ? 1 : 0;
    voice += (goal - voice) * VOICE_FADE;
    if (goal === 0 && voice < 0.001) voice = 0;
    setLevel(voice * speechLevel(performance.now() / 1000));
  }, LEVEL_MS);
  return () => clearInterval(levels);
}
