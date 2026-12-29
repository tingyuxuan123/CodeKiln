declare const memberNameBrand: unique symbol;

export type MemberName = string & { readonly [memberNameBrand]: true };

export const RESERVED_MEMBER_NAMES = ['coordinator', 'all', 'user'] as const;

const MEMBER_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

export type MemberNameError = 'invalid' | 'reserved';

export type ParsedMemberName =
  | { readonly ok: true; readonly name: MemberName }
  | { readonly ok: false; readonly error: MemberNameError };

export function parseMemberName(raw: string): ParsedMemberName {
  const name = raw.startsWith('@') ? raw.slice(1) : raw;
  if ((RESERVED_MEMBER_NAMES as readonly string[]).includes(name)) {
    return { ok: false, error: 'reserved' };
  }
  if (!MEMBER_NAME_PATTERN.test(name)) return { ok: false, error: 'invalid' };
  return { ok: true, name: name as MemberName };
}

export type Participant = MemberName | 'coordinator';
export type Recipient = Participant | 'all';
export type Asker = Participant | 'user';

export type ParsedRecipient =
  | { readonly ok: true; readonly recipient: Recipient }
  | { readonly ok: false; readonly error: 'invalid' };

export function parseRecipient(raw: string): ParsedRecipient {
  const name = raw.startsWith('@') ? raw.slice(1) : raw;
  if (name === 'coordinator' || name === 'all') return { ok: true, recipient: name };
  const parsed = parseMemberName(name);
  return parsed.ok ? { ok: true, recipient: parsed.name } : { ok: false, error: 'invalid' };
}
