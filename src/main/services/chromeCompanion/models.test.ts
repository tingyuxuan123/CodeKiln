import { expect, it } from 'vitest';
import { collectCompanionModels } from './models';

it('only exposes valid display fields, ignoring malformed providers and credential configuration', () => {
  const catalog = collectCompanionModels(
    {
      providers: [
        { id: 'broken' },
        {
          id: 'p',
          name: 'provider',
          baseUrl: 'private',
          apiKey: 'private',
          models: [null, { id: 'm', label: 'model', apiKey: 'private' }],
        },
      ],
      mcpServers: [{ env: { key: 'private' } }],
    },
    { revision: 0, generatedAt: 1, providers: [] },
    () => true
  );
  expect(catalog).toEqual({
    defaultModel: { providerId: 'p', modelId: 'm' },
    models: [{ providerId: 'p', providerName: 'provider', modelId: 'm', modelName: 'model' }],
  });
});
