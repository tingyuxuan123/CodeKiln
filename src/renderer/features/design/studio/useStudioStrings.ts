import { normalizeLocale, translate } from '@shared/i18n';
import { useDesignLocale } from '../host/locale';

// Both windows project their current language into this non-persisted store.
export function useStudioStrings() {
  const locale = useDesignLocale((state) => normalizeLocale(state.locale));
  return {
    t: (key: string, params?: Record<string, string | number>) => translate(locale, key, params),
  };
}
