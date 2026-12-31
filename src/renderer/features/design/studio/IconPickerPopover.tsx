import { icons, Search } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { PluginPortal } from '../vetta/src/plugin-portal';
import { useStudioStrings } from './useStudioStrings';

const labels: Record<string, string> = {
  House: '首页 主页 家 房子',
  Search: '搜索 放大镜 查询',
  Menu: '菜单 导航',
  User: '用户 个人 头像 我的',
  Users: '成员 团队 群组',
  Settings: '设置 齿轮 配置',
  Heart: '心 喜欢 爱 收藏',
  Star: '星 标记 收藏',
  Bell: '通知 提醒 铃铛',
  Plus: '添加 新建 加号',
  Minus: '减号 移除',
  X: '关闭 取消 叉',
  Check: '勾 确定 完成',
  ArrowLeft: '左箭头 返回',
  ArrowRight: '右箭头 下一步',
  ArrowUp: '上箭头',
  ArrowDown: '下箭头',
  ChevronLeft: '左 返回',
  ChevronRight: '右 更多',
  ChevronDown: '下 展开',
  ChevronUp: '上 收起',
  Image: '图片 照片',
  Camera: '相机 拍照',
  Pencil: '铅笔 编辑 修改',
  Trash: '删除 垃圾桶',
  Folder: '文件夹 目录',
  File: '文件 文档',
  Mail: '邮箱 邮件 信封',
  Phone: '电话 手机',
  Lock: '锁 安全 密码',
  Eye: '眼睛 可见 查看',
  Download: '下载',
  Upload: '上传',
  Share: '分享',
  Send: '发送',
  MessageCircle: '消息 对话 聊天',
  Calendar: '日历 日期',
  Clock: '时钟 时间',
  MapPin: '位置 地址 定位 地图',
  ShoppingCart: '购物车 商城',
  ShoppingBag: '购物袋 商品',
  Sun: '太阳 浅色 白天',
  Moon: '月亮 暗色 夜间',
  Cloud: '云 天气',
  Sparkles: '星光 智能 魔法',
  Play: '播放',
  Pause: '暂停',
  Music: '音乐',
  Video: '视频',
  Link: '链接',
  Copy: '复制',
  Filter: '筛选 过滤',
  Circle: '圆形',
  Square: '方形',
  Triangle: '三角形',
  Grid: '网格',
};
const normalize = (s: string) => s.toLowerCase().replace(/[\s_-]/g, '');
const entries = Object.entries(icons)
  .map(([name, Icon]) => ({
    name,
    Icon,
    label: normalize(name),
    keywords: Object.entries(labels)
      .filter(([key]) => name.includes(key))
      .map(([, words]) => words)
      .join(' '),
  }))
  .sort((a, b) => Number(!!labels[b.name]) - Number(!!labels[a.name]));

export default function IconPickerPopover({
  anchor,
  insert,
  close,
}: {
  anchor: HTMLElement;
  insert(data: unknown): void;
  close(): void;
}) {
  const { t } = useStudioStrings();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(96);
  const needle = normalize(query);
  const matches = entries.filter(
    ({ label, keywords }) => label.includes(needle) || keywords.includes(needle)
  );
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const node = panel.current!;
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      node.style.left = `${Math.max(6, Math.min(innerWidth - node.offsetWidth - 6, rect.right + 8))}px`;
      node.style.top = `${Math.max(6, Math.min(innerHeight - node.offsetHeight - 6, rect.top))}px`;
    };
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !node.contains(e.target) && !anchor.contains(e.target))
        close();
    };
    position();
    input.current?.focus({ preventScroll: true });
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', position);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', position);
    };
  }, [anchor, close]);
  const finish = () => {
    close();
    anchor.focus({ preventScroll: true });
  };
  return (
    <PluginPortal>
      <div
        ref={panel}
        data-studio-icons=""
        role="dialog"
        aria-label={t('Insert icon')}
        className="fixed z-[1010] flex h-[328px] max-h-[calc(100vh-12px)] w-[260px] flex-col gap-2 rounded-lg border border-border bg-popover p-2 text-xs text-popover-foreground shadow-lg"
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            finish();
          }
          if (event.key === 'Enter' && event.target === input.current)
            panel.current?.querySelector('button')?.click();
        }}
      >
        <label className="flex h-8 shrink-0 items-center gap-2 rounded-md bg-muted/60 px-2 text-muted-foreground focus-within:ring-1 focus-within:ring-ring">
          <Search size={14} />
          <input
            ref={input}
            aria-label={t('Search icons')}
            placeholder={t('Search icons')}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setLimit(96);
            }}
            className="min-w-0 flex-1 select-text bg-transparent text-foreground outline-none"
          />
        </label>
        <div
          key={needle}
          className="grid min-h-0 grid-cols-6 gap-1 overflow-y-auto overscroll-contain"
          onScroll={({ currentTarget: list }) => {
            if (
              list.scrollTop + list.clientHeight > list.scrollHeight - 64 &&
              limit < matches.length
            )
              setLimit(limit + 96);
          }}
        >
          {matches.slice(0, limit).map(({ name, Icon }) => (
            <button
              type="button"
              key={name}
              title={name}
              aria-label={name}
              className="inline-flex h-9 items-center justify-center rounded-md hover:bg-accent focus-visible:bg-accent"
              onClick={(event) => {
                const shapes = event.currentTarget.querySelector('svg')?.children;
                if (!shapes) return;
                // Extract only geometry; the source writer independently validates all tags/values.
                insert(
                  Array.from(shapes, (shape) => [
                    shape.localName,
                    Object.fromEntries(
                      Array.from(shape.attributes, (attr) => [attr.name, attr.value])
                    ),
                  ])
                );
                finish();
              }}
            >
              <Icon size={18} />
            </button>
          ))}
          {!matches.length && (
            <p className="col-span-full p-3 text-muted-foreground">{t('No matching icons')}</p>
          )}
        </div>
      </div>
    </PluginPortal>
  );
}
