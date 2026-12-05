import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement>;

const BASE: IconProps = {
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.65,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
};

/** 文件树：圆角折耳文件夹 + 轻盈内衬线 */
export function RailFilesIcon(props: IconProps) {
  return (
    <svg aria-hidden="true" {...BASE} {...props}>
      <path d="M2 5.75a2.25 2.25 0 0 1 2.25-2.25h3.3c.6 0 1.15.27 1.52.73l.93 1.17h5.75A2.25 2.25 0 0 1 18 7.65v6.6a2.25 2.25 0 0 1-2.25 2.25H4.25A2.25 2.25 0 0 1 2 14.25v-8.5Z" />
      <path d="M5.75 11.25h8.5" strokeOpacity="0.55" />
    </svg>
  );
}

/** Git 改动：双节点主干 + 平滑分支曲线 */
export function RailChangesIcon(props: IconProps) {
  return (
    <svg aria-hidden="true" {...BASE} {...props}>
      <circle cx="5.75" cy="4.25" r="2" />
      <circle cx="5.75" cy="15.75" r="2" />
      <circle cx="14.25" cy="7.25" r="2" />
      <path d="M5.75 6.25v7.5" />
      <path d="M14.25 9.25c0 2.75-1.9 4.75-5 5l-1.5.25" />
    </svg>
  );
}

/** 终端：圆角窗框 + 清晰 >_ 提示符 */
export function RailTerminalIcon(props: IconProps) {
  return (
    <svg aria-hidden="true" {...BASE} {...props}>
      <rect x="2" y="3.25" width="16" height="13.5" rx="2.75" />
      <path d="M5.75 8 8.5 10.25 5.75 12.5" />
      <path d="M10.5 12.75h3.75" />
    </svg>
  );
}

/** 浏览器：通透地球仪经纬线 */
export function RailBrowserIcon(props: IconProps) {
  return (
    <svg aria-hidden="true" {...BASE} {...props}>
      <circle cx="10" cy="10" r="7.75" />
      <ellipse cx="10" cy="10" rx="3.4" ry="7.75" />
      <path d="M2.5 10h15" />
    </svg>
  );
}

/** Vetta 设计画布：简洁画板分栏结构 */
export function RailDesignIcon(props: IconProps) {
  return (
    <svg aria-hidden="true" {...BASE} {...props}>
      <rect x="2" y="3" width="16" height="14" rx="2.5" />
      <path d="M7.25 3v14" />
      <path d="M7.25 9.25H18" />
    </svg>
  );
}

/** 更多入口：精致十字 */
export function RailMoreIcon(props: IconProps) {
  return (
    <svg aria-hidden="true" {...BASE} {...props}>
      <path d="M10 4.5v11" />
      <path d="M4.5 10h11" />
    </svg>
  );
}

/** 移动设备（收在 + 菜单内） */
export function RailDevicesIcon(props: IconProps) {
  return (
    <svg aria-hidden="true" {...BASE} {...props}>
      <rect x="5" y="2" width="10" height="16" rx="2.25" />
      <path d="M8.75 15h2.5" />
    </svg>
  );
}

/** 旁路会话 Btw（收在 + 菜单内） */
export function RailBtwIcon(props: IconProps) {
  return (
    <svg aria-hidden="true" {...BASE} {...props}>
      <path d="M3.5 13.75a7.5 7.5 0 1 1 3.33 3.05L2.5 17.5Z" />
      <path d="M7.25 9.75h5.5" strokeOpacity="0.65" />
    </svg>
  );
}
