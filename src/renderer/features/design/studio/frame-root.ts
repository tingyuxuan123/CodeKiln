import { elementRules } from '@design-engine/src/element-styles';
import { patchJsxElement, staticJsxTree } from '../vetta/src/vetd/jsx-element-patch';
import type { EditableLayer, LayerStyle } from '../vetta/src/vetd/layer-source';

// Only a directly returned, fully static intrinsic root has one definite source
// location. Never invent an instance style override on the basis of a DOM index.
export function frameRoot(id: string, source: string) {
  const root = staticJsxTree(source)?.nodes.get('');
  if (
    !root ||
    !['div', 'section', 'main', 'article'].includes(root.tag) ||
    elementRules(source)?.length !== 0
  )
    return null;
  const style = { ...root.style };
  const baseClasses = new Set(root.className.split(/\s+/));
  if (baseClasses.has('flex')) style.display ??= 'flex';
  if (baseClasses.has('flex-col')) style.flexDirection ??= 'column';
  if (baseClasses.has('flex-wrap')) style.flexWrap ??= 'wrap';
  if (baseClasses.has('overflow-hidden')) style.overflow ??= 'hidden';
  const layer: EditableLayer = {
    index: 0,
    line: root.line,
    column: root.column,
    kind: 'group',
    style,
  };
  return {
    layer,
    apply: (patch: LayerStyle) => {
      if (
        !Object.keys(patch).every((key) =>
          /^(?:display|overflow|flexDirection|flexWrap|justifyContent|alignItems|alignSelf|flexGrow|flexShrink|(?:min|max)(?:Width|Height)|gap|rowGap|columnGap|padding(?:Top|Right|Bottom|Left)?|background)$/.test(
            key
          )
        )
      )
        return null;
      return patchJsxElement(
        source,
        id,
        {
          key: '1:00000000',
          kind: 'group',
          style: {},
          name: '',
          tag: root.tag,
          instances: 1,
          source: `frames/${id}.tsx:${root.line}:${root.column}`,
        },
        { style: patch },
        Object.keys(patch).length === 1 && patch.background !== undefined
          ? 'frame-paint'
          : undefined
      );
    },
  };
}
