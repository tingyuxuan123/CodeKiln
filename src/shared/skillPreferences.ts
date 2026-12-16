/** Only opaque per-file keys are portable between the catalog and local settings. */
export function normalizeDisabledSkillKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (key): key is string =>
          typeof key === 'string' && /^(global|project:[\w-]{1,128}):[a-f0-9]{64}$/.test(key)
      )
    ),
  ];
}
