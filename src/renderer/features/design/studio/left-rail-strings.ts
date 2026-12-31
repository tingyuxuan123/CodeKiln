import { normalizeLocale, translate } from '@shared/i18n';
import { useDesignLocale } from '../host/locale';

const zh: Record<string, string> = {
  Variables: '变量',
  'Search layers…': '搜索图层…',
  'Collapse all': '全部折叠',
  'Expand artboard': '展开画板',
  'Collapse artboard': '折叠画板',
  'No layers': '暂无图层',
  'Could not read layers': '无法读取图层',
  'Add color variable': '新增颜色变量',
  'Delete color variable': '删除颜色变量',
  'Variable name': '变量名',
  'Choose a unique name starting with a letter. Use lowercase letters, numbers and hyphens.':
    '名称不能重复。请以小写字母开头，仅使用小写字母、数字和连字符。',
  'Design system presets': '设计体系预设',
  Icon: '图标',
};

export function useLeftRailStrings() {
  const locale = useDesignLocale((state) => normalizeLocale(state.locale));
  return {
    t: (key: string) =>
      locale === 'zh' && Object.hasOwn(zh, key) ? zh[key] : translate(locale, key),
  };
}
