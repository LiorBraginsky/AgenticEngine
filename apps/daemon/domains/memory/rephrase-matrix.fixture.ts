export interface RephraseCase {
  klass: string;
  text: string;
  canonical: string;
  axis: "display" | "canonical";
}

export const ANCHOR = {
  canonical: "favorite color blue",
  display: "мій улюблений колір синій",
} as const;

export const SAME_CANONICAL: RephraseCase[] = [
  { klass: "exact",            text: "favorite color is blue",         canonical: "favorite color blue", axis: "display" },
  { klass: "connector-drop",   text: "favorite color blue",            canonical: "favorite color blue", axis: "display" },
  { klass: "uppercase",        text: "FAVORITE COLOR IS BLUE",         canonical: "favorite color blue", axis: "display" },
  { klass: "title-case",       text: "Favorite Color Is Blue",         canonical: "favorite color blue", axis: "display" },
  { klass: "trailing-punct",   text: "favorite color is blue.",        canonical: "favorite color blue", axis: "display" },
  { klass: "extra-whitespace", text: "favorite   color   blue",        canonical: "favorite color blue", axis: "display" },
  { klass: "internal-punct",   text: "favorite color: blue",           canonical: "favorite color blue", axis: "canonical" },
  { klass: "british-spelling", text: "favourite colour is blue",       canonical: "favorite color blue", axis: "canonical" },
  { klass: "ordinal-echo",     text: "3. favorite color is blue",      canonical: "favorite color blue", axis: "canonical" },
  { klass: "possessive",       text: "user's favorite color is blue",  canonical: "favorite color blue", axis: "canonical" },
  { klass: "uk-exact",         text: "мій улюблений колір синій",       canonical: "favorite color blue", axis: "canonical" },
  { klass: "uk-connector",     text: "улюблений колір — синій",         canonical: "favorite color blue", axis: "canonical" },
  { klass: "uk-reworded",      text: "найбільше люблю синій колір",      canonical: "favorite color blue", axis: "canonical" },
  { klass: "uk-word-order",    text: "синій — мій улюблений колір",     canonical: "favorite color blue", axis: "canonical" },
  { klass: "en-paraphrase",    text: "I love the color blue the most",  canonical: "favorite color blue", axis: "canonical" },
  { klass: "mixed-script",     text: "favorite колір is blue",          canonical: "favorite color blue", axis: "canonical" },
];

export const DIFFERENT_CANONICAL_RESIDUAL: RephraseCase = {
  klass: "residual-different-canonical",
  text: "надає перевагу холодним відтінкам",
  canonical: "prefers cool shades",
  axis: "canonical",
};

export const NEGATIVE_CONTROLS: RephraseCase[] = [
  { klass: "neg-food-en", text: "favorite food is pizza", canonical: "favorite food pizza", axis: "display" },
  { klass: "neg-food-uk", text: "улюблена їжа — піца",    canonical: "favorite food pizza", axis: "canonical" },
];
