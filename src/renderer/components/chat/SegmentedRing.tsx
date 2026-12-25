import { cn } from '@/lib/utils';
import type { RingTone } from './taskDock';

const RADIUS = 6.5;
const CENTER = 9;
const STROKE_WIDTH = 2.2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

const TONE_CLASS: Record<RingTone, string> = {
  done: 'stroke-success',
  active: 'stroke-warning',
  attention: 'stroke-warning',
  error: 'stroke-destructive',
  standby: 'stroke-info',
  pending: 'stroke-muted-foreground/25',
};

const CONTINUOUS_ORDER: readonly RingTone[] = ['done', 'standby', 'active', 'error'];

/**
 * 分段环形进度指示器：
 * - 1~10 段逐段绘制带圆帽间隙的圆弧；
 * - 超过 10 段切换为按比例连续彩色弧，避免过密糊成点。
 */
export function SegmentedRing({
  segments,
  pulseActive = false,
  className,
  topology,
}: {
  segments: readonly RingTone[];
  pulseActive?: boolean;
  className?: string;
  /** In a delegation the angle is an identity, so even continuous arcs stay in dispatch order. */
  topology?: { focus: number; fused: boolean };
}) {
  const count = segments.length;

  return (
    <svg
      viewBox="0 0 18 18"
      aria-hidden="true"
      data-segmented-ring=""
      className={cn(
        'size-[calc(15rem/14)] shrink-0',
        pulseActive && 'will-change-[opacity]',
        className
      )}
    >
      <g transform={`rotate(${topology && count === 2 ? 180 : -90} ${CENTER} ${CENTER})`}>
        {count === 0 && (
          <circle
            cx={CENTER}
            cy={CENTER}
            r={RADIUS}
            fill="none"
            strokeWidth={STROKE_WIDTH}
            className="stroke-muted-foreground/25"
          />
        )}
        {count === 1 && (
          <circle
            data-tone={segments[0]}
            data-focus={topology && topology.focus >= 0 ? topology.focus === 0 : undefined}
            cx={CENTER}
            cy={CENTER}
            r={RADIUS}
            fill="none"
            strokeWidth={STROKE_WIDTH}
            className={cn(
              TONE_CLASS[segments[0]],
              pulseActive && segments[0] === 'active' && 'animate-pulse motion-reduce:animate-none'
            )}
          />
        )}
        {count >= 2 &&
          (count <= 10 || topology) &&
          (() => {
            const slot = CIRCUMFERENCE / count;
            const gap =
              topology?.fused || count > 10 ? 0 : count <= 6 ? 4.6 : count <= 8 ? 3.8 : 3.2;
            const dashLen = slot - gap;
            return (
              <>
                {topology && (
                  <circle
                    data-track=""
                    cx={CENTER}
                    cy={CENTER}
                    r={RADIUS}
                    fill="none"
                    strokeWidth={1.35}
                    className="stroke-muted-foreground/15"
                  />
                )}
                {segments.map((tone, index) => (
                  <circle
                    // biome-ignore lint/suspicious/noArrayIndexKey: 环形等分槽位按固定角度索引定位
                    key={index}
                    data-tone={tone}
                    data-focus={
                      topology && topology.focus >= 0 ? topology.focus === index : undefined
                    }
                    cx={CENTER}
                    cy={CENTER}
                    r={RADIUS}
                    fill="none"
                    strokeWidth={STROKE_WIDTH}
                    strokeLinecap={count > 10 ? 'butt' : 'round'}
                    strokeDasharray={`${dashLen} ${CIRCUMFERENCE}`}
                    strokeDashoffset={-(index * slot + gap / 2)}
                    className={cn(
                      TONE_CLASS[tone],
                      pulseActive && tone === 'active' && 'animate-pulse motion-reduce:animate-none'
                    )}
                  />
                ))}
              </>
            );
          })()}
        {count > 10 &&
          !topology &&
          (() => {
            const groups = CONTINUOUS_ORDER.map((tone) => ({
              tone,
              count: segments.filter((item) => item === tone).length,
            })).filter((group) => group.count > 0);
            let offset = 0;
            return (
              <>
                <circle
                  cx={CENTER}
                  cy={CENTER}
                  r={RADIUS}
                  fill="none"
                  strokeWidth={STROKE_WIDTH}
                  className="stroke-muted-foreground/20"
                />
                {groups.map((group) => {
                  const arcLen = (group.count / count) * CIRCUMFERENCE;
                  const dashOffset = -offset;
                  offset += arcLen;
                  return (
                    <circle
                      key={group.tone}
                      cx={CENTER}
                      cy={CENTER}
                      r={RADIUS}
                      fill="none"
                      strokeWidth={STROKE_WIDTH}
                      strokeLinecap={groups.length === 1 ? 'round' : 'butt'}
                      strokeDasharray={`${arcLen} ${CIRCUMFERENCE}`}
                      strokeDashoffset={dashOffset}
                      className={cn(
                        TONE_CLASS[group.tone],
                        pulseActive &&
                          group.tone === 'active' &&
                          'animate-pulse motion-reduce:animate-none'
                      )}
                    />
                  );
                })}
              </>
            );
          })()}
      </g>
    </svg>
  );
}
