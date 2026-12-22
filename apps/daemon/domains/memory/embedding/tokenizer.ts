import { readText } from "@agentic/kernel";
import { TokenizerLoader } from "@lenml/tokenizers";

export interface WordPieceIds {
  inputIds: number[];
  attentionMask: number[];
}

type PreTrainedTokenizer = ReturnType<typeof TokenizerLoader.fromPreTrained>;

export const MODEL_MAX_POSITIONS = 512;

export function truncateEncoding(ids: WordPieceIds, maxPositions = MODEL_MAX_POSITIONS): WordPieceIds {
  if (ids.inputIds.length <= maxPositions) return ids;
  return {
    inputIds: ids.inputIds.slice(0, maxPositions),
    attentionMask: ids.attentionMask.slice(0, maxPositions),
  };
}

export class XlmRobertaTokenizer {
  private constructor(private readonly tokenizer: PreTrainedTokenizer) {}

  static async fromFile(tokenizerJsonPath: string): Promise<XlmRobertaTokenizer> {
    const tokenizerJSON = JSON.parse(readText(tokenizerJsonPath));
    const tokenizer = TokenizerLoader.fromPreTrained({ tokenizerJSON, tokenizerConfig: {} });
    return new XlmRobertaTokenizer(tokenizer);
  }

  encode(text: string): WordPieceIds {
    const encoded = this.tokenizer(text) as { input_ids: number[]; attention_mask: number[] };
    return truncateEncoding({ inputIds: encoded.input_ids, attentionMask: encoded.attention_mask });
  }
}
