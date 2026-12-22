import tseslint from "typescript-eslint";
import commentPolicy from "./packages/e2e/src/arch/comment-policy.json" with { type: "json" };

const trimLines = (text) => text.split("\n").map((line) => line.trim()).join("\n");

const noComments = {
  meta: { type: "suggestion", schema: [], messages: { stray: "Delete this comment, let the code or a test say it. Only the owner extends comment-policy.json." } },
  create(context) {
    const { sourceCode } = context;
    const file = context.filename.slice(context.cwd.length + 1).replaceAll("\\", "/");
    const keep = [new RegExp(commentPolicy.directive), new RegExp(commentPolicy.link)];
    const allowed = commentPolicy.allowed.filter((entry) => entry.file === file).map((entry) => trimLines(entry.text));
    const allowedLines = new Set(allowed.flatMap((text) => text.split("\n")).filter((line) => line.startsWith("//")));
    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          const text = trimLines(sourceCode.getText(comment));
          if (comment.type === "Shebang" || keep.some((pattern) => pattern.test(text)) || allowed.includes(text) || allowedLines.has(text)) continue;
          context.report({ loc: comment.loc, messageId: "stray" });
        }
      },
    };
  },
};

export default tseslint.config(
  ...tseslint.configs.recommended,
  { ignores: ["node_modules", "dist", "**/dist", "**/*.d.ts", "**/src-tauri/target"] },
  {
    files: ["apps/daemon/domains/**/*.ts", "apps/daemon/src/**/*.ts"],
    ignores: ["apps/daemon/domains/models/adapters/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["ai", "@ai-sdk/*"], message: "Model SDKs belong in apps/daemon/domains/models/adapters/ (ADR-0019 §2)." },
          ],
        },
      ],
    },
  },
  {
    ignores: ["packages/e2e/src/safety-net/**"],
    plugins: { engine: { rules: { "no-comments": noComments } } },
    rules: { "engine/no-comments": "error" },
  },
);
