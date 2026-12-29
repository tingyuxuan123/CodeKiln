/**
 * 断连后的运行态收口。
 *
 * 「worker 已经不在了」有三个入口：worker-exited 事件（reducer）、targeted 快照回空
 * （worker 已释放该会话）、以及落盘（重启后一切在飞的状态作废）。三条路径此前各写
 * 一份清理清单，清得多少已经不一样：快照回空只收了几个字段，审批条、后台任务胶囊、
 * 工具输出、压缩状态都会留在界面上继续假装在跑。
 *
 * 这里只收敛「不管因为什么断开都不该残留」的字段；`status`、`error`、正文与草稿
 * 由调用点按各自语义决定（落盘要写回 idle，正在看的会话要清正文让尾窗重补，等等）。
 * 计时类字段（`runStartedAt` / `lastOutputAt`）在 reducer 里还要先并入 `activeMs`，
 * 因此那里先调 `settleTiming`，再铺这份清单——重复置空无副作用。
 */

type WorkStatus = 'running' | 'done' | 'failed';

export interface SettledRunFields {
  deliveryReview: undefined;
  spawning: false;
  modelSwitchPending: undefined;
  /** 审批条与输入框锁定依赖它；留着会让输入框永久锁死 */
  pendingApprovals: never[];
  /** 提问条依赖它 */
  pendingAsks: never[];
  pendingCapabilityAsks: never[];
  activeOauthAsk: undefined;
  runStartedAt: undefined;
  lastOutputAt: undefined;
  /** 运行中工具的输出快照与计时；留着会让工具卡一直转 */
  toolOutputs: Record<string, string>;
  toolStartedAt: Record<string, number>;
  toolDeadlineAt: Record<string, number>;
  designToolActivity: undefined;
  /** 压缩进行中的标记；留着会让输入框一直等一次不会到来的压缩 */
  compaction: undefined;
  abortRequested: undefined;
  rewinding: undefined;
  restoringFiles: undefined;
}

/** 断连后必须清空的运行态；每次返回新对象，避免调用点之间共享可变集合。 */
export function settledRunFields(): SettledRunFields {
  return {
    deliveryReview: undefined,
    spawning: false,
    modelSwitchPending: undefined,
    pendingApprovals: [],
    pendingAsks: [],
    pendingCapabilityAsks: [],
    activeOauthAsk: undefined,
    runStartedAt: undefined,
    lastOutputAt: undefined,
    toolOutputs: {},
    toolStartedAt: {},
    toolDeadlineAt: {},
    designToolActivity: undefined,
    compaction: undefined,
    abortRequested: undefined,
    rewinding: undefined,
    restoringFiles: undefined,
  };
}

/**
 * 仍在跑的工作标记为失败：任务胶囊与子代理保留在界面上（它们是历史），
 * 但不能继续显示为进行中。
 */
export function failRunningWork<T extends { status: WorkStatus }>(items: readonly T[]): T[] {
  // status 只有这三态，'failed' 必然落在 T 的取值范围内；沿用原对象形状以便保留其余字段。
  return items.map((item) =>
    item.status === 'running' ? ({ ...item, status: 'failed' } as T) : item
  );
}
