import type { JsonSchema } from '../shared/capabilities/types';

export function matchesJsonSchema(schema: JsonSchema, value: unknown): boolean {
  if (schema.enum && !schema.enum.some((entry) => entry === value)) return false;
  switch (schema.type) {
    case undefined:
      return true;
    case 'string':
      return (
        typeof value === 'string' &&
        (schema.minLength === undefined || value.length >= schema.minLength)
      );
    case 'number':
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        (schema.minimum === undefined || value >= schema.minimum)
      );
    case 'integer':
      return (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        (schema.minimum === undefined || value >= schema.minimum)
      );
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    case 'array': {
      if (!Array.isArray(value)) return false;
      if (
        schema.uniqueItems &&
        new Set(value.map((item) => JSON.stringify(item))).size !== value.length
      ) {
        return false;
      }
      if (!schema.items) return true;
      const itemSchema = schema.items;
      return value.every((item) => matchesJsonSchema(itemSchema, item));
    }
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const candidate = value as Record<string, unknown>;
      const properties = schema.properties ?? {};
      if (schema.required?.some((key) => !Object.hasOwn(candidate, key))) return false;
      if (
        schema.additionalProperties === false &&
        Object.keys(candidate).some((key) => !Object.hasOwn(properties, key))
      ) {
        return false;
      }
      for (const [key, propertySchema] of Object.entries(properties)) {
        if (Object.hasOwn(candidate, key) && !matchesJsonSchema(propertySchema, candidate[key])) {
          return false;
        }
      }
      for (const [key, dependents] of Object.entries(schema.dependentRequired ?? {})) {
        if (
          Object.hasOwn(candidate, key) &&
          dependents.some((dependent) => !Object.hasOwn(candidate, dependent))
        ) {
          return false;
        }
      }
      return true;
    }
  }
}
