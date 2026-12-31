# 内置设计子系统边界

Open Vetta 的业务代码保留在 `src/renderer/features/design/vetta/`，宿主兼容面在
`host/`，UI 由 `mounts/` 接入；不是原生扩展插件，不向其它插件开放通用宿主 API。
详细基准和必要替换见 `src/renderer/features/design/PORTING.md`。

## 权威与执行

- agent 只调用 `vetd_*` 代理，Main 校验会话 generation/身份、审批开关后转 Renderer handler。
  Main 托管根、文件、Vite、离屏截图和固定 history/syntax 脚本；不能下放任意 command。
- Renderer 使用 `{root:{kind,sessionId/projectId},rel}`，不回传任意绝对路径；Main 根据
  source authority/worktree 推导 realpath，再校验最近存在祖先与设计产物写白名单。
- controller 是窗口单例，但不能据窗口推断工具所属项目。每次取 controller 都按规范 cwd
  校验；create 等精确目标就绪，失败保留已创建路径。后台项目不能抢走前台画布。
- 文件预览/导入/历史解包绑定原会话和规范根，异步后复核 owner；不能按全局“最长匹配路径”
  改选权限。取消不返回成功，但已发出的文件/引擎 IPC 无回滚承诺。
- 交互预览“浏览器打开”不走通用 HTTPS 外链：宿主将本机 URL 映射成已登记 engineId +
  path/query/hash，Main 复核该引擎仍存活且属于 sender，再用权威端口拼回环 URL。
  其它 HTTP 服务、未知/失效引擎和能改变 origin 的路径一律拒绝，不放宽网络请求策略。
- 编辑画布外壳使用 `overflow: clip` 而非 `hidden`：平移只能来自 world transform。
  `hidden` 仍允许焦点/scrollIntoView/原生滚动改变 scrollLeft/scrollTop，把同层工具栏一起带走。
  真 Chromium 回归：隔离实例打开超出视口的画框后执行
  `ENSO_CDP_PORT=9333 node scripts/check-design-canvas-viewport.mjs`；happy-dom 无布局，不能代替该验证。
- 交互能切页、画布只见几页时，先核对两边打开的设计包路径、`design.json` 的画框坐标跨度和视口。
  `DesignSession.reconcile` 只给未指定位置的新画框续排，扫描结束再读当前坐标。修复旧横排用「整理全部」，
  按全部画框的显示尺寸排版，单次撤销只还原坐标。全览用 `fitViewport`，空白视口恢复另有可读性限制。
  回归见 `arrange-all.test.ts`、`design-session.test.ts` 和 `undo-redo.test.ts`。

## 设计工作台与 Code Dock

- 主窗口只挂 `DesignGallery`。点卡片、新建和导入可编辑稿均由 `host/studio-host` 打开独立的 `design.html`；
  `DesignWorkbench` 直接使用原生窗口标题栏。同项目再次打开时恢复并聚焦已有窗口，保留画布和撤销栈。
  项目启动请求只带项目 ID 和稿件标识（根目录或 `designs`、包名），或一次性的草稿/首问；不把路径和正文放入 URL。
  窗口先订阅再领取，冷启动和手动重扫都按明确请求选稿，不可回退到别的稿。右键「在 Code 中打开」才显式展开 Dock；
  当选中的会话本来就处于激活态时，没有 `conversation-changed` 事件可等。Code Dock 不传 `StudioContext`，
  保留原来的浮动工具栏和图层专注视口。工作台只挂一份 `CanvasMount`，绑定聊天时不按 sessionId 重挂。
- 独立窗使用 48px 原生标题区和左右默认 260px 的三栏；`StudioTopBar` 经 portal 复用画布命令，
  文件操作在主菜单，创作工具不依赖 `LayerEditor` 是否挂载，缩放入口和预览跟随标题区。窄窗收拢上下文动作。
  图层、画板和画布属性共享 `studio/controls`，色板与菜单使用视口坐标，不在缩放的画布内定位。
  `workbench.css` 只在独立窗口生效；不要让选择色、控件尺寸或默认无网格的设置影响 Code Dock。
- `useStudioCreation` 在常驻画布捕获按下和松开，锁定画板和起笔缩放，延迟到源码与测量就绪后只消费一次。
  Esc、换板、退出编辑或取消指针均不能把笔画重放到下一块板。流式单层拖角只固定变化的轴，移动不能固化 Auto 尺寸。
  多选渲染态只允许有全选区校验的命令，不对最后一项冒充批量改样式。
- 左栏静态树和文档查找共用 `frame-tree-cache`。静态锁眼、拖拽、重命名和右键请求到达活体时必须核对
  画板、修订、源码指纹和唯一源位置，不按旧行号执行；非活体 HMR 也要失效缓存。双击图标才飞向目标，文字双击改名。
  变量增删改以 `theme.css` 当前全文为基线，改名不跨文件重写引用。
- 浏览和手动编辑不需要会话。首次 AI 意图由 `DesignWindowRelay` 在主窗口选择项目内可复用的根会话或后台新建，
  经 Main 校验并登记到当前窗口，待工具运行时绑定完成后才实际派活。连接本身不发消息，不修改主窗口选中项。
  `detachedDraft` 覆盖新建到观察生效之间的空档；观察期间主窗口不能把占用中的空会话当作闲置草稿复用。
  独立窗口不得导入主窗口会话 store。`StudioAiDrawer` 复用主聊的 `MessageTimelineSurface`、消息行、
  `MarkdownBody`、`Composer` 和 `ModelPicker`，只接收有界的可见消息、工具名/状态和模型显示信息。
  `ProjectedMarkdown` 不读本机文件、不加载媒体、不执行插件；完整历史、审批、回退和分叉显式回主窗口。
  `projectId` 由 Main 映射到规范 cwd，工作台工具还核对访问实例与 sessionId。
  图片只传限量校验过的内联内容。切模型、推理和思考档位通过既有窗口请求交给主窗口，核对绑定和忙碌状态后
  再修改对应会话。独立窗注入内存草稿，首次绑定保持输入身份；不要复用主窗口 localStorage 的草稿键。
  项目窗口可以新建和切换本项目根会话；按会话弹出的 Code 窗口不能改绑。切换带 `expectedSessionId`，
  停止还要校验投影的 `runStartedAt`；`keepDraft` 只保留空草稿占用，草稿正文留在窗口，不授予工具路由。
  选区芯片附带有界的 `<design-selection>` 数据，区分根目录与 `designs/` 下同名稿，不传绝对路径或把内容当指令。
  切稿和关窗前让属性输入失焦并等待写入；保存失败保留原稿，手动切换使在途的旧扫描失效。手动检查点不跟 AI 回合或历史预览争用。
- 画布真实容器是 `[data-canvas-region]`；侧栏占布局空间，窄屏 AI 栏覆盖在右侧。不要从指针坐标二次扣减栏宽。
  Studio 选板只挂图层树，不适配专注视口。标题、空板或未激活板起手由 `FrameView` 捕获，移动满 3 屏幕像素才拖板；
  未激活板的单击在松手后投递一次画板局部落点，不能因途中挂上 `LayerSurface` 而改成拖层或自动编辑文字。
  激活板有内容时，即使未选层也由 `LayerSurface` 处理悬停、直拖和空白框选。单击选语义层，双击下钻或编辑文字，
  Cmd/Ctrl 穿透。只有实测树才判定唯一全幅根壳；静态平铺稿的 0 号可能是真实图层，不能按序号过滤。
  验收用真实鼠标比较选框、画板坐标、写回源码和撤销后的内容；同时检查缩放、圆角手柄与问 AI 按钮的实际命中。
  `J/K/F` 配合 Cmd/Ctrl 分别切 AI、问选区、查找；查找只读静态 JSX 文本，返回按源位置或实例键恢复。
  交互预览期间清空 AI 选区，保留画布视口；退出时仅在同一设计、画板和源码版本下恢复一次图层选择，不重放鼠标点击或输入草稿。
  检查中文合成、输入框、独立弹层、裁切、画板和图层对 Escape 的所有权，不能一次关两层。
- 工作台收到外部改稿时，只有单选的静态节点、前后唯一的 `data-layer-name`、同一 AST 位置和标签均匹配才尝试续选；
  不延用锁定状态或草稿，编辑中遇到冲突提示并退回画板。流式元素还须等新版的单实例测量；之后每次 resize 回包仍要核对
  当前画板源码 revision，不能凭相同实例键把属性与批注锚点退回旧版。Code 入口保留外部改稿清空选区的行为。
- `vetd_notes` 跨画板读批注时，Chromium 对完全离屏的跨源 iframe 会暂停 rAF。收到 `ready` 不等于收到了 `rendered`，
  也不能绕过渲染就绪校验。工作台仅在 `runLive` 持有离屏帧期间以透明、不可交互的临时位置测量，标注底图复用交付截图槽。
  真机验证时先聚焦远处的另一张画板，再读目标批注；检查实际 DOM 锚点、标注图、当前 iframe 身份、视口不变及临时帧回收。
  编组或排序后原 `:nth-child()` 可能仍命中，但变成别的元素。标签、原文或来源不符时返回 `anchorStale` 和原始快照，
  不得把新命中的兄弟节点写成权威锚点。无正文图层不以图层名冒充 DOM 文本，必须核对完整源码位置。
- `frameGroups` 是可选清单字段；组内顺序不改变画板源码，缺失画板和重复归属在读入时过滤。手动编辑合并为历史检查点，
  AI 回合仍由原 turn-history 提交。`createFrameSource` 独占新建，`deleteFrameSource` 在文件锁内按全文删除，
  `replaceThemeCss` 仅接受包根的 `theme.css`，与画框条件替换共用规范路径锁；冲突不回退普通写。
- `layer-structure.ts` 只重排有唯一来源的静态 JSX，拒绝动态模板、重复实例、实例覆盖和无法换算的坐标。
  内联图标只写校验后的几何形状。布局、调色、描边和主题变量走引擎与编辑器共享的样式校验，不执行 CSS 表达式。
  `design.listFonts()` 仅返回字体名，读取失败降级到项目/内置字体。裁切用 `objectPosition`，不改原图。
  快速导出调用已有受控截图，再按位图实际尺寸裁切（含背景及相交内容），不增加 IPC 文件或路径权限。
- 回归入口：`studio/*.test.ts`、`host/studio-host.test.ts`、`vetta/test/{frame-sort-canvas,layer-editor,layer-studio-controls}.test.tsx`、
  `designWindowBoundary.test.ts`、`main/ipc/designWindow.test.ts`。真机需在 1280/1920 明暗主题分别测 AI 展开收起、
  工具命中的文档、磁盘与 iframe 热更新、历史及焦点。`ENSO_CDP_PORT=<隔离端口> node scripts/check-design-canvas-viewport.mjs`
  默认检查 Code；加 `--studio` 检查独立工作台的顶栏、侧栏和 `overflow: clip`。

## 设计仓库同步

- 团队使用单独的设计仓库。安装系统 Git、设置姓名和邮箱，私有仓库使用系统凭据管理器或 SSH 密钥。
  在画廊点「从 Git 导入」，粘贴 HTTPS 或 SSH 克隆地址。默认分支应在根目录或 `designs/` 下包含
  `.vetd` 目录。已有本地克隆也可以直接添加仓库根目录。建议用 `.gitattributes` 指定源码 LF 换行。
  画布顶栏负责发布和同步，画廊项目右键「同步设计仓库」可拉取新画布。没有上游时隐藏入口。
- 导入复用主窗口的 `design:projects`。Main 在 Documents/EnsoCode/Designs 下独占创建目录，
  先检查 Git 文件树、设计清单和冲突标记，再检出并登记。重复导入同一地址会重新显示已登记的受管项目，
  不拉取或覆盖本地修改。同名但不同源的仓库使用独立目录。导入不会自动打开画布或安装依赖。
  回归见 `gitUrl.test.ts`、`gitImport.test.ts` 和 `GitImportDialog.test.tsx`。
- 导入、发布、拉取与冲突决议共用 `isSyncableDesignRelPath`。设计包的 `交付/` 可按流程分层放置
  PNG、JPEG、WebP、GIF、AVIF、Markdown、TXT 和 PDF。各层都要排除私有文件、隐藏目录、嵌套画布
  和路径别名。Git 文件树仍拒绝符号链接和子模块。
- `design:git-sync` 只收登记的根和画布相对路径。Main 按仓库串行处理，拒绝超出授权根的父仓库。
  发布用独立索引，只纳入当前包的受控文件，同时检查将要推送的本地提交。快进会推进整条分支，
  所以还要检查其它包和所有受影响的路径。仓库混有代码、私有文件或符号链接的更新时，需先在外部处理。
- 比较共同祖先、磁盘和远端的内容，不在工作区生成冲突标记。`design.json` 按画框 ID 合并，
  删除冲突中的源码和布局共用决议。应用时重验预览指纹，分叉用临时索引生成双亲提交，发布仍需手动确认。
  同步期间暂停目录对账并等待编辑写完，前后在 `.history` 留检查点。平移缩放只写本机视口，
  外部清单变更会重载并清除失效的选择与撤销记录。回归见 `gitSync.test.ts`、`host/git-sync.test.ts`
  和 `design-session.test.ts`。

## 分享与预览

- `src/shared/design/archive.ts` 统一解码规则；Main 和 standalone runner 不只信 ZIP 声明
  大小。校验实际展开量、CRC、条目数、路径别名冲突与文件类型，导入前预验嵌套历史。
- 导出在保存前通过同一完整 importer 校验，不能生成自身拒绝导入的包。打包串行，失败也
  清理中间构建。拖入读取前先检查 File.size，不得先为超大文件分配 arrayBuffer。
- 分享包只读预览不能继承主窗口的脚本权限。使用 Main 临时 loopback URL、不可猜 token、
  独立 CSP，双层 sandbox allow-scripts 且无 same-origin；不暴露 preload、父 DOM 和外部网络。
  服务只有 HTML GET，无磁盘映射或通用 HTTP API；关闭和窗口销毁释放。
- 从只读包转为可执行本机设计前，明确提示源码/依赖安装风险并获得确认。ZIP 无 symlink
  不等于 Git 对象无 symlink；恢复前预检 Git tree，只允许普通源码文件与目录。
- 工作台新建和 `.vetdz` 导入共用 `claimDesignDirectory`，通过 `design:fs` 的 `reserveDesign` 在 Main 独占建包。
  同名冲突自动递增后缀，不能以 `stat` 成功或失败代替预留，也不能经符号链接占用另一包。

## UI 与项目

- 本地风格与远端清单分别刷新，旧请求不能覆盖新扫描；按 ID 展示一张卡，但保留不同项目的同名包。
  开稿预览和首发优先使用当前项目的版本。同目录已有的规范、主题与清单只读复用，缺清单时补写；
  跨项目复制保留原始 `DESIGN.md`，规范或主题冲突时停止发送。开稿和上传使用 `design.fs`
  的 `createOnly: true`，由 Main 独占新建且不跟随重定向路径，不用 Renderer 的存在性检查代替。
- 「响应式检查」按一个画框的路由实设 Chromium CSS 视口。交互模式的视口菜单不写
  `design.json`；对照首屏严格等待目标帧就绪、清空滚动后再截，不能把展开画框的图压小。
  查看完整页时沿主滚动区分块拼接，仍保留相同视口宽高，最多 24 屏；复杂滚动或超限可进交互。
  复用现有 `design-raster:<port>:delivery` 离屏槽，不新增 IPC。休眠窗口探针不派发点击，只在
  截完后同步解除并恢复根 `inert` 来采样命中；不保证控件业务有效。探针无有效结果不报通过。
  结果在内存中绑定源码内容版本、画框与必检项；JSX/CSS/共享素材变化或必检项改变会显示「待复查」。
  必检标记是本机按设计包保存的指纹，不写入稿件或备注；不能用同文案的其他源码节点代替原节点，
  也不能用可点击的父控件代替已隐藏的文字。默认预览保留画稿宽度，桌面长页只限制视口高度。
- 手机交互「跟随设计稿」使用首页画框的有效宽高。手选机型时，普通页面按设备尺寸重排，
  `phonePageFit` 对常见二倍、三倍手机竖稿保留设计宽度，按所选屏幕比例换算页面高度，再等比缩放。
  自定义视口和响应式检查仍用指定的 CSS 尺寸。`statusBar` 为 `none` 或 `flat` 时，换机型也隐藏机身挖孔。
  倍图外层屏幕用 `overflow: clip`，避免聚焦导致机身内的整张页面偏移，滚动由页面内部处理。
  回归见 `phone-device.test.tsx`、`interaction-view.test.tsx`。
- 画框右键「补素材」只向所属设计会话交付这个画框的素材任务。模型判断必要图位和来源；本轮生图
  工具可用且需要原创素材时可直接生成，不绕过已有审批。纯评审不写入或生图，用户指定素材优先。
  图片放进 `.vetd/assets/` 并作为可替换引用，保留画框排版和文案。「用本地图补素材」只读用户
  在画布选择器中选中的一张位图，读取前限 10 MiB，再验魔数。复制前用原会话 ID 复核 Main 规范根
  和当前画框，不走全局最长路径匹配。同包上传按 SHA-256 定位并核对字节，用户替换过的图片不覆写。
  忙碌时不排队；切走后不继续派活。回归：`frame-assets.test.ts`、
  `frame-context-menu.test.tsx`、`host/owned-context.test.ts`。
- 帧上的「浏览中 / 修改中 / 创作中」由真实文件工具活动驱动，不以会话 running
  猜测。顶层调用从流式正文投影提取；worker 另发路径级 `design-tool-activity`，
  经同一 generation/seq 守卫进入瞬态投影，再由主窗口
  和独立窗口 relay 复用同一个活动适配器。通知不携带文件正文，不持久化，轮次终态清理；
  读写路径与流式补丁头提取在 `src/shared/design/toolActivity.ts`，执行期补丁复用工具自身
  parser，不能把 hunk 上下文中的示例当路径。worker 实时快照携带在途活动；窗口异步
  绑定和 controller 就绪后只补回未完成调用，不回放已完成历史。
- 会话顶栏「打开画布」只消费当前会话那次扫描的设计包快照，不单独遍历磁盘；选择时复用
  文件树的打开路径，核对快照的规范根和当前 owner，防止切会话或 worktree 后打开同名文件。
  冷挂载的 Dock 先一次性设置打开及最大宽度，再排队挂画布，避免先露出默认宽度。
- 切换 / 新建会话时，扫描到已有 `.vetd` 只提供画布入口，不自动打开或抢焦点；纯设计
  目录也不例外。用户从画廊、文件树或顶栏主动打开，以及显式新建设计，仍可展开画布。
  回归见 `src/renderer/features/design/runtime-auto-open.test.ts`。
- 首轮前的技能菜单与本地会话启动共用 Main 的内置技能路径：设计开关默认开启时，新项目
  无需先发消息或复制 SKILL.md 就能发现 `vetta-ui-design`。项目技能扫描关闭不影响显式
  注入的内置技能；预览只接收项目 ID，SSH 不扫描本机，scratch 不扫描共用父目录。
  桌面命令托盘的「系统内置」身份来自预览返回的 `bundled`，由 Main 按实际发现的文件路径标记，
  不按技能名称猜测。同名项目技能优先时不得显示 Vetta 彩标；菜单和选中胶囊共用同一图标。
- 用户主动选中内置 `vetta-ui-design` 后，UI 改版默认交付独立可编辑的 `.vetd`；已有应用或插件
  是只读参考，不等于用户授权改源码。内置技能正文、`vetd_create` 说明和生图路由提示须一致：
  明确要求实现时才走代码，画布失败不回退改代码，实际绘图/生图仍走图片工具。这是模型路由提示，
  不改变工具权限或画布文件校验。
- 画廊受 `designEnabled` 控制；状态不持久，显式导航到 Code 才退出，内部会话切换不退出。header 独立
  订阅，不能让上游每次 render 发布的新 ReactNode 反向触发整个画廊重渲染。
- 画廊是全屏接管：打开时 App 不渲染聊天项目侧栏及其拖拽手柄，画廊从图标轨右侧铺满；
  侧栏宽度和折叠偏好只留在 state / localStorage 里，退出画廊原样恢复。不能把这个占用
  问题做成永久的全局折叠设置，也不改生图工作台自己的会话侧栏。
- 项目创建仅收名称，Main 落在 Documents/EnsoCode/Designs；现有 source authority 登记。
  “隐藏”只影响设计画廊，可恢复，不删除目录/会话或撤销项目权限。坏来源单独跳过。
- 界面和 `vetd_create` 共用脚手架：新建画布默认落在当前工作区的 `designs/<name>.vetd/`，首次建包时
  一并建好 `designs/`，不放宽 Main 普通目录写权限。画廊只浅扫工作区根和 `designs/`，根目录旧稿保留原位
  并继续可打开；两处重名均会在新建时避开。分享包导入、导出路径不受此默认值影响。
- 画廊只导航 root 会话；child 按父+tab 路由，不能直接设为根 activeId。
  离开画廊后的创建/导入回调不得抢回导航；已完成写入不伪称已取消。
- 画廊「从月维导入」使用内置浏览器的登录状态，只支持 `https://moonvy.com/project/<项目 UUID>/<目录 UUID>`
  的画板视图。Main 用临时无 preload 的沙箱页读取当前目录；月维有虚拟渲染，不能用可见缩略图数代替
  完整画板集合。`moonvy.ts` 适配的是网页数据而非公开 API，页面更新时检查 `loveStage`、`fetchFull`
  和 `files.genome`。只读选中的详情；原图、标注与切图限定月维文件域，拒绝重定向，不向素材请求转发登录凭据。
  缺标注可保留原图，权限拒绝则中止。`moonvyLayers.ts` 将标注转为静态 JSX 和本地图片引用，不执行外来源码；
  新建导入使用新建项目 ID 和独占写入，并在 `.vetd/.moonvy.json` 记录来源链接、转换器版本与画板指纹映射
  （该文件不随 `.vetdz` 分享包导出）。已有月维设计可在画廊右键或主窗口画布右上角显式发起「从月维更新」。
  独立窗口仅为已有有效绑定的设计显示此菜单，Main 以请求窗口持有的运行中 `engineId` 找到设计目录，
  重新读取、核对 `.moonvy.json` 中的来源；无绑定的旧稿或换来源需在主窗口操作。更新流程：
  Main 仅回传不含素材 URL 的画板指纹，Renderer 对比远端变更、转换器升级与本地源码哈希，默认仅勾选新增与
  可更新画板（绝不默认覆盖本地已改画框或自动删除远端已移除画框），更新素材按内容哈希 `moonvy-<sha256-16>`
  去重落盘，避免覆盖旧画板引用的 `moonvy-N.png`。回归：`moonvy.test.ts`、`moonvyReader.test.ts`、
  `moonvyLayers.test.ts`、`moonvySync.test.ts`、`moonvy-import.test.ts`、`MoonvyImportDialog.test.tsx`。
- 桌面画布「编辑图层」的源码编辑只改本地 `.vetd/frames/*.tsx`，不改 `.moonvy.json` 的同步基线，也不回传月维。
  `layer-source.ts` 静态解析相对定位根下可确定坐标的绝对定位子层，按原始 DOM 序号定位、按 AST 区间改写；
  行号只辅助核对预览，同一行可有多层。只替换字面量文案，不摊平富文本、动态组件或回退整图。
  拖动与输入预览由画布单向发给 iframe，iframe 消息无写入权。松手、回车或失焦后，`DesignSession` 将保存和
  撤销重做串行，已有 `design.fs` 的 `replaceFrameSource` 在 Main 按规范路径排队，核对整份源码后再替换，
  冲突不回退到普通写入。切稿和历史恢复先等待已提交编辑。回归：`layer-editor.test.tsx`、`layer-source.test.ts`、
  `layer-preview.test.ts`、`undo-redo.test.ts`、`src/main/services/design/fs.test.ts`。
- 图层移动后平移或缩放时若闪回旧位置，同时核对 iframe 内的坐标和外层位图的可见性。`covered` 只说明基础块齐全，
  选中帧的旧图会等到取消选中后才重截。提交编辑时立即让旧图失效，基础块全部匹配当前版本后才可替代实时画面。
  新图解码时，有实时画面可用就不能拿上一版已解码的图垫底。回归见 `frame-handoff.test.tsx`。
  松手后的坐标预览保留到 React 刷新前再清理。升级 `@vitejs/plugin-react` 时复核 `__registerBeforePerformReactRefresh`
  及缺少该钩子时的 Vite 回退，逐帧检查松手后立即平移。回归见 `frame-raster.test.ts`、`layer-preview.test.ts`、`layer-editor.test.tsx`。
- 流式、组件和只解析出部分绝对定位层的混排画框统一用渲染态编辑，不叠两套选区。空白可绘制画框和月维整图保留原处理。
  `measure-layers` 只读返回 DOM 顺序、可见框及未裁切的编辑几何，列表按 `parentKey` 建树，精简只影响显示。展开长页复用画布
  既有的高度测量和 `expanded` 状态。跨进程画框可能在宿主提交尺寸之后才更新 `innerHeight`；编辑时由 iframe 按帧合并
  `layers-resized`，只重测对应画框的 DOM，不冒充 HMR。旧测量不得覆盖新回包。属性面板按元素键而非下标保持草稿，
  未提交样式不作为提交和取消时的基准。描边、阴影与前景、背景共用浏览器颜色归一化，保留各层透明度。
  点击、悬停、穿透向该画框查询 `hit-layers`，按 `elementsFromPoint` 返回的栈选取，
  SVG 子图形归并到图标根。空栈表示空白，超时、换框或过期回包不能当作空白或改写当前选区。`layer-edit-active` 只在编辑期间关闭过渡，
  截图临时撤除。父子窗按注册窗口与来源校验；Electron 的 `file://` 父页可发出 origin 为字符串 `null` 的消息，仅在
  `ancestorOrigins[0]` 确认为 `file://` 且来源确为直接父窗口时兼容。不要把这个例外扩到网络父页或宿主收包。
- 开发引擎将 `data-vetd-source` 精确到 `frames/home.tsx:42:8`（行从 1、UTF-16 列从 0 开始），并附 `data-vetd-revision`。
  版本指纹不含规则尾注，只用于丢弃 React 刷新前的旧坐标，不能替代全文条件写。`vite:afterUpdate` 可能早于 React 提交，
  编辑中要在 Fast Refresh 提交后再次测量。`jsx-element-patch.ts` 对当前文件、同版本、全 DOM 唯一实例的静态节点再核对 AST
  位置和标签，局部改字面量、样式及冲突的基础 Tailwind 类，含已知主题色的 `!` 修饰；不凭数字后缀判定自定义字号为色阶。
  可穿过包装组件的显式 JSX children，但不进入属性或表达式，也不编辑组件自身。仅全静态同级允许删除或换序，组件直接
  接收的子节点（含仅隔 Fragment）不开放删排。图标、独立按钮及 `br` 不摊平；表单只改原有 placeholder，不读写 value。
  位移在原生 translate 上累加，三分量只折叠零 Z，不把拖拽矩形误写成固定尺寸。撤销、外部改稿及写入冲突清理草稿。
- 循环模板、共享组件、旧引擎或无法安全直写的字段只写当前帧单行 `// @vetd-element-styles` JSON。统一修改添加元素备注，
  在图层态提示已添加而非已派发；交付沿用现有备注流程，
  不由编辑器跨文件重构。开发和导出按 DOM 路径及原始内容指纹回放，改文本或祖先类名可能破坏其他规则时保留实例覆盖；存在覆盖时
  不重排结构。兼容旧占位框纯样式键，允许重置，首次编辑才换为含原始 placeholder 的键。新引擎文件同步登记 `engine-files.ts`。
  回归见 `element-layers.test.ts`、`element-styles.test.ts`、`bridge-hub-lifecycle.test.tsx`、`layer-hit-stack.test.tsx`、
  `jsx-element-patch.test.ts`、`layer-editor.test.tsx` 和 `engine-files.test.ts`。用真实 Chromium 核对命中、选框、iframe 计算样式和落盘原文。
- 图层吸附在画框局部坐标按 `4 / zoom` 求解，绘制、移动与缩放的预览和提交共用 `layer-snapping.ts`；
  Shift 锁轴或保比例，Alt 悬停测距或从中心缩放，Ctrl / Cmd 临时关闭吸附。红线复用 PS 原稿的 `measureGuides`，
  传入的是设计像素，不再乘画布缩放比例。只有本地撤销/重做写回成功且操作前源码完全匹配时，才保留或重映射选区和临时锁；
  外部更新不能凭同一子节点下标认定还是同一层。`resources/design/engine/src/layer-style.ts` 是预览与写回共用的
  样式白名单，新增字段也需检查 `normalizeLayerPatch` 的联动和 `layer-preview.ts` 的数字单位。回归：
  `layer-gestures.test.ts`、`layer-surface.test.tsx`、`layer-style.test.ts`、`layer-values.test.ts`。
- Studio 移动图层和画板共用 `smart-guides.ts`。起手只快照可见参照物：实测层按选层树跳过壳、已选组的后代，
  同级参与等距，父容器和画板只参与对齐和内距。先按指针位置比较对齐与等距修正，再按最终矩形标出所有共线边界；
  未吸附也量最近间距。`StudioGuides.tsx` 中线宽、叉点和数字反向缩放，长线只将标签移到可见段，不截短读数。
  Code Dock 沿用单线反馈。回归：`smart-guides.test.ts`、`equal-spacing.test.ts`、`frame-sort-canvas.test.tsx`。
- 专注图层时，视口快照归画布而不是按 frame 重建的编辑器所有。进入和切画框按首个有效尺寸和实际面板适配一次；
  收放面板、换窄屏档位或调整分栏不能再改视口。百分比复位和 Ctrl/Cmd+1 只适配当前画框，退出仅恢复同一文档的视口。
  图层工具栏的拖手（H，V 返回选择）、空格拖动和鼠标中键共用画布平移，保留当前选区。全局拖手会清空画框选中，
  图层编辑期间不要切换到它。工具栏通过 portal 渲染，按钮自己拦截按下事件，避免画布捕获指针后无法切回选择。
  后台 Electron 窗口可能已有布局但首次 ResizeObserver 尚未通知，应优先读取容器实测尺寸。参照画框保留原位图调度和 bridge 生命周期，
  仅调整透明度、`inert` 和指针响应，不从挂载集合硬删。回归：`layer-focus.test.tsx`、`layer-editor.test.tsx`。
- `layer-mutations.ts` 结构编辑要求所有根子节点都能可靠对应静态 DOM。列表按绘制顺序逆序显示，显式 zIndex 的层重排后同步规范化；
  新增槽位不继承锁。`layer-remap.ts` 用双向下标映射处理结构回放，不能靠层数是否变化判断同一性。多选 `patchLayers` 只解析一次，
  校验整批后逆向拼接，一次保存、一条历史。仅同画框、同选区且源码连续的方向键微调在 400ms 内合并。Ctrl/Cmd+D 原位复制，
  剪贴板限同一设计会话；同画框连续粘贴相对原始快照逐次偏移 16px。回归：`layer-mutations.test.ts`、`layer-order.test.ts`、
  `layer-remap.test.ts`、`layer-marquee.test.tsx`、`layer-draw.test.tsx`、`layer-align.test.ts`。
- `layer-locks.ts` 在画布会话内按画框缓存非空临时锁；后台画框撤销重排时也要映射。切回画框后，第一次读源码与新 iframe
  建好 bridge 之间的外部写入可能没有 `hmr-updated`，此时 iframe 文案已新、图层列表和锁却仍旧。用该画框 `paintTick` 提醒宿主
  串行重读并全文比较；相同源码不打断输入，不同则废弃选区和临时锁。回归：`layer-locks.test.ts`、`layer-editor.test.tsx`。
- 本地图层插图和换图只受设计归属、可写状态、上传互斥与位图校验约束；仅发起聊天的素材操作才看对话闸口。向 `assets/`
  写入内容寻址素材，真正的放置或替换仍通过图层源码比对，不覆盖素材。回归：`use-frame-assets.test.tsx`。
  月维裁剪层默认只改外框，显式适配/换图才将内图偏移归零、尺寸改为随框。变换只允许中心旋转和固定顺序翻转；所有效果、色板和样式粘贴
  均走共享白名单，批量预览先核对所有目标的下标和行号，撤回不覆盖 HMR 新内容。回归：`layer-images.test.ts`、
  `layer-rotation.test.tsx`、`layer-inspector-controls.test.tsx`、`layer-inspector-selection.test.tsx`、`layer-preview.test.ts`。
- 连续改图层、马上撤销时若宿主选框和磁盘已恢复但画面还是上一版，检查 Vite 的 `vite:invalidate` 和 iframe 导航。
  `export const frame` 是宿主从源码读取的画板元数据，原地改 JSX 也会重建这个对象。开发引擎只对 `.vetd/frames/*.tsx`
  忽略该元数据的 Fast Refresh 身份变化，避免整页重载期间丢掉后一次更新；布局与其它组件仍按原规则处理。验证需对比
  `layer-refresh.test.ts`、热更新前后实际 iframe 的 `performance.timeOrigin`、图层 DOM 和文件内容，不能只看选框。
- 画廊「从 PS 导入」支持 Photoshop 2022+ UXP 插件（`packages/ps-uxp-plugin/`）推送或本地拖入 `.psvet`
  移交包。`src/shared/design/psHandoff.ts` 复用 `decodeDesignArchive` 与魔数校验，仅放行 `manifest.json`、
  `boards/*/spec.json` 与 PNG/JPEG/WebP 位图，拒绝可执行源码与 SVG（渐变允许 `linear-gradient` 与 `radial-gradient`）。
  `psReceiver.ts` 按需启动本地受控接收服务（默认 `127.0.0.1`，可选局域网并记住偏好，优先复用上次监听端口与短期配对码
  `Authorization: Bearer` 恒时校验，拒绝浏览器 `http/https` Origin），校验后仅暂存内存并通知主窗口；用户显式勾选画板确认后，
  既可新建独立设计项目，也可通过权威 `targetProjectId` 直接导入或增量合并更新已有代码/设计项目的 `design-resources/ps-handoff/`
  （按画板 ID / 唯一标题匹配替换，未选中画板与旧切图保留，新切图按内容哈希 `assets/asset-<sha256-16>` 去重落盘），
  直接打开 `PsOriginalView`，不创建会话、启动引擎或发送指令。也支持 `packages/moonvy-direct/` 的静态直传包。
- 同一项目的 PS 原稿和 `.vetd` 独立成卡，但按项目隐藏/恢复。已登记项目的原稿通过 `host/ps-original.ts`
  绑定 projectId 重读固定目录，复用清单、标注、位图校验；画廊仅留缩略图。`PsOriginalView` 支持画布红线间距标尺、
  `Ctrl/Cmd+滚轮` 光标缩放、`空格/中键` 拖拽平移、`rgba` 色块预览及顶栏「更新原稿」原位重载。切图按 assetId 去重，位置按实例
  选择，尺寸和间距先用原像素计算再按倍率转换。仅用户点击开发/转稿才为当前画板新建独立草稿，避免旧的
  `@skill:vetta-ui-design` 草稿污染直接开发；标题和图层文字不插入草稿。回归：`psHandoff.test.ts`、
  `psReceiver.test.ts`、`ps-original.test.ts`、`PsImportDialog.test.tsx`、`gallery-ps-original.test.tsx`、
  `PsOriginalView.test.tsx`、`ps-inspect.test.ts`。

## 回归与重建

- Windows `afterPack` 仅在输出副本裁剪设计依赖的源码映射、类型声明、README 与 CHANGELOG，生成
  `engine/node_modules.tar` 和 `.sha256`，由 NSIS 统一压缩。Mac、Linux 和开发目录仍使用预装依赖。
  首次使用时 Main 在 `engineBase` 临时目录校验、展开并发布依赖树；按归档摘要复用，源码版本通过
  目录联接引用依赖，Vite 预构建缓存随源码版本隔离。热路径检查完成标记和关键入口，不遍历全部依赖。
  `scripts/smoke-packaged-design.cjs` 使用产物内的归档模块实测首次与复用准备耗时、编译图标并验证历史提交。
- `src/main/services/design/`、`src/shared/design/archive.test.ts`、design Vitest project。
- 真机必须检查 CSP、iframe 实际内容、工具 Main 历史和磁盘产物；happy-dom 不执行浏览器
  CSP，不能替代。模型自主工具链至少两厂商验证。
- `node scripts/build-design-runner.mjs` 显式重建可读 standalone runner；复制 shared decoder
  为随包首选源码，测试保证一致。不要修改 minified artifact 或在应用启动时下载构建工具。
- 资源与 LGPL helper 的来源/重建见 `resources/design/UPSTREAM.md`、`THIRD_PARTY_NOTICES.md`。
  构建通过不是签名/公证/已安装的证明，发布仍走既有 CI。
