import type { ReactNode } from "react";

const ringRadius = 13;
const ringLength = 2 * Math.PI * ringRadius;

/**
 * Pill that follows the finger during a pull-down gesture. The ring fills as
 * the finger approaches the release point and spins while the action runs.
 */
export function PullIndicator({
  distance,
  progress,
  isReady,
  isBusy = false,
  rotateIcon = true,
  icon,
  label,
  className,
}: {
  distance: number;
  /** 0 → 1 until the release point. */
  progress: number;
  isReady: boolean;
  isBusy?: boolean;
  /** Turn the icon as the ring fills (arrow flips to point up). */
  rotateIcon?: boolean;
  icon: ReactNode;
  label: string;
  className: string;
}) {
  const filled = isBusy ? 0.28 : Math.max(0, Math.min(1, progress));

  return (
    <div
      aria-hidden="true"
      style={{
        transform: `translateY(${distance - 32}px)`,
        opacity: Math.min(1, distance / 32),
      }}
      className={`pointer-events-none inset-x-0 z-30 flex justify-center px-4 transition-[transform,opacity] duration-75 motion-reduce:transition-none ${className}`}
    >
      <div
        className={`flex items-center gap-2.5 rounded-full border bg-surface py-1.5 pr-4 pl-1.5 text-base font-bold shadow-[0_14px_32px_-18px_rgba(23,29,33,0.8)] transition-colors ${
          isReady
            ? "border-brand-gold-dark text-text-primary"
            : "border-border-neutral text-text-muted"
        }`}
      >
        <span
          className={`relative flex size-9 shrink-0 items-center justify-center rounded-full transition-colors ${
            isReady ? "bg-brand-gold-soft text-brand-charcoal" : "bg-app-background"
          }`}
        >
          <svg
            viewBox="0 0 32 32"
            className={`absolute inset-0 size-9 -rotate-90 ${
              isBusy ? "animate-spin motion-reduce:animate-none" : ""
            }`}
          >
            <circle
              cx="16"
              cy="16"
              r={ringRadius}
              fill="none"
              strokeWidth="2.5"
              className="stroke-border-neutral"
            />
            <circle
              cx="16"
              cy="16"
              r={ringRadius}
              fill="none"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeDasharray={ringLength}
              strokeDashoffset={ringLength * (1 - filled)}
              className={isReady ? "stroke-brand-gold-dark" : "stroke-text-muted"}
            />
          </svg>
          <span
            style={isBusy || !rotateIcon ? undefined : { transform: `rotate(${filled * 180}deg)` }}
            className="relative flex"
          >
            {icon}
          </span>
        </span>
        {label}
      </div>
    </div>
  );
}
