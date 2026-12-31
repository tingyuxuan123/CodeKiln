import { normalizeLocale } from '@shared/i18n';
import { useDesignLocale } from '../../host/locale';

const zh = {
  'Clip content': '裁剪内容',
  'Different fills. Use + to replace all.': '存在不同填充，点击 + 统一替换',
  'Light gray': '浅灰',
  'Pure white': '纯白',
  'Dark gray': '深灰',
  Canvas: '画布',
  Layer: '图层',
  'Expand long page': '展开长页',
  'Text alignment': '文字对齐',
  'Text box': '文本框',
  'Align and distribute': '对齐与分布',
  Distribution: '分布',
};
export function useControlStrings() {
  const locale = useDesignLocale((state) => normalizeLocale(state.locale));
  return (key: keyof typeof zh) => (locale === 'zh' ? zh[key] : key);
}
