"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

/** Finger distance (after damping) needed to trigger the pull action. */
export const pullToStartOverThreshold = 72;
const maximumPull = 112;
const damping = 0.5;

type PullGestureOptions = {
  enabled: boolean;
  onTrigger: () => void;
  /** Where the touch listeners live (a scroll container or the document). */
  getTarget: () => HTMLElement | Document | null;
  /** True when this touch may start a pull: already at the top, nothing else scrolled. */
  canStart: (event: TouchEvent) => boolean;
  /** True while the pull may keep going (still at the top). */
  isAtTop: () => boolean;
};

/**
 * Touch "pull down" from the top. Releasing past the threshold calls
 * `onTrigger`. Only a single finger that starts at the top counts.
 */
export function usePullGesture({
  enabled,
  onTrigger,
  getTarget,
  canStart,
  isAtTop,
}: PullGestureOptions) {
  const [distance, setDistance] = useState(0);
  const callbacksRef = useRef({ onTrigger, getTarget, canStart, isAtTop });

  useEffect(() => {
    callbacksRef.current = { onTrigger, getTarget, canStart, isAtTop };
  });

  useEffect(() => {
    const target = callbacksRef.current.getTarget();
    if (!target || !enabled) {
      return;
    }

    let startY: number | null = null;
    let currentDistance = 0;

    function update(value: number) {
      currentDistance = value;
      setDistance(value);
    }

    function handleTouchStart(event: TouchEvent) {
      startY =
        event.touches.length === 1 && callbacksRef.current.canStart(event)
          ? event.touches[0].clientY
          : null;
      update(0);
    }

    function handleTouchMove(event: TouchEvent) {
      if (startY === null || event.touches.length !== 1) {
        return;
      }

      const delta = event.touches[0].clientY - startY;

      if (delta <= 0 || !callbacksRef.current.isAtTop()) {
        if (currentDistance > 0) update(0);
        if (delta < 0) startY = null;
        return;
      }

      // Keep the page still while the indicator follows the finger.
      if (event.cancelable) event.preventDefault();
      update(Math.min(maximumPull, delta * damping));
    }

    function handleTouchEnd() {
      const shouldTrigger = currentDistance >= pullToStartOverThreshold;
      startY = null;
      update(0);
      if (shouldTrigger) callbacksRef.current.onTrigger();
    }

    const start = handleTouchStart as EventListener;
    const move = handleTouchMove as EventListener;
    const end = handleTouchEnd as EventListener;
    target.addEventListener("touchstart", start, { passive: true });
    target.addEventListener("touchmove", move, { passive: false });
    target.addEventListener("touchend", end);
    target.addEventListener("touchcancel", end);

    return () => {
      target.removeEventListener("touchstart", start);
      target.removeEventListener("touchmove", move);
      target.removeEventListener("touchend", end);
      target.removeEventListener("touchcancel", end);
      setDistance(0);
    };
  }, [enabled]);

  return enabled ? distance : 0;
}

/** Assistant: pull at the top of the conversation container. */
export function usePullToStartOver(
  containerRef: RefObject<HTMLElement | null>,
  { enabled, onTrigger }: { enabled: boolean; onTrigger: () => void },
) {
  return usePullGesture({
    enabled,
    onTrigger,
    getTarget: () => containerRef.current,
    canStart: () => (containerRef.current?.scrollTop ?? 1) <= 0,
    isAtTop: () => (containerRef.current?.scrollTop ?? 1) <= 0,
  });
}
