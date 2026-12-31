import { z } from "zod";

const Items = z.array(z.unknown()).max(5000);

export function readItems<T extends z.ZodTypeAny>(items: unknown, schema: T): z.output<T>[] | undefined {
  const list = Items.safeParse(items);
  return list.success ? list.data.flatMap((item) => {
    const read = schema.safeParse(item);
    return read.success ? [read.data as z.output<T>] : [];
  }) : undefined;
}
