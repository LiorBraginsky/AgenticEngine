export const SECTIONS = [
  { id: "now", title: "Right now", description: "Kept in mind from this conversation" },
  { id: "history", title: "History", description: "Everything you and Engine said", lead: "Everything you and Engine said, latest at the bottom." },
  { id: "facts", title: "Facts", description: "What Engine knows about you", lead: "What Engine knows about you." },
  { id: "rules", title: "Rules", description: "What Engine always does your way" },
] as const;

export type SectionDescriptor = (typeof SECTIONS)[number];
export type SectionId = SectionDescriptor["id"];

export const titleOf = (id: SectionId): string => SECTIONS.find((s) => s.id === id)?.title ?? "";
