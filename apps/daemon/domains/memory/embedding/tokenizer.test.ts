import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { truncateEncoding, MODEL_MAX_POSITIONS, XlmRobertaTokenizer } from "./tokenizer.js";

test("truncateEncoding caps a >512-token encoding to MODEL_MAX_POSITIONS (first-N), aligning ids+mask", () => {
  const n = 25308; // the live-failure token count (D3 demo 2026-07-16)
  const ids = {
    inputIds: Array.from({ length: n }, (_, i) => i),
    attentionMask: Array.from({ length: n }, () => 1),
  };
  const out = truncateEncoding(ids);
  expect(out.inputIds.length).toBe(MODEL_MAX_POSITIONS);
  expect(out.attentionMask.length).toBe(MODEL_MAX_POSITIONS);
  expect(out.inputIds[0]).toBe(0);                            // head-of-doc preserved
  expect(out.inputIds[MODEL_MAX_POSITIONS - 1]).toBe(MODEL_MAX_POSITIONS - 1);
});

test("truncateEncoding leaves an at/under-cap encoding unchanged (same reference)", () => {
  const ids = { inputIds: [0, 5, 9, 2], attentionMask: [1, 1, 1, 1] };
  expect(truncateEncoding(ids)).toBe(ids);                    // no copy when nothing to cut
});

test("encode never gives the model more than its 512 positions, however long the text", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tokenizer-cap-"));
  try {
    const file = join(dir, "tokenizer.json");
    writeFileSync(file, JSON.stringify({
      version: "1.0", truncation: null, padding: null, added_tokens: [], normalizer: null,
      pre_tokenizer: { type: "Whitespace" }, post_processor: null, decoder: null,
      model: { type: "WordPiece", unk_token: "[UNK]", continuing_subword_prefix: "##", max_input_chars_per_word: 100, vocab: { "[UNK]": 0, tea: 1 } },
    }));
    const tokenizer = await XlmRobertaTokenizer.fromFile(file);
    expect(tokenizer.encode("tea tea tea").inputIds).toEqual([1, 1, 1]);
    const long = tokenizer.encode("tea ".repeat(2000));
    expect(long.inputIds).toHaveLength(512);
    expect(long.attentionMask).toHaveLength(512);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
