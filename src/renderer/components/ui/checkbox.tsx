'use client';

import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox';

import { cn } from '@/lib/utils';

function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      className={cn(
        't-check relative inline-flex size-[calc(14rem/14)] shrink-0 cursor-pointer items-center justify-center rounded-[4px] border border-border bg-background bg-clip-padding outline-none ring-ring transition-[background-color,border-color,box-shadow] duration-150 hover:border-foreground/35 focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-background aria-invalid:border-destructive/36 focus-visible:aria-invalid:border-destructive/64 focus-visible:aria-invalid:ring-destructive/48 data-checked:border-brand data-checked:bg-brand data-indeterminate:border-brand data-indeterminate:bg-brand data-disabled:pointer-events-none data-disabled:opacity-64 dark:not-data-checked:not-data-indeterminate:border-foreground/22 dark:not-data-checked:not-data-indeterminate:bg-input/32 dark:bg-clip-border dark:aria-invalid:ring-destructive/24',
        className
      )}
      data-slot="checkbox"
      {...props}
    >
      <CheckboxPrimitive.Indicator
        className="inset-0 absolute flex items-center justify-center rounded-[3px] text-brand-foreground"
        data-slot="checkbox-indicator"
        render={(indicatorProps, state) => (
          <span {...indicatorProps}>
            {state.indeterminate ? (
              <svg
                aria-hidden="true"
                className="size-[calc(10rem/14)]"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2.1"
                style={{ '--check-len': '10' } as React.CSSProperties}
                viewBox="0 0 16 16"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path d="M3.5 8h9" />
              </svg>
            ) : (
              <svg
                aria-hidden="true"
                className="size-[calc(10rem/14)]"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2.1"
                style={{ '--check-len': '14' } as React.CSSProperties}
                viewBox="0 0 16 16"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path d="M3.2 8.4 6.4 11.4 12.8 4.8" />
              </svg>
            )}
          </span>
        )}
      />
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
