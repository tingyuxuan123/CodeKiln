import {
  type PresetProviderDefinition,
  presetPortOf,
  presetProviderById,
} from '@shared/presetProviders';
import { isClassifierOnlyProvider } from '@shared/providerCatalog';
import { CUSTOM_VENDOR_ID, groupProviders } from '@shared/providerGroups';
import type { ModelProvider, OauthProviderInfo } from '@shared/types';
import {
  BadgeCheck,
  HardDriveDownload,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Trash2,
} from 'lucide-react';
import * as React from 'react';
import { ConfirmDialog } from '@/components/chat/ConfirmDialog';
import { refreshOauthCredentialState } from '@/components/oauth/OauthCredentialBootstrap';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@/components/ui/tabs';
import { useCachedAccountUsage } from '@/hooks/useAccountUsage';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { useMaterializedProviders } from '@/stores/modelDirectory/useProviders';
import { useOauthCredentialStore } from '@/stores/oauthCredentials';
import { useSettingsStore } from '@/stores/settings';
import { ApprovalReviewerPicker } from './ApprovalReviewerPicker';
import { chatgptPoolSources, createChatgptPoolProvider, providerDisplayName } from './chatgptPool';
import { API_KIND_LABELS } from './constants';
import { DefaultModelPicker } from './DefaultModelPicker';
import { LocalImportDialog } from './LocalImportDialog';
import { NewSessionBadge } from './NewSessionBadge';
import { AccountUsageBlock } from './OauthProvidersDialog';
import { PresetProviderPortDialog } from './PresetProviderPortDialog';
import { PresetProvidersSection } from './PresetProvidersSection';
import { ProviderEditDialog } from './ProviderEditDialog';
import { ProviderMark } from './ProviderMark';
import { ProviderSetupWizard } from './ProviderSetupWizard';
import {
  createProviderModelFetcher,
  type ProviderFetchStatus,
  type ProviderFetchSummary,
} from './providerFetch';
import { SETTINGS_PANEL_CARD_CLASS, SettingsPageHeader, SettingsSection } from './SettingsLayout';
import { SubagentModelsSettings } from './SubagentModelsSettings';
import { TitleSummaryPicker } from './TitleSummaryPicker';
import { usePresetProviderActions } from './usePresetProviderActions';
import { VirtualModelsSettings } from './VirtualModelsSettings';

export type ProvidersSettingsTab = 'providers' | 'routing';

/** 订阅行额度：按账号拉取（60s 共享缓存），复用向导里的展示块；拉取失败静默隐藏 */
function SubscriptionUsage({ accountKey }: { accountKey: string }) {
  const info = useCachedAccountUsage(accountKey);
  if (!info || info.error) return null;
  return <AccountUsageBlock info={info} />;
}

export function ProvidersSettings({
  requestedTab,
}: {
  requestedTab?: { tab: ProvidersSettingsTab; seq: number };
} = {}) {
  const { t } = useI18n();
  const [tab, setTab] = React.useState<ProvidersSettingsTab>(requestedTab?.tab ?? 'providers');
  React.useEffect(() => {
    if (requestedTab) setTab(requestedTab.tab);
  }, [requestedTab]);
  const providers = useSettingsStore((state) => state.providers);
  const materializedProviders = useMaterializedProviders();
  const updateProvider = useSettingsStore((state) => state.updateProvider);
  const addProviders = useSettingsStore((state) => state.addProviders);
  const removeProvider = useSettingsStore((state) => state.removeProvider);
  const [importOpen, setImportOpen] = React.useState(false);
  const [setupOpen, setSetupOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<ModelProvider | null>(null);
  const [portDialogTarget, setPortDialogTarget] = React.useState<{
    preset: PresetProviderDefinition;
    providerId: string;
  } | null>(null);
  const presetActions = usePresetProviderActions();
  const [pendingRemove, setPendingRemove] = React.useState<ModelProvider | null>(null);
  const [removingId, setRemovingId] = React.useState<string | null>(null);
  const [removeError, setRemoveError] = React.useState<{
    providerId: string;
    message: string;
  } | null>(null);
  const [refreshingModels, setRefreshingModels] = React.useState(false);
  const [fetchStatuses, setFetchStatuses] = React.useState<Record<string, ProviderFetchStatus>>({});
  const [fetchSummary, setFetchSummary] = React.useState<ProviderFetchSummary | null>(null);
  const refreshingRef = React.useRef(false);
  const [modelFetcher] = React.useState(() =>
    createProviderModelFetcher({
      api: {
        listModels: (config) => window.electronAPI.providers.listModels(config),
        modelMeta: (query) => window.electronAPI.providers.modelMeta(query),
      },
      getProviders: () => useSettingsStore.getState().providers,
      updateModels: (id, models) => useSettingsStore.getState().updateProvider(id, { models }),
      onStatus: (id, status) => setFetchStatuses((current) => ({ ...current, [id]: status })),
    })
  );

  const refreshAllModels = async () => {
    // ref 同步挡住 React 下一次渲染前的连续点击。
    if (refreshingRef.current || useSettingsStore.getState().providers.length === 0) return;
    refreshingRef.current = true;
    setRefreshingModels(true);
    setFetchStatuses({});
    setFetchSummary(null);
    try {
      setFetchSummary(await modelFetcher.refresh());
    } finally {
      refreshingRef.current = false;
      setRefreshingModels(false);
    }
  };

  const fetchStatusText = (status: ProviderFetchStatus) => {
    switch (status.state) {
      case 'queued':
        return t('Waiting to refresh models');
      case 'fetching':
        return t('Refreshing provider models...');
      case 'success':
        return t('Fetched {{count}} models', { count: status.count });
      case 'error':
        return t('Model refresh failed: {{message}}', { message: status.message });
      case 'skipped':
        return t('Skipped: provider changed or removed');
    }
  };

  /** 账号展示跟随非持久凭证快照 revision；跨窗口 invalidation 后会自动重拉。 */
  const oauthRevision = useOauthCredentialStore((state) => state.snapshot.revision);
  const [oauthInfos, setOauthInfos] = React.useState<OauthProviderInfo[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision 是跨窗口凭证变化后的显式重拉信号。
  React.useEffect(() => {
    let cancelled = false;
    void window.electronAPI.providers.listOauth().then((infos) => {
      if (!cancelled) setOauthInfos(infos);
    });
    return () => {
      cancelled = true;
    };
  }, [oauthRevision]);

  const groups = React.useMemo(
    () => groupProviders(providers, oauthInfos),
    [providers, oauthInfos]
  );
  const modelCountById = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of materializedProviders) counts.set(entry.id, entry.models.length);
    return counts;
  }, [materializedProviders]);

  /**
   * 删除订阅条目时联动退登（凭证与条目一体，否则订阅登录仍显示已登录）。
   * 退登粒度是账号 key 而非基础 providerId——同一厂商的其他账号不该被连带登出。
   * 取消不产生任何副作用：只有确认按钮会触发 performRemove。
   *
   * ⚠️ 这里曾经是「退登失败不阻塞条目删除」（fire-and-forget + 空 catch 吞异常，登出失败也照删）。
   * 现在反过来：先 await oauthLogout 成功再 removeProvider；失败则保留条目、展示可重试的错误、
   * 并给一个「仍要删除本地配置」的逃生口。原因：旧写法会让敏感凭证残留在磁盘，UI 却已经看不到
   * 这个条目、用户没有任何入口能再触发一次退登——残留凭证的代价比「网络抖动时多等一下」高得多。
   * accountKey 若本来就不在 auth.json 里（本来没登录 / 已被外部工具删掉），oauthLogout 对不存在
   * 的键是 no-op（main 侧 oauthLogout 里 hasStoredAccount 未命中直接 return），会正常 resolve
   * 直接往下走，不会卡在这——真正会走进下面 catch、需要重试或「仍要删除」的只有磁盘写入类真失败。
   */
  const performRemove = async (provider: ModelProvider, options?: { skipLogout?: boolean }) => {
    setRemovingId(provider.id);
    setRemoveError(null);
    if (provider.oauthAccountKey && !provider.oauthAccountPool && !options?.skipLogout) {
      try {
        await window.electronAPI.providers.oauthLogout(provider.oauthAccountKey);
        await refreshOauthCredentialState();
      } catch (error) {
        setRemovingId(null);
        setRemoveError({
          providerId: provider.id,
          message: error instanceof Error ? error.message : String(error),
        });
        return;
      }
    }
    removeProvider(provider.id);
    setRemovingId(null);
    setRemoveError(null);
  };

  const confirmRemove = () => {
    const provider = pendingRemove;
    if (!provider) return;
    void performRemove(provider);
  };

  const portDialogProvider = React.useMemo(
    () =>
      portDialogTarget
        ? providers.find((provider) => provider.id === portDialogTarget.providerId)
        : undefined,
    [portDialogTarget, providers]
  );

  return (
    <div className="space-y-[24px]" data-slot="settings-page">
      <SettingsPageHeader
        rowId="providers.root"
        title={
          <>
            {t('Model Providers')}
            <NewSessionBadge
              note={t(
                'Newly enabled models can be picked right away. After changing a key or address, an open session uses it once you switch its model or start a new session.'
              )}
            />
          </>
        }
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              disabled={providers.length === 0 || refreshingModels}
              onClick={() => void refreshAllModels()}
            >
              <RefreshCw className={cn('size-4', refreshingModels && 'animate-spin')} />
              {t('Refresh all models')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
              <HardDriveDownload className="size-4" />
              {t('Import from local apps')}
            </Button>
            <Button size="sm" onClick={() => setSetupOpen(true)}>
              <Plus className="size-4" />
              {t('Add model or provider')}
            </Button>
          </>
        }
      />
      {(refreshingModels || fetchSummary) && (
        <p
          role="status"
          className={cn(
            'text-[calc(12rem/14)] text-muted-foreground',
            !refreshingModels && fetchSummary?.failed && 'text-destructive'
          )}
        >
          {refreshingModels
            ? t('Refreshing provider models...')
            : fetchSummary &&
              t('Model refresh: {{success}} succeeded, {{failed}} failed, {{skipped}} skipped', {
                success: fetchSummary.success,
                failed: fetchSummary.failed,
                skipped: fetchSummary.skipped,
              })}
        </p>
      )}

      <Tabs value={tab} onValueChange={(value) => setTab(value as ProvidersSettingsTab)}>
        <TabsList variant="underline">
          <TabsTab value="providers">{t('Providers & accounts')}</TabsTab>
          <TabsTab value="routing">{t('Model assignments')}</TabsTab>
        </TabsList>

        <TabsPanel value="providers" className="space-y-[24px] pt-[16px]">
          <SettingsSection
            title={t('Configured providers')}
            count={providers.length > 0 ? providers.length : undefined}
          >
            {chatgptPoolSources(providers).length > 0 &&
              !providers.some((p) => p.oauthAccountPool) && (
                <div className="space-y-1.5 rounded-[6px] border p-3">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const pool = createChatgptPoolProvider(providers, crypto.randomUUID());
                      if (pool && addProviders([pool]) > 0) setEditing(pool);
                    }}
                  >
                    <Plus className="mr-1.5 h-3.5 w-3.5" />
                    {t('Create ChatGPT account pool')}
                  </Button>
                  <p className="text-[calc(12rem/14)] text-muted-foreground">
                    {t(
                      'Pool entries do not show a single account quota. Fixed-account entries remain unchanged.'
                    )}
                  </p>
                </div>
              )}

            {providers.length === 0 ? (
              <div
                className={cn(SETTINGS_PANEL_CARD_CLASS, 'border-dashed px-4 py-10 text-center')}
              >
                <Server className="mx-auto h-5 w-5 text-muted-foreground" />
                <p className="mt-3 text-[calc(13rem/14)] font-medium">{t('No providers yet')}</p>
                <p className="mt-1 text-[calc(12rem/14)] text-muted-foreground">
                  {t('Import providers from local apps or use the unified setup to get started')}
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {groups.map((group) => {
                  const oauthInfo = oauthInfos.find((info) => info.id === group.vendorId);
                  const label = group.vendorId === CUSTOM_VENDOR_ID ? t('Custom') : group.label;
                  const isCustomGroup = group.vendorId === CUSTOM_VENDOR_ID;
                  return (
                    <div
                      key={group.vendorId}
                      data-provider-group={group.vendorId}
                      className={cn(SETTINGS_PANEL_CARD_CLASS, 'overflow-hidden')}
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-3.5 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex size-4 shrink-0 items-center justify-center">
                            {isCustomGroup ? (
                              <Server className="size-3.5 text-muted-foreground" />
                            ) : (
                              <ProviderMark
                                id={group.vendorId}
                                label={label}
                                className="size-4 shrink-0 text-foreground"
                              />
                            )}
                          </span>
                          <span className="truncate text-[calc(12.5rem/14)] font-semibold text-foreground/90">
                            {label}
                          </span>
                          {group.providers.length > 1 && (
                            <span
                              data-group-count
                              className="text-[calc(11.5rem/14)] tabular-nums text-muted-foreground"
                            >
                              · {group.providers.length}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="divide-y divide-border/50">
                        {group.providers.map((provider) => {
                          const fetchStatus = fetchStatuses[provider.id];
                          const isSubscription = Boolean(provider.oauthAccountKey);
                          const preset = provider.catalogId
                            ? presetProviderById(provider.catalogId)
                            : undefined;
                          const presetBusy = preset ? presetActions.busyId === preset.id : false;
                          const presetError = preset
                            ? (presetActions.errors[preset.id] ?? null)
                            : null;
                          const presetPort = preset ? presetPortOf(provider.baseUrl) : '';
                          const modelCount =
                            modelCountById.get(provider.id) ?? provider.models.length;
                          const account =
                            provider.oauthAccountKey && !provider.oauthAccountPool
                              ? oauthInfo?.accounts.find((a) => a.key === provider.oauthAccountKey)
                              : undefined;
                          // 订阅行主位放账号身份（邮箱/账号 key），不是厂商名——厂商名已经是分组标题
                          const primaryLabel = provider.oauthAccountPool
                            ? providerDisplayName(provider, t)
                            : isSubscription
                              ? (account?.email ?? provider.oauthAccountKey ?? provider.name)
                              : provider.name;
                          const metaSummary = [
                            isSubscription ? undefined : provider.baseUrl,
                            provider.oauthAccountPool
                              ? t('{{count}} accounts', {
                                  count: provider.oauthAccountPool.accountKeys.length,
                                })
                              : undefined,
                            modelCount > 0
                              ? t('{{count}} models', { count: modelCount })
                              : undefined,
                          ]
                            .filter(Boolean)
                            .join(' · ');
                          return (
                            <React.Fragment key={provider.id}>
                              <div
                                className="group flex items-start justify-between gap-3 px-3.5 py-3 transition-colors hover:bg-accent/40 focus-within:bg-accent/40"
                                data-settings-row={`providers.${provider.id}`}
                              >
                                <div
                                  className={cn(
                                    'flex min-w-0 flex-1 items-start gap-2.5 transition-opacity',
                                    !provider.enabled && 'opacity-55'
                                  )}
                                >
                                  <span
                                    aria-hidden
                                    className="mt-[3px] flex size-4 shrink-0 items-center justify-center text-muted-foreground"
                                  >
                                    {isSubscription ? (
                                      <BadgeCheck className="size-3.5" />
                                    ) : preset ? (
                                      <Server className="size-3.5" />
                                    ) : (
                                      <KeyRound className="size-3.5" />
                                    )}
                                  </span>
                                  <div className="min-w-0 flex-1 overflow-hidden">
                                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                                      <span className="truncate text-[calc(13rem/14)] font-medium leading-[calc(20rem/14)] text-foreground">
                                        {primaryLabel}
                                      </span>
                                      {isSubscription ? (
                                        account?.plan && (
                                          <Badge
                                            variant="outline"
                                            className="h-[18px] shrink-0 px-1.5 text-[calc(10.5rem/14)] uppercase"
                                          >
                                            {account.plan}
                                          </Badge>
                                        )
                                      ) : (
                                        <Badge
                                          variant="outline"
                                          className="h-[18px] shrink-0 px-1.5 text-[calc(10.5rem/14)] font-normal text-muted-foreground"
                                        >
                                          {API_KIND_LABELS[provider.api] ?? provider.api}
                                        </Badge>
                                      )}
                                      {provider.importedFrom && (
                                        <Badge
                                          variant="secondary"
                                          className="h-[18px] shrink-0 px-1.5 text-[calc(10.5rem/14)]"
                                        >
                                          {provider.importedFrom}
                                        </Badge>
                                      )}
                                    </div>
                                    {metaSummary && (
                                      <p className="mt-0.5 text-[calc(12rem/14)] leading-[calc(18rem/14)] text-muted-foreground [overflow-wrap:anywhere]">
                                        {metaSummary}
                                      </p>
                                    )}
                                    {isClassifierOnlyProvider(provider) && (
                                      <p className="mt-1 text-[calc(12rem/14)] text-muted-foreground">
                                        {t('Classification only, not for chat')}
                                      </p>
                                    )}
                                    {fetchStatus && (
                                      <p
                                        className={cn(
                                          'mt-1 break-words text-[calc(12rem/14)] text-muted-foreground',
                                          fetchStatus.state === 'error' && 'text-destructive'
                                        )}
                                      >
                                        {fetchStatusText(fetchStatus)}
                                      </p>
                                    )}
                                    {presetError && (
                                      <p
                                        role="status"
                                        className="mt-1 break-words text-[calc(12rem/14)] text-destructive"
                                      >
                                        {presetError}
                                      </p>
                                    )}
                                    {provider.oauthAccountKey && !provider.oauthAccountPool && (
                                      <SubscriptionUsage accountKey={provider.oauthAccountKey} />
                                    )}
                                  </div>
                                </div>
                                <div className="-mt-0.5 flex shrink-0 items-center gap-0.5">
                                  {preset?.portEditable && (
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      className="h-7 px-2 font-mono text-[calc(12rem/14)] text-muted-foreground transition-colors hover:text-foreground"
                                      disabled={presetBusy}
                                      title={t('Change port')}
                                      onClick={() =>
                                        setPortDialogTarget({ preset, providerId: provider.id })
                                      }
                                    >
                                      {presetPort ? `:${presetPort}` : t('Change port')}
                                    </Button>
                                  )}
                                  {preset && (
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      aria-label={t('Refresh models')}
                                      title={t('Refresh models')}
                                      disabled={presetBusy}
                                      className="h-7 w-7 text-muted-foreground transition-colors hover:text-foreground"
                                      onClick={() => void presetActions.refresh(preset, provider)}
                                    >
                                      <RefreshCw
                                        className={cn('h-3.5 w-3.5', presetBusy && 'animate-spin')}
                                      />
                                    </Button>
                                  )}
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t('Edit')}
                                    title={t('Edit')}
                                    className="h-7 w-7 text-muted-foreground transition-colors hover:text-foreground"
                                    onClick={() => setEditing(provider)}
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t('Remove')}
                                    title={t('Remove')}
                                    disabled={removingId === provider.id}
                                    className="h-7 w-7 text-muted-foreground transition-colors hover:text-destructive"
                                    onClick={() => setPendingRemove(provider)}
                                  >
                                    {removingId === provider.id ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Trash2 className="h-3.5 w-3.5" />
                                    )}
                                  </Button>
                                  <span aria-hidden className="mx-1.5 h-4 w-px bg-border/70" />
                                  <Switch
                                    aria-label={primaryLabel}
                                    checked={provider.enabled}
                                    onCheckedChange={(enabled) =>
                                      updateProvider(provider.id, { enabled })
                                    }
                                  />
                                </div>
                              </div>
                              {removeError?.providerId === provider.id && (
                                <div className="mx-3.5 mb-3 flex items-center justify-between gap-2 rounded-[6px] border border-destructive/30 bg-destructive/5 px-3 py-1.5 text-[calc(12rem/14)] text-destructive">
                                  <span className="min-w-0 truncate">
                                    {t('Sign-out failed: {{message}}', {
                                      message: removeError.message,
                                    })}
                                  </span>
                                  <div className="flex shrink-0 items-center gap-1">
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      className="h-6 px-2 text-[calc(11rem/14)]"
                                      onClick={() => void performRemove(provider)}
                                    >
                                      {t('Retry')}
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      className="h-6 px-2 text-[calc(11rem/14)] text-destructive hover:text-destructive"
                                      onClick={() =>
                                        void performRemove(provider, { skipLogout: true })
                                      }
                                    >
                                      {t('Delete anyway')}
                                    </Button>
                                  </div>
                                </div>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </SettingsSection>

          <PresetProvidersSection />
        </TabsPanel>

        <TabsPanel value="routing" className="space-y-[16px] pt-[16px]">
          <div
            className={cn(SETTINGS_PANEL_CARD_CLASS, 'p-[16px]')}
            data-settings-row="providers.defaultModel"
          >
            <DefaultModelPicker />
          </div>
          <div
            className={cn(SETTINGS_PANEL_CARD_CLASS, 'p-[16px]')}
            data-settings-row="providers.virtualModels"
          >
            <VirtualModelsSettings />
          </div>
          <div
            className={cn(SETTINGS_PANEL_CARD_CLASS, 'p-[16px]')}
            data-settings-row="providers.titleSummary"
          >
            <TitleSummaryPicker />
          </div>
          <div
            className={cn(SETTINGS_PANEL_CARD_CLASS, 'p-[16px]')}
            data-settings-row="providers.approvalReviewer"
          >
            <ApprovalReviewerPicker />
          </div>
          <div
            className={cn(SETTINGS_PANEL_CARD_CLASS, 'p-[16px]')}
            data-settings-row="providers.subagentModels"
          >
            <SubagentModelsSettings />
          </div>
        </TabsPanel>
      </Tabs>

      <LocalImportDialog open={importOpen} onOpenChange={setImportOpen} />
      <ProviderSetupWizard open={setupOpen} onOpenChange={setSetupOpen} />
      <ProviderEditDialog provider={editing} onClose={() => setEditing(null)} />
      {portDialogTarget && portDialogProvider && (
        <PresetProviderPortDialog
          open
          onOpenChange={(open) => {
            if (!open) setPortDialogTarget(null);
          }}
          name={portDialogTarget.preset.name}
          baseUrl={portDialogProvider.baseUrl}
          saving={presetActions.busyId === portDialogTarget.preset.id}
          onSubmit={(nextBaseUrl) =>
            presetActions.changePort(portDialogTarget.preset, portDialogProvider, nextBaseUrl)
          }
        />
      )}
      <ConfirmDialog
        open={pendingRemove !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRemove(null);
        }}
        title={t('Remove provider?')}
        description={
          pendingRemove
            ? pendingRemove.oauthAccountKey && !pendingRemove.oauthAccountPool
              ? t(
                  'Removing this also signs out {{name}}. Other accounts for the same vendor stay signed in.',
                  { name: pendingRemove.name }
                )
              : t('This permanently deletes the "{{name}}" provider configuration.', {
                  name: pendingRemove.name,
                })
            : undefined
        }
        confirmLabel={t('Remove')}
        onConfirm={confirmRemove}
      />
    </div>
  );
}
