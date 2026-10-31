import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";

const badge = cva(
  "inline-flex items-center gap-1.5 rounded-full border font-medium whitespace-nowrap",
  {
    variants: {
      variant: {
        neutral: "border-line bg-surface text-ink-soft",
        accent: "border-transparent accent-bg text-white",
        soft: "border-[var(--tint-line)] bg-[var(--tint)] accent-text",
        outline: "border-line-strong bg-transparent text-ink-soft",
        danger: "border-red-200 bg-red-50 text-red-700",
        warning: "border-amber-200 bg-amber-50 text-amber-800",
      },
      size: {
        sm: "px-2 py-0.5 text-[12px]",
        md: "px-2.5 py-1 text-[12.5px]",
      },
    },
    defaultVariants: { variant: "neutral", size: "sm" },
  },
);

export type BadgeProps = ComponentProps<"span"> & VariantProps<typeof badge>;

export function Badge({ className, variant, size, ...props }: BadgeProps) {
  return <span className={cn(badge({ variant, size }), className)} {...props} />;
}
