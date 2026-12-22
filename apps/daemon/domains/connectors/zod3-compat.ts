import { z } from "zod4";

export const maxUnits = (max: number) => (ctx: z.core.ParsePayload<string>): void => {
  if (ctx.value.length > max) {
    ctx.issues.push({ code: "too_big", origin: "string", maximum: max, inclusive: true, input: ctx.value, continue: true });
  }
};

function failures(schema: z.ZodType, value: unknown): z.core.$ZodRawIssue[] {
  const r = schema.safeParse(value, { reportInput: true });
  if (r.success) return [];
  return r.error.issues.map((iss) => {
    const raw: Record<string, unknown> = { ...iss };
    delete raw["message"];
    return raw as unknown as z.core.$ZodRawIssue;
  });
}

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
    return {};
  }, z.record(key, value));
}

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

export const zod3Message: z.core.$ZodErrorMap = (iss) => {
  switch (iss.code) {
    case "invalid_type":
      return typeMessage(iss.expected === "record" ? "object" : iss.expected, iss.input);
    case "invalid_value": {
      const def = (iss.inst as { _zod?: { def?: { type?: string } } } | undefined)?._zod?.def;
      if (def?.type === "literal") return `Invalid literal value, expected ${JSON.stringify(iss.values[0])}`;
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

const withoutLengthOfWrongType = (issues: readonly z.core.$ZodIssue[]): z.core.$ZodIssue[] =>
  issues.filter(
    (iss) => !((iss.code === "too_big" || iss.code === "too_small") && issues.some((t) => t.code === "invalid_type" && samePath(t.path, iss.path))),
  );

export type Zod3SafeParse<T> = { success: true; data: T } | { success: false; error: { issues: z.core.$ZodIssue[] } };

export function zod3Issues<T>(schema: z.ZodType<T>): { safeParse(input: unknown): Zod3SafeParse<T> } {
  return {
    safeParse(input) {
      const r = schema.safeParse(input, { error: zod3Message });
      return r.success ? { success: true, data: r.data } : { success: false, error: { issues: withoutLengthOfWrongType(r.error.issues) } };
    },
  };
}
