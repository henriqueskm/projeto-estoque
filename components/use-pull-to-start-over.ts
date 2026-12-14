"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

/** Finger distance (after damping) needed to start a new conversation. */
export const pullToStartOverThreshold = 72;
const maximumPull = 112;
const damping = 0.5;

/**
 * Touch "pull down" at the very top of a scroll container. Releasing past the
 * threshold calls `onTrigger`. Only reacts to a single finger that starts
 * while the container is already scrolled to the top.
 */
export function usePullToStartOver(
  containerRef: RefObject<HTMLElement | null>,
  { enabled, onTrigger }: { enabled: boolean; onTrigger: () => void },
) {
  const [distance, setDistance] = useState(0);
  const onTriggerRef = useRef(onTrigger);

  useEffect(() => {
    onTriggerRef.current = onTrigger;
  }, [onTrigger]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !enabled) {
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
        event.touches.length === 1 && container!.scrollTop <= 0
          ? event.touches[0].clientY
          : null;
      update(0);
    }

    function handleTouchMove(event: TouchEvent) {
      if (startY === null || event.touches.length !== 1) {
        return;
      }

      const delta = event.touches[0].clientY - startY;

      if (delta <= 0 || container!.scrollTop > 0) {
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
      if (shouldTrigger) onTriggerRef.current();
    }

    container.addEventListener("touchstart", handleTouchStart, { passive: true });
    container.addEventListener("touchmove", handleTouchMove, { passive: false });
    container.addEventListener("touchend", handleTouchEnd);
    container.addEventListener("touchcancel", handleTouchEnd);

    return () => {
      container.removeEventListener("touchstart", handleTouchStart);
      container.removeEventListener("touchmove", handleTouchMove);
      container.removeEventListener("touchend", handleTouchEnd);
      container.removeEventListener("touchcancel", handleTouchEnd);
      setDistance(0);
    };
  }, [containerRef, enabled]);

  return enabled ? distance : 0;
}
