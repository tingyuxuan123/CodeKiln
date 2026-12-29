import type { SwarmModelSource, SwarmWorkerSnapshot } from '@shared/swarm';
import { useI18n } from '@/i18n';

const sources: Record<SwarmModelSource, string> = {
  explicit: 'Chosen by coordinator',
  restored: 'Restored from session',
  'agent-type': 'Fixed by agent type',
  'role-default': 'Role default',
  coordinator: 'Coordinator model',
};

export function SwarmWorkerModel({ worker }: { worker: SwarmWorkerSnapshot }) {
  const { t } = useI18n();
  const { model, modelSource } = worker;
  if (!model) return null;
  return (
    <span
      data-swarm-worker-model=""
      className="min-w-0 max-w-full truncate rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground"
      title={modelSource ? `${model} · ${t(sources[modelSource])}` : model}
    >
      {model.slice(model.indexOf('/') + 1)}
    </span>
  );
}
