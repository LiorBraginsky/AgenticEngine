/**
 * Keeps the connector schemas (types.ts, on zod 4) behaving as they did on zod 3, where zod 4
 * differs in a way a caller can see:
 *   - string length: zod 4's `.max()` counts code points; connectors.json and the HTTP bodies were
 *     checked in UTF-16 units (`.length`). `maxUnits` checks units.
 *   - records: zod 4 skips an own "__proto__" key (JSON.parse makes one) and the value of a key
 *     that failed; zod 3 checked both. `zod3Record` checks every entry as zod 3 did.
 *   - error text: the first issue's message is returned in HTTP 400 bodies and shown in Settings.
 *     `zod3Issues` parses with zod 3's English messages and zod 3's issues.
 */
import { z } from "zod4";

/** At most `max` UTF-16 units; the same issue (`too_big`, origin string) `.max()` raises. */
export const maxUnits = (max: number) => (ctx: z.core.ParsePayload<string>): void => {
  if (ctx.value.length > max) {
    ctx.issues.push({ code: "too_big", origin: "string", maximum: max, inclusive: true, input: ctx.value, continue: true });
  }
};

/** The issues of `schema` on `value`, without messages (the parse that reports them sets those). */
function failures(schema: z.ZodType, value: unknown): z.core.$ZodRawIssue[] {
  const r = schema.safeParse(value, { reportInput: true });
  if (r.success) return [];
  return r.error.issues.map((iss) => {
    const raw: Record<string, unknown> = { ...iss };
    delete raw["message"];
    return raw as unknown as z.core.$ZodRawIssue;
  });
}

/**
 * `z.record(key, value)` that checks every entry as zod 3 did: each own enumerable key (an own
 * "__proto__" included) and each value (also when its key failed), in key order. Any failure stops
 * the parse with those issues; otherwise `z.record` builds the output, which, as on zod 3, has no
 * "__proto__" entry.
 */
export function zod3Record<K extends z.core.$ZodRecordKey & z.ZodType, V extends z.ZodType>(key: K, value: V) {
  return z.preprocess((input, payload) => {
    if (input === null || typeof input !== "object" || Array.isArray(input)) return input;
    const issues: z.core.$ZodRawIssue[] = [];
    for (const k in input) {
      for (const iss of failures(key, k)) issues.push({ ...iss, path: [k, ...(iss.path ?? [])] });
      for (const iss of failures(value, (input as Record<string, unknown>)[k])) issues.push({ ...iss, path: [k, ...(iss.path ?? [])] });
    }
    if (issues.length === 0) return input;
    payload.issues.push(...issues);
    // The pipe goes on after an unrecognized-key issue; give the record nothing to report twice.
    return {};
  }, z.record(key, value));
}

/** zod 3's name for the type of a value (its `ZodParsedType`), as used in its messages. */
function parsedType(v: unknown): string {
  switch (typeof v) {
    case "number":
      return Number.isNaN(v) ? "nan" : "number";
    case "object":
      if (v === null) return "null";
      if (Array.isArray(v)) return "array";
      if (typeof (v as { then?: unknown }).then === "function" && typeof (v as { catch?: unknown }).catch === "function") return "promise";
      if (v instanceof Map) return "map";
      if (v instanceof Set) return "set";
      if (v instanceof Date) return "date";
      return "object";
    default:
      return typeof v;
  }
}

const joinValues = (values: readonly unknown[], sep = " | "): string =>
  values.map((v) => (typeof v === "string" ? `'${v}'` : String(v))).join(sep);

const typeMessage = (expected: string, input: unknown): string => {
  const received = parsedType(input);
  return received === "undefined" ? "Required" : `Expected ${expected}, received ${received}`;
};

/** zod 3's English message for a zod 4 issue, for the issue kinds the connector schemas raise. */
export const zod3Message: z.core.$ZodErrorMap = (iss) => {
  switch (iss.code) {
    case "invalid_type":
      return typeMessage(iss.expected === "record" ? "object" : iss.expected, iss.input);
    case "invalid_value": {
      const def = (iss.inst as { _zod?: { def?: { type?: string } } } | undefined)?._zod?.def;
      if (def?.type === "literal") return `Invalid literal value, expected ${JSON.stringify(iss.values[0])}`;
      // zod 3's enum: a non-string is a type error naming the options; a string, an enum error.
      if (typeof iss.input !== "string") return typeMessage(joinValues(iss.values), iss.input);
      return `Invalid enum value. Expected ${joinValues(iss.values)}, received '${iss.input}'`;
    }
    case "too_small":
    case "too_big": {
      const small = iss.code === "too_small";
      const bound = small ? iss.minimum : iss.maximum;
      const word = iss.exact ? "exactly" : iss.inclusive ? (small ? "at least" : "at most") : null;
      if (iss.origin === "string") return `String must contain ${word ?? (small ? "over" : "under")} ${bound} character(s)`;
      if (iss.origin === "array") return `Array must contain ${word ?? (small ? "more than" : "less than")} ${bound} element(s)`;
      return "Invalid input";
    }
    case "invalid_format":
      // A regex: the only string format the connector schemas use.
      return "Invalid";
    case "unrecognized_keys":
      return `Unrecognized key(s) in object: ${joinValues(iss.keys, ", ")}`;
    case "invalid_union":
      return iss.note === "No matching discriminator" && "options" in iss
        ? `Invalid discriminator value. Expected ${joinValues(iss.options as readonly unknown[])}`
        : "Invalid input";
    default:
      return "Invalid input";
  }
};

const samePath = (a: readonly PropertyKey[], b: readonly PropertyKey[]): boolean => a.length === b.length && a.every((p, i) => p === b[i]);

/**
 * zod 4 still runs a length check on a value that failed its type check when that value has a
 * length (a string where an array belongs, or the reverse); zod 3 did not. Drop such issues.
 */
const withoutLengthOfWrongType = (issues: readonly z.core.$ZodIssue[]): z.core.$ZodIssue[] =>
  issues.filter(
    (iss) => !((iss.code === "too_big" || iss.code === "too_small") && issues.some((t) => t.code === "invalid_type" && samePath(t.path, iss.path))),
  );

export type Zod3SafeParse<T> = { success: true; data: T } | { success: false; error: { issues: z.core.$ZodIssue[] } };

/**
 * `schema.safeParse` with zod 3's messages and issues, in zod 3's order. One known difference in
 * the list, never in its first issue: for an array over its `.max()` zod 4 stops at the length
 * issue, where zod 3 went on to list the element issues after it.
 */
export function zod3Issues<T>(schema: z.ZodType<T>): { safeParse(input: unknown): Zod3SafeParse<T> } {
  return {
    safeParse(input) {
      const r = schema.safeParse(input, { error: zod3Message });
      return r.success ? { success: true, data: r.data } : { success: false, error: { issues: withoutLengthOfWrongType(r.error.issues) } };
    },
  };
}
