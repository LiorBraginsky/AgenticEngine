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

const isFunction = (node) => /Function/.test(node.type);

function testBody(node) {
  let fn = node.parent;
  while (fn && !isFunction(fn)) fn = fn.parent;
  if (fn?.parent.type !== "CallExpression" || !fn.parent.arguments.includes(fn)) return null;
  let callee = fn.parent.callee;
  while (callee.type === "CallExpression" || callee.type === "MemberExpression") callee = callee.type === "CallExpression" ? callee.callee : callee.object;
  return callee.type === "Identifier" && /^(test|it)$/.test(callee.name) ? fn : null;
}

const silentTestExit = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      branch: "This test passes without checking anything when the condition goes the other way. Put an expect on {{names}} before the if, or use test.if(...) when the condition is about the machine.",
      gaveUp: "This test passes without checking anything when the try block throws. Let it throw, or use test.if(...) when the condition is about the machine.",
      caught: "This test passes when nothing is thrown. Use expect(...).toThrow() or expect(promise).rejects, or call expect.unreachable() at the end of the try block.",
    },
  },
  create(context) {
    const { sourceCode } = context;
    const variables = (node) => {
      const names = new Set();
      const visit = (n) => {
        if (n.type === "Identifier") names.add(n.name);
        for (const key of sourceCode.visitorKeys[n.type] ?? []) {
          if (key === "typeAnnotation" || (key === "property" && !n.computed)) continue;
          for (const child of [n[key]].flat()) if (child) visit(child);
        }
      };
      visit(node);
      return names;
    };
    const expects = new Map();
    const exits = [];
    const note = (node) => {
      const body = testBody(node);
      if (body) exits.push({ node, body });
    };
    const alwaysThrows = (block) => {
      const last = block.body.at(-1);
      return last?.type === "ThrowStatement" || (last?.type === "ExpressionStatement" && sourceCode.getText(last).startsWith("expect.unreachable("));
    };
    const checks = (node) => node != null && /\bexpect\b/.test(sourceCode.getText(node));
    return {
      "CallExpression[callee.name='expect']"(node) {
        note(node);
        const body = testBody(node);
        if (body) expects.set(body, [...(expects.get(body) ?? []), node]);
      },
      ReturnStatement: note,
      "Program:exit"() {
        const reported = new Set();
        for (const { node, body } of exits) {
          for (let child = node, at = node.parent; at !== body; child = at, at = at.parent) {
            if (reported.has(at)) continue;
            if (at.type === "CatchClause" && (node.type === "ReturnStatement" || !alwaysThrows(at.parent.block))) {
              reported.add(at);
              context.report({ node: at, messageId: node.type === "ReturnStatement" ? "gaveUp" : "caught" });
            }
            if (at.type !== "IfStatement" || child === at.test) continue;
            if (node.type !== "ReturnStatement" && checks(at.consequent) && checks(at.alternate)) continue;
            const names = [...variables(at.test)];
            const seen = new Set((expects.get(body) ?? []).filter((e) => e.range[1] <= at.range[0]).flatMap((e) => e.arguments.flatMap((a) => [...variables(a)])));
            const missing = names.filter((name) => !seen.has(name));
            if (missing.length === 0) continue;
            reported.add(at);
            context.report({ node: at, messageId: "branch", data: { names: missing.join(", ") } });
          }
        }
      },
    };
  },
};

const oneDaemonEnv = {
  meta: {
    type: "problem",
    schema: [],
    messages: { env: "This daemon can see the uv, the keys and the clock of this machine. Pass env: daemonEnv({ home, dataDir, port }, { ...what the test needs }) from test-setup/daemon-env.ts." },
  },
  create(context) {
    const { sourceCode } = context;
    const valueOf = (node) => {
      if (node?.type !== "Identifier") return node;
      for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
        const def = scope.set.get(node.name)?.defs[0];
        if (def) return def.node.type === "VariableDeclarator" && def.node.init ? def.node.init : node;
      }
      return node;
    };
    const literals = (node, depth = 0) => {
      const at = valueOf(node);
      if (!at || depth > 8) return [];
      if (at.type === "Literal") return typeof at.value === "string" ? [at.value] : [];
      return (sourceCode.visitorKeys[at.type] ?? []).flatMap((key) => [at[key]].flat().flatMap((child) => literals(child, depth + 1)));
    };
    const property = (node, name) => (node?.type === "ObjectExpression" ? node.properties.find((p) => p.key?.name === name)?.value : undefined);
    const inDaemon = /(^|\/)apps\/daemon\/(src|domains)\//.test(context.filename);
    const entry = inDaemon ? /^index\.ts$|(^|\/)src\/index\.ts$/ : /(^|\/)daemon\/src\/index\.ts$/;
    return {
      "CallExpression:matches([callee.name=/^(startProcess|runProcess|spawn|spawnSync)$/], [callee.property.name=/^(spawn|spawnSync)$/])"(node) {
        const first = valueOf(node.arguments[0]);
        const command = property(first, "cmd") ?? first;
        const words = literals(command);
        if (words.includes("build") || !words.some((word) => entry.test(word))) return;
        const env = valueOf(property(valueOf(node.arguments[1]), "env") ?? property(first, "env"));
        if (env?.type !== "CallExpression" || env.callee.name !== "daemonEnv") context.report({ node, messageId: "env" });
      },
    };
  },
};

const ANY = 1;
const UNKNOWN = 2;

const jsonIsUnknown = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      json: "JSON is typed any, so nothing checks it. Pass it straight to a schema, for example Schema.safeParse(...), or write const body: unknown = ... and check the fields before use.",
    },
  },
  create(context) {
    const { program, esTreeNodeToTSNodeMap } = context.sourceCode.parserServices;
    const checker = program.getTypeChecker();
    return {
      "CallExpression[callee.type='MemberExpression'][callee.property.name=/^(json|parse)$/]"(node) {
        if (node.callee.property.name === "parse" && node.callee.object.name !== "JSON") return;
        const call = esTreeNodeToTSNodeMap.get(node);
        const type = checker.getTypeAtLocation(call);
        const flags = (checker.getAwaitedType(type) ?? type).flags;
        if (!(flags & (ANY | UNKNOWN))) return;
        const read = node.parent.type === "AwaitExpression" ? node.parent : node;
        const isAny = (flags & ANY) !== 0;
        if (isAny ? read.parent.type === "ExpressionStatement" : read.parent.type !== "TSAsExpression") return;
        const wanted = checker.getContextualType(esTreeNodeToTSNodeMap.get(read));
        const given = wanted && (checker.getAwaitedType(wanted) ?? wanted);
        if (given && given.flags & UNKNOWN) return;
        context.report({ node, messageId: "json" });
      },
    };
  },
};

const floating = tseslint.plugin.rules["no-floating-promises"];
const LOST_FAILURE = "If this promise rejects, the daemon exits, and void does not change that. Await it, add .catch(...), or pass it to background(promise, name) from @agentic/kernel, which logs the failure.";
const LOST_OVERLAY_FAILURE = "If this promise rejects, nobody learns of it, and void does not change that. Await it, add .catch(...), or pass it to background(promise, area) from lifecycle/background.ts, which notes the failure.";

const noLostFailure = (message) => ({
  ...floating,
  meta: { ...floating.meta, messages: Object.fromEntries(Object.keys(floating.meta.messages).map((id) => [id, message])) },
});

const REQUEST_READER = /^(json|text|arrayBuffer|bytes|blob|formData|body)$/;

const oneBodyReader = {
  meta: {
    type: "problem",
    schema: [],
    messages: { body: "This reads a request body with no limit on its size. Use readJsonBody(req, { maxBytes }) from @agentic/kernel." },
  },
  create(context) {
    const { program, esTreeNodeToTSNodeMap } = context.sourceCode.parserServices;
    const checker = program.getTypeChecker();
    const isRequest = (type) => {
      const declared = type.target ?? checker.getBaseConstraintOfType(type) ?? type;
      return declared.symbol?.name === "Request" || (declared.types ?? []).some(isRequest) || (declared.isClassOrInterface() && checker.getBaseTypes(declared).some(isRequest));
    };
    const typeOf = (node) => checker.getTypeAtLocation(esTreeNodeToTSNodeMap.get(node));
    const nameOf = (node) => (node.computed ? node.property.value : node.property.name);
    return {
      MemberExpression(node) {
        if (REQUEST_READER.test(nameOf(node)) && isRequest(typeOf(node.object))) context.report({ node, messageId: "body" });
      },
      ObjectPattern(node) {
        const from = node.parent.type === "VariableDeclarator" ? node.parent.init : node;
        if (from && node.properties.some((p) => REQUEST_READER.test(p.key?.name)) && isRequest(typeOf(from))) context.report({ node, messageId: "body" });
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

const SHELL_MESSAGE = "A shell reads its text as a program, so a quote in a value runs as a command. Start the program itself with a list of arguments: runProcess([\"/usr/bin/open\", path]).";
const SHELL_SYNTAX = [
  { selector: "ArrayExpression:has(> Literal.elements[value=/(^|\\/)(sh|bash|zsh|dash|ksh|fish|csh|tcsh)$/]):has(> Literal.elements[value=/^-[a-z]*c[a-z]*$/])", message: SHELL_MESSAGE },
  { selector: "CallExpression > Literal.arguments:first-child[value=/^(.*\\/)?(sh|bash|zsh|dash|ksh|fish|csh|tcsh)$/]", message: SHELL_MESSAGE },
  { selector: "Property:matches([key.name='shell'], [key.value='shell']):matches([value.value=true], [value.value=/./])", message: SHELL_MESSAGE },
  { selector: "TaggedTemplateExpression:matches([tag.name='$'], [tag.object.name='Bun'][tag.property.name='$'])", message: SHELL_MESSAGE },
  { selector: "CallExpression:matches([callee.name=/^(exec|execSync)$/], [callee.property.name='execSync'])", message: SHELL_MESSAGE },
];

const HTML_MESSAGE = "Text put in as HTML can carry a script. Use textContent, or build the elements with h().";
const FIXED = (at) => `:not([${at}.type='Literal']):not([${at}.type='TemplateLiteral'][${at}.expressions.length=0])`;
const HTML_SYNTAX = [
  { selector: `AssignmentExpression:matches([left.property.name=/^(innerHTML|outerHTML)$/], [left.property.value=/^(innerHTML|outerHTML)$/])${FIXED("right")}`, message: HTML_MESSAGE },
  { selector: `Property[key.name=/^(innerHTML|outerHTML)$/][parent.type='ObjectExpression']${FIXED("value")}`, message: HTML_MESSAGE },
  { selector: `CallExpression[callee.property.name='insertAdjacentHTML']${FIXED("arguments.1")}`, message: HTML_MESSAGE },
  { selector: `CallExpression:matches([callee.property.name=/^(setHTMLUnsafe|createContextualFragment)$/], [callee.object.name='document'][callee.property.name=/^write(ln)?$/])${FIXED("arguments.0")}`, message: HTML_MESSAGE },
];

const PRODUCT_SYNTAX = [
  ...SHELL_SYNTAX,
  ...HTML_SYNTAX,
  { selector: `${START_PROGRAM} > ArrayExpression.arguments:first-child > Literal.elements:first-child[value=/^[^/]/]`, message: FULL_PATH_MESSAGE },
  { selector: `${IN_TRANSACTION} CallExpression[callee.name=${FILE_OR_NETWORK_CALL}]`, message: TRANSACTION_MESSAGE },
  { selector: `${IN_TRANSACTION} CallExpression[callee.property.name=${FILE_OR_NETWORK_CALL}]`, message: TRANSACTION_MESSAGE },
  { selector: `${IN_TRANSACTION}[async=true]`, message: "A transaction commits before an async callback finishes. Await first, then run a synchronous transaction." },
];

const DATA_DIR_MESSAGE = "Only packages/kernel/src/platform/data-dir.ts knows where Engine keeps its data, and AGENTIC_DATA_DIR can move it. Call resolveDataDir(), or defaultDataDir(home) for a path that must stay in the home folder.";
const DATA_DIR_SYNTAX = [
  { selector: "Literal[value=/\\.agentic-engine/]", message: DATA_DIR_MESSAGE },
  { selector: "TemplateElement[value.raw=/\\.agentic-engine/]", message: DATA_DIR_MESSAGE },
];

const MODEL_REQUESTS = "/^(requests|chats|bodies)$/";
const REQUEST_ORDER_MESSAGE = "Background work also asks the model, so the last request, or the one after a count, can be another turn's. Find it by what the user said: requestOfTurn(requests, said) from test-setup/turn-request.ts.";
const UNDEFINED_MESSAGE = "toEqual ignores undefined: in Bun [undefined] equals []. Use toStrictEqual, or toHaveLength for a count.";
const recordedRequests = (at) => ["name", "property.name", "callee.name", "callee.property.name", "expression.name", "expression.property.name", "expression.callee.name", "expression.callee.property.name"].map((path) => `[${at}.${path}=${MODEL_REQUESTS}]`).join(", ");

const TEST_SYNTAX = [
  { selector: `MemberExpression[computed=true][property.type!='Literal']:matches(${recordedRequests("object")})`, message: REQUEST_ORDER_MESSAGE },
  { selector: `CallExpression[callee.property.name='at'][arguments.0.type!='Literal']:matches(${recordedRequests("callee.object")})`, message: REQUEST_ORDER_MESSAGE },
  {
    selector: "CallExpression[callee.property.name='toEqual'] > .arguments :matches(ArrayExpression > Identifier, Property > Identifier.value)[name='undefined']",
    message: UNDEFINED_MESSAGE,
  },
];

export default tseslint.config(
  ...tseslint.configs.recommended,
  { ignores: ["node_modules", "dist", "**/dist", "**/*.d.ts", "**/src-tauri/target"] },
  { languageOptions: { globals: { setTimeout: "readonly", setInterval: "readonly" } }, rules: { "no-eval": "error", "no-implied-eval": "error", "no-new-func": "error" } },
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
  {
    files: ["**/*.test.ts"],
    plugins: { "engine-tests": { rules: { "no-silent-exit": silentTestExit } } },
    rules: { "engine-tests/no-silent-exit": "error" },
  },
  {
    files: ["**/*.test.ts", "packages/e2e/**/*.ts", "test-setup/**/*.ts"],
    ignores: ["apps/daemon/domains/secrets/test-isolation.test.ts"],
    plugins: { "engine-daemon": { rules: { "one-env": oneDaemonEnv } } },
    rules: { "engine-daemon/one-env": "error" },
  },
  { ...PRODUCT, rules: { "no-restricted-syntax": ["error", ...PRODUCT_SYNTAX, ...DATA_DIR_SYNTAX] } },
  { files: ["packages/kernel/src/platform/data-dir.ts"], rules: { "no-restricted-syntax": ["error", ...PRODUCT_SYNTAX] } },
  { files: ["**/scripts/**/*.ts"], ignores: ["**/*.test.ts"], rules: { "no-restricted-syntax": ["error", ...SHELL_SYNTAX, ...DATA_DIR_SYNTAX] } },
  {
    files: ["**/*.test.ts"],
    ignores: ["packages/e2e/src/safety-net/**"],
    rules: { "no-restricted-syntax": ["error", ...TEST_SYNTAX] },
  },
  {
    files: PRODUCT.files,
    ignores: [...PRODUCT.ignores, "**/*.test-util.ts", "**/vite.config.ts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    plugins: { "engine-json": { rules: { "is-unknown": jsonIsUnknown } } },
    rules: { "engine-json/is-unknown": "error" },
  },
  {
    files: ["apps/daemon/**/*.ts", "packages/**/*.ts"],
    ignores: [...PRODUCT.ignores, "**/*.test-util.ts"],
    plugins: { "engine-async": { rules: { "no-lost-failure": noLostFailure(LOST_FAILURE) } } },
    rules: { "engine-async/no-lost-failure": ["error", { ignoreVoid: false }] },
  },
  {
    files: ["apps/overlay/src/**/*.ts"],
    ignores: [...PRODUCT.ignores, "**/*.test-util.ts"],
    plugins: { "engine-overlay-async": { rules: { "no-lost-failure": noLostFailure(LOST_OVERLAY_FAILURE) } } },
    rules: { "engine-overlay-async/no-lost-failure": ["error", { ignoreVoid: false }] },
  },
  {
    files: ["apps/daemon/**/*.ts", "packages/**/*.ts"],
    ignores: [...PRODUCT.ignores, "**/*.test-util.ts", "packages/kernel/src/http/read-capped.ts"],
    plugins: { "engine-http": { rules: { "one-body-reader": oneBodyReader } } },
    rules: { "engine-http/one-body-reader": "error" },
  },
);
