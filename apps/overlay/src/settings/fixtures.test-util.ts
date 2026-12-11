/** Shared test fixture: a settings view as GET /settings returns it. */
import type { SettingsView } from "./types.js";

export function sampleView(): SettingsView {
  return {
    settings: {
      version: 1,
      agent: "default",
      models: { brain: null, fast: null, memory: null },
      endpoints: { ollama: { baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama" } },
      voice: { enabled: false, stt: "parakeet-tdt-0.6b-v3-uk", tts: { default: "zonos3-mini", languages: {} }, replyLanguage: "auto" },
      presence: { mode: "orb", character: "ember" },
      hotkeys: { palette: "CommandOrControl+Shift+Space", voice: "Alt+Shift+Space" },
      proactivity: { remember: "armed", prepare: "armed", speakFirst: "never", quietHours: { start: "21:00", end: "08:00" }, privatePlace: false, mutedUntil: null, silenced: [] },
    },
    status: {
      loadError: null,
      restartRequired: false,
      overriddenByEnv: [],
      runningAgent: "mock",
      running: {
        brain: { ref: "anthropic:claude-sonnet-4-6", error: null },
        fast: { ref: "anthropic:claude-haiku-5-5", error: null },
        memory: { ref: "anthropic:claude-haiku-5-5", error: null },
      },
      keys: [
        { name: "ANTHROPIC_API_KEY", label: "Anthropic", provider: "anthropic", setCommand: "bun run --cwd packages/daemon keychain-set anthropic", state: "present" },
        { name: "GOOGLE_API_KEY", label: "Google", provider: "google", setCommand: "bun run --cwd packages/daemon keychain-set google", state: "missing" },
      ],
    },
    catalog: {
      providers: [
        { vendor: "anthropic", label: "Anthropic (Claude)", connection: "api-key", keyProvider: "anthropic", suggestedModels: ["claude-sonnet-4-6"] },
        { vendor: "openai-compat", label: "Local model", connection: "local", suggestedModels: ["qwen3:8b"] },
        { vendor: "chatgpt", label: "Sign in with ChatGPT", connection: "sign-in", suggestedModels: [], comingSoon: true },
      ],
      voiceModels: [
        { id: "parakeet-tdt-0.6b-v3-uk", stage: "stt", label: "Parakeet", languages: ["uk", "en", "ru"], sizeMb: 640, license: "CC-BY-4.0", isDefault: true },
        { id: "whisper-large-v3-turbo", stage: "stt", label: "Whisper", languages: ["uk", "en", "ru"], sizeMb: 1600, license: "MIT", isDefault: false },
        { id: "holos-uk", stage: "tts", label: "Holos", languages: ["uk"], sizeMb: 0, license: "tbc", isDefault: false },
        { id: "kokoro-en", stage: "tts", label: "Kokoro", languages: ["en"], sizeMb: 330, license: "Apache-2.0", isDefault: false },
        { id: "qwen3-tts-ru", stage: "tts", label: "Qwen3", languages: ["ru"], sizeMb: 1200, license: "Apache-2.0", isDefault: false },
        { id: "zonos3-mini", stage: "tts", label: "ZONOS3-Mini", languages: ["uk", "en", "ru"], sizeMb: 1410, license: "Apache-2.0", isDefault: true },
        { id: "macos-say", stage: "tts", label: "macOS", languages: ["uk", "en", "ru"], sizeMb: 0, license: "system", isDefault: false },
      ],
      replyLanguages: ["auto", "uk", "en", "ru"],
      permissionLevels: ["never", "once", "armed"],
      presenceModes: ["character", "orb", "voice-only"],
      characters: ["ember", "bit"],
    },
  };
}
