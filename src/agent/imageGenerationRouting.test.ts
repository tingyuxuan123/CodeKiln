import { describe, expect, it } from 'vitest';
import { imageGenerationRouting } from './imageGenerationRouting';

describe('图片与设计画布的模型路由提示', () => {
  it('未配置、禁用或受权限限制的会话不宣称具有生图工具', () => {
    expect(imageGenerationRouting(new Set(['vetd_create', 'read']))).toBeUndefined();
  });
  it('生图可用时，画一张海报默认输出图片，只有显式可编辑交付才走画布', () => {
    const text = imageGenerationRouting(new Set(['generate_image', 'vetd_create']))!;
    expect(text).toContain('generate_image');
    expect(text).toContain('4K 16:9');
    expect(text).toContain('3840x2160');
    expect(text).toContain('editable');
    expect(text).toContain('not vetd_create');
    expect(text).not.toContain('Use edit_image');
  });
  it('显式选择设计技能已表达画布意图，不要求再写一遍「画布」', () => {
    const text = imageGenerationRouting(new Set(['generate_image', 'vetd_create']));
    expect(text).toMatch(/explicitly selecting vetta-ui-design.*counts/);
    expect(text).toContain('Keep normal front-end implementation in the existing repository');
  });
  it('生图与画布都可用时，允许创作任务按需生成单张素材，但不授权只读评审', () => {
    const text = imageGenerationRouting(new Set(['vetd_create', 'generate_image']))!;
    expect(text).toContain('without a separate confirmation');
    expect(text).toContain('read-only reviews');
    expect(text).toContain('asks not to generate');
    expect(text).toContain('Respect approval and planning restrictions');
    expect(text).toContain('assets/');
  });
  it('普通聊天或仅能改图时，不获得画布自主生图的授权', () => {
    for (const tools of [['generate_image'], ['vetd_create', 'edit_image']]) {
      expect(imageGenerationRouting(new Set(tools))).not.toContain(
        'without a separate confirmation'
      );
    }
  });
  it('只暴露已启用的改图能力，不暗示未授权的生图能力', () => {
    const text = imageGenerationRouting(new Set(['edit_image']))!;
    expect(text).toContain('Use edit_image');
    expect(text).not.toContain('Use generate_image');
  });
  it('提示不再提及已移除的 codemode', () => {
    for (const tools of [['generate_image'], ['edit_image'], ['generate_image', 'vetd_create']]) {
      expect(imageGenerationRouting(new Set(tools))).not.toContain('codemode');
    }
  });
});
