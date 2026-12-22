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

const PRODUCT = {
  files: ["apps/**/*.ts", "packages/**/*.ts"],
  ignores: ["**/*.test.ts", "**/*.fixture.ts", "**/fixtures/**", "**/testing/**", "**/scripts/**", "packages/e2e/**"],
};

const IN_TRANSACTION = "CallExpression[callee.property.name='transaction'] > :function.arguments";
const FILE_OR_NETWORK_CALL = "/^(append|write|copy|rename|truncate|ftruncate|rm|unlink|mkdir|chmod)\\w*Sync$|^(writeFileAtomic|moveFile|removeFile|ensureDir|downloadToFile|fetch\\w*|\\w*[mM]irror\\w*)$/";
const TRANSACTION_MESSAGE = "A rolled back transaction cannot take this back. Collect the data inside, then write the file, the mirror or the network after the transaction returns.";

const START_PROGRAM = "CallExpression:matches([callee.name=/^(runProcess|startProcess)$/], [callee.property.name=/^(spawn|spawnSync)$/])";
const FULL_PATH_MESSAGE = "PATH decides which program this runs. Write the full path, for example /usr/bin/open.";

const PRODUCT_SYNTAX = [
  { selector: `${START_PROGRAM} > ArrayExpression.arguments:first-child > Literal.elements:first-child[value=/^[^/]/]`, message: FULL_PATH_MESSAGE },
  { selector: `${IN_TRANSACTION} CallExpression[callee.name=${FILE_OR_NETWORK_CALL}]`, message: TRANSACTION_MESSAGE },
  { selector: `${IN_TRANSACTION} CallExpression[callee.property.name=${FILE_OR_NETWORK_CALL}]`, message: TRANSACTION_MESSAGE },
  { selector: `${IN_TRANSACTION}[async=true]`, message: "A transaction commits before an async callback finishes. Await first, then run a synchronous transaction." },
];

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
  { ...PRODUCT, rules: { "no-restricted-syntax": ["error", ...PRODUCT_SYNTAX] } },
);
