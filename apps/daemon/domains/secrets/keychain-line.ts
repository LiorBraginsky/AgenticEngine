export type SetResult = { ok: true } | { ok: false; detail: string };

const KEY_VALUE = /^[A-Za-z0-9._~+/=:@-]+$/;

export function isAcceptableKeyValue(value: string): boolean {
  return KEY_VALUE.test(value);
}

export const SECURITY_LINE_MAX = 4_000;

export function securityAddLine(service: string, account: string, value: string): string | null {
  const line = `add-generic-password -U -s ${service} -a ${account} -w ${value}\n`;
  return Buffer.byteLength(line) > SECURITY_LINE_MAX ? null : line;
}
