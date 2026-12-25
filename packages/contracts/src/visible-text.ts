const HIDDEN_IN_TEXT = /(?![\n\t]|\r\n|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}]\uFE0F?)[\u200D\uFE0F])[\p{Cc}\p{Default_Ignorable_Code_Point}\p{Cf}\u2028\u2029\u2800\u{1D159}]/gu;
const HIDDEN_IN_NAME = /(?! )[\p{Cc}\p{Default_Ignorable_Code_Point}\p{Cf}\p{Z}\u2800\u{1D159}]/gu;

export const VISIBLE_MARK = "\uFFFD";

export const visibleText = (s: string): string => s.replace(HIDDEN_IN_TEXT, VISIBLE_MARK);
export const visibleName = (s: string): string => s.replace(HIDDEN_IN_NAME, VISIBLE_MARK);
