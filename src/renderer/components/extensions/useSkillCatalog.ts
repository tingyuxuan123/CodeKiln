import type { ExtensionPluginSummary } from '@shared/extensionPlugins/types';
import type { SkillCatalogItem } from '@shared/types/assets';
import { useEffect, useState } from 'react';
import { flushElectronPersist } from '@/stores/settings/storage';
import type { SettingsState } from '@/stores/settings/types';

type DiscoverySources = Pick<
  SettingsState,
  'skills' | 'plugins' | 'loadLocalSkills' | 'loadHarnessAssets' | 'designEnabled'
> & { nativePlugins: readonly ExtensionPluginSummary[] };

export function useSkillCatalog(
  open: boolean,
  projectId: string | null,
  sources: DiscoverySources
) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; skills: SkillCatalogItem[] | null }>();
  // 只在发现范围、登记身份或插件版本与状态变化时重扫，逐项开关直接读 store。
  const key = JSON.stringify([
    projectId,
    sources.skills.map(({ id, name, path }) => [id, name, path]),
    sources.plugins.map(({ key, enabled }) => [key, enabled]),
    sources.nativePlugins.map(({ id, version, state }) => [id, version, state]),
    sources.loadLocalSkills,
    sources.loadHarnessAssets,
    sources.designEnabled,
    revision,
  ]);

  useEffect(() => {
    if (!open) {
      setResult(undefined);
      return;
    }
    let stale = false;
    async function load() {
      try {
        // Main 根据已落盘的设置过滤登记项与来源，不能抢在本次导入/移除之前读。
        await flushElectronPersist();
        if (stale) return;
        const response = await window.electronAPI.assets.listSkillCatalog(projectId);
        if (!stale) setResult({ key, skills: response.ok ? response.skills : null });
      } catch {
        if (!stale) setResult({ key, skills: null });
      }
    }
    void load();
    return () => {
      stale = true;
    };
  }, [open, projectId, key]);

  // 项目切换的首帧也不能让旧项目的开关可操作。
  const skills = result?.key === key ? result.skills : undefined;
  return {
    skills: skills ?? [],
    loading: open && skills === undefined,
    failed: skills === null,
    retry: () => setRevision((value) => value + 1),
  };
}
