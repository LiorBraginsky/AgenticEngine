export const READ: readonly string[] = [
  "Hi! I'm Engine. Let's check how I sound in English.",
  "Your meeting with Anna Shevchuk moved to Thursday, at a quarter past four.",
  "Привіт! Тепер перевіримо, як я звучу українською.",
  "На рахунку залишилось 2 480 гривень, а рахунок за світло 612 гривень.",
  "Я закрив pull request 642, всі tests зелені.",
];

export interface Step {
  ask: string;
  answer: string;
  interrupt?: true;
}

export const TALK: readonly Step[] = [
  { ask: "Hi! What's on my calendar today?", answer: "Two meetings today: Anna at 10:30, and the team at 3 in the afternoon." },
  { ask: "Слухай, а шо там по погоді на завтра, бо я хз як вдягатись.", answer: "Завтра вісім градусів, після обіду дощ. Візьми куртку." },
  { ask: "Відкрий pull request шістсот сорок два і скажи, чи tests зелені.", answer: "У pull request 642 усі 14 перевірок зелені." },
  {
    ask: "Tell me how your memory works.",
    answer: "I remember what matters from our talks: names, plans and your preferences. You can see every note in Settings, correct it or erase it. If something has not come up for a long time, I look it up in my memory first, and only then I answer.",
    interrupt: true,
  },
  { ask: "Stop, that's enough, I got it.", answer: "Okay, stopping." },
  { ask: "Скільки я витратив на каву цього місяця?", answer: "Цього місяця 1 240 гривень, переважно в будні." },
];
