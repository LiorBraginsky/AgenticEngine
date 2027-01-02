import { titleOf } from "../memory/sections.js";
import { LANGUAGE_PACKS } from "../onboarding/language.js";
import type { PageId } from "./page-list.js";

export interface Setting {
  id: string;
  name: string;
  page: PageId;
  words?: string;
}

const LANGUAGES = Object.values(LANGUAGE_PACKS).map((l) => `${l.english} ${l.name}`).join(" ");

export const SETTINGS = [
  { id: "open-engine", name: "Open the palette", page: "general", words: "type to engine open keyboard shortcut hotkey keys palette command window" },
  { id: "talk-to-engine", name: "Call the orb", page: "general", words: "talk to engine me speak keyboard shortcut hotkey keys voice microphone" },
  { id: "version", name: "Version", page: "general", words: "about update number" },
  { id: "logs", name: "Show logs", page: "general", words: "log files folder finder errors problem report bug debug" },
  { id: "advanced", name: "Advanced", page: "general", words: "developer expert more" },
  { id: "reset", name: "Reset Engine", page: "general", words: "delete erase clear remove start over data" },

  { id: "theme", name: "Theme", page: "look", words: "appearance dark light mode night" },
  { id: "presence", name: "How Engine appears", page: "look", words: "appearance presence orb voice only character avatar forest spirit pixel mage wizard chibi anime cat animation" },
  { id: "look-choice", name: "Orb, a character or voice only", page: "presence", words: "avatar forest spirit pixel mage wizard chibi anime cat animation states idle listening thinking working speaking" },
  { id: "pill-position", name: "Voice pill position", page: "look", words: "place corner move drag screen" },
  { id: "same-colour", name: "Same colour everywhere", page: "look", words: "color window windows palette cards" },
  { id: "window-colour", name: "Window colour", page: "look", words: "color background gradient tint grain preset" },
  { id: "inner-panel", name: "Inner panel", page: "look", words: "glass solid transparent depth color colour" },

  { id: "voice-on", name: "Voice conversation", page: "voice", words: "turn on off microphone mic talk speak listen" },
  { id: "voice-setup", name: "Voice setup", page: "voice", words: "easy manual cloud how engine listens speaks" },
  { id: "languages", name: "Languages", page: "voice", words: "language you speak add another reply translate" },
  { id: "speaking-speed", name: "Speaking speed", page: "voice", words: "slow normal fast faster slower tempo rate speech" },
  { id: "listens-with", name: "Listens", page: "voice", words: "listens with hears speech recognition microphone transcription dictation model" },
  { id: "speaks-with", name: "Speaks", page: "voice", words: "speaks with voice voices sound speech speaking model" },
  { id: "voice-unused", name: "Not used", page: "voice", words: "unused voice models delete remove free up disk space storage" },
  { id: "voice-models", name: "Get more voice models", page: "voice", words: "all download list" },
  { id: "microphone-silence", name: "Turn the microphone off after silence", page: "voice", words: "mic mute quiet minutes never stop listening automatically limits" },
  { id: "speaks-first", name: "When Engine speaks first", page: "voice", words: "proactive reminders rituals quiet hours private interrupt" },

  { id: "spoken-languages", name: "Languages you speak", page: "languages", words: `add a language remove another model for each language manual ${LANGUAGES}` },
  { id: "reply-language", name: "Reply language", page: "languages", words: "answer translate" },

  { id: "speak-first", name: "Speak first", page: "speaks-first", words: "proactive reminders rituals notifications interrupt tasks" },
  { id: "quiet-hours", name: "Quiet hours", page: "speaks-first", words: "do not disturb night silence mute sleep time tasks" },
  { id: "private-place", name: "This place is private", page: "speaks-first", words: "privacy home office headphones aloud tasks" },
  { id: "speak-first-now", name: "Can Engine speak first right now?", page: "speaks-first", words: "why quiet muted unmute checks restore never for tasks" },

  { id: "now", name: titleOf("now"), page: "memory", words: "current conversation summary keeps in mind" },
  { id: "history", name: titleOf("history"), page: "memory", words: "conversation chat messages said log past" },
  { id: "facts", name: titleOf("facts"), page: "memory", words: "what engine knows about me personal private privacy" },
  { id: "rules", name: titleOf("rules"), page: "memory", words: "always never instructions habits preferences text file prompt" },
  { id: "memory-facts", name: "Remember facts about me", page: "memory", words: "private privacy personal learn" },
  { id: "memory-summaries", name: "Summarise my days", page: "memory", words: "private privacy summary summarize daily diary" },
  { id: "memory-model", name: "Model for memory", page: "memory", words: "uses background remember models ai llm" },

  { id: "now-lines", name: "Delete what Engine keeps in mind", page: "now", words: "forget remove line open questions decided" },
  { id: "said", name: "Read what you and Engine said", page: "history", words: "conversation chat messages log past undo" },
  { id: "known-facts", name: "Find, change or forget a fact", page: "facts", words: "delete remove edit search about me privacy" },
  { id: "rule-list", name: "Write or change your rules", page: "rules", words: "delete remove edit paste always never instructions habits preferences text file prompt" },

  { id: "task-mode", name: "How much Engine does alone", page: "permissions", words: "how tasks work mode manual auto bypass ask approve alone sandbox" },
  { id: "task-folders", name: "Folders tasks may use", page: "permissions", words: "always allow grant files remove revoke internet commands" },
  { id: "connected-apps", name: "What connected apps may do", page: "permissions", words: "connectors mcp tools allow ask first off" },
  { id: "prepare", name: "Prepare things in the background", page: "permissions", words: "proactive triggers ahead tasks" },

  { id: "see-screen", name: "See the screen", page: "connectors", words: "watch look window read privacy private accessibility mac highlight frame turn off" },
  { id: "connectors", name: "Your connectors", page: "connectors", words: "connected mcp integrations apps enable disable sign in check delete" },
  { id: "connector-tools", name: "What each connector may do", page: "connectors", words: "permissions allow ask first auto off approve tools" },
  { id: "add-connector", name: "Add a connector", page: "connectors", words: "mcp server url local catalog import browse new" },

  { id: "answers-now", name: "What thinks, listens and speaks", page: "models", words: "the model that answers you now current brain ai llm problem" },
  { id: "services", name: "Services", page: "models", words: "and api keys connected connect a service another provider account sign in subscription plan how engine thinks token password secret keychain change delete disconnect stop using what is sent privacy data terms who reads" },
  { id: "connect", name: "Connect a service", page: "models", words: "add another new provider account api key voice speech listens speaks" },
  { id: "mac-models", name: "On this Mac", page: "models", words: "local models thinking listening speaking voice offline private free download remove delete disk space models take storage size gb" },

  { id: "my-models", name: "My models", page: "thinks", words: "switch choose change ai llm brain which model answers you remove from the list pause resume rest paused" },
  { id: "model-tools", name: "Engine's tools for this model", page: "thinks", words: "allow can use" },
  { id: "get-models", name: "Get more models", page: "thinks", words: "add a model download new ai llm" },

  { id: "task-thinking", name: "How hard it thinks", page: "model-tasks", words: "background tasks quick balanced careful reasoning effort thinking strength deep smart slow fast cost" },
  { id: "task-models", name: "Models for tasks", page: "model-tasks", words: "background tasks which model may do allow off pause resume rest remove ai llm" },
  { id: "add-task-model", name: "Add a model for tasks", page: "model-tasks", words: "background tasks allow another ai llm" },
  { id: "task-offers", name: "Models you can add for tasks", page: "add-for-tasks", words: "background tasks download free on this mac from your services ai llm" },
  { id: "model-offers", name: "Models you can get", page: "get-models", words: "add a model download free on this mac from your services browse catalogue price" },

  { id: "listen-choice", name: "Which model hears you", page: "listens", words: "listens with choose switch change listening speech recognition microphone transcription" },

  { id: "speak-choice", name: "Which voice speaks to you", page: "speaks", words: "speaks with choose switch change speaking voices sound find a voice" },
  { id: "voice-sound", name: "How the voice sounds", page: "speaks", words: "female male accent voice language listen sample speaker" },

  { id: "voice-downloads", name: "Download a voice model", page: "get-voice", words: "get more listening speaking languages credits licence license size gb" },

  { id: "service-list", name: "Services you can connect", page: "connect", words: "provider account api key your own server other compatible" },

  { id: "limit-total", name: "Limit for the month", page: "spending", words: "money budget cost spend everything together limits" },
  { id: "usage-activity", name: "Where it went", page: "spending", words: "what it went on cost price money spend spent bill tokens calls conversation tasks memory usage chart list" },
  { id: "usage-models", name: "Spending by work, model or service", page: "spending", words: "cost price money spend spent bill tokens calls cache usage" },
  { id: "usage-period", name: "Period", page: "spending", words: "today 7 days week month year all time usage" },
  { id: "limits", name: "Limits for each kind of work", page: "spending", words: "money budget cost spend month" },

  { id: "limit-task", name: "Limit for tasks", page: "limits", words: "money budget cost spend background month" },
  { id: "limit-conversation", name: "Limit for conversation", page: "limits", words: "money budget cost spend talk month" },
  { id: "limit-memory", name: "Limit for memory", page: "limits", words: "money budget cost spend facts summaries month" },
  { id: "limit-reached", name: "When a limit is reached", page: "limits", words: "stop pause ask tell money budget over" },

  { id: "role-models", name: "A model for each job", page: "advanced", words: "model per role brain memory fast provider endpoint" },
  { id: "servers", name: "Your own model servers", page: "connect", words: "custom add your own endpoint name base url address type tools local" },
  { id: "test-agent", name: "Test agent", page: "advanced", words: "developer who answers mock offline real model default" },
  { id: "activity-log", name: "Activity log", page: "advanced", words: "who answers you history turns which model time" },
] as const satisfies readonly Setting[];

export type SettingId = (typeof SETTINGS)[number]["id"];

const NAMES = Object.fromEntries(SETTINGS.map((s) => [s.id, s.name])) as Readonly<Record<SettingId, string>>;

export const nameOf = (id: SettingId): string => NAMES[id];
