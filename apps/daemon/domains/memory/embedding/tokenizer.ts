import { readText } from "@agentic/kernel";
import { TokenizerLoader } from "@lenml/tokenizers";

export interface WordPieceIds {
  inputIds: number[];
  attentionMask: number[];
}

type PreTrainedTokenizer = ReturnType<typeof TokenizerLoader.fromPreTrained>;
type TokenizerFile = NonNullable<Parameters<typeof TokenizerLoader.fromPreTrained>[0]["tokenizerJSON"]>;

function isTokenizerFile(x: unknown): x is TokenizerFile {
  return typeof x === "object" && x !== null && "model" in x && typeof x.model === "object" && x.model !== null;
}

export const MODEL_MAX_POSITIONS = 512;

export function truncateEncoding(ids: WordPieceIds, maxPositions = MODEL_MAX_POSITIONS): WordPieceIds {
  if (ids.inputIds.length <= maxPositions) return ids;
  return {
    inputIds: ids.inputIds.slice(0, maxPositions),
    attentionMask: ids.attentionMask.slice(0, maxPositions),
  };
}

export class TextTokenizer {
  private constructor(private readonly tokenizer: PreTrainedTokenizer) {}

  static async fromFile(tokenizerJsonPath: string): Promise<TextTokenizer> {
    const tokenizerJSON: unknown = JSON.parse(readText(tokenizerJsonPath));
    if (!isTokenizerFile(tokenizerJSON)) throw new Error("tokenizer.json has no model section");
    const split = tokenizerJSON.pre_tokenizer as { type?: string; prepend_scheme?: string; add_prefix_space?: boolean } | null;
    if (split?.type === "Metaspace" && split.prepend_scheme === "always") split.add_prefix_space = true;
    const tokenizer = TokenizerLoader.fromPreTrained({ tokenizerJSON, tokenizerConfig: {} });
    return new TextTokenizer(tokenizer);
  }

  encode(text: string): WordPieceIds {
    const encoded = this.tokenizer(text.replace(/\s+/gu, " ").trim()) as { input_ids: number[]; attention_mask: number[] };
    return truncateEncoding({ inputIds: encoded.input_ids, attentionMask: encoded.attention_mask });
  }
}
