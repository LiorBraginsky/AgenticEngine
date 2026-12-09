import tseslint from "typescript-eslint";

export default tseslint.config(
  ...tseslint.configs.recommended,
  { ignores: ["node_modules", "dist", "**/dist", "**/*.d.ts", "**/src-tauri/target"] },
  // ADR-0019 §2 / Phase 2 spec: model SDKs stay inside the model adapters; the rest of the
  // Engine talks to models only through our own `ModelClient` types.
  {
    files: ["packages/daemon/src/**/*.ts"],
    ignores: ["packages/daemon/src/models/adapters/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["ai", "@ai-sdk/*"], message: "Model SDKs belong in packages/daemon/src/models/adapters/ (ADR-0019 §2)." },
          ],
        },
      ],
    },
  },
);
