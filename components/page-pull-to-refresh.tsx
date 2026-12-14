"use client";

import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";
import { ArrowRightIcon } from "@/components/icons";
import { PullIndicator } from "@/components/pull-indicator";
import {
  pullToStartOverThreshold,
  usePullGesture,
} from "@/components/use-pull-to-start-over";

// Touches here belong to the control itself, never to a page pull.
const ignoredTargets =
  'input, textarea, select, [contenteditable="true"], [role="dialog"], [data-pull-refresh="off"]';

function isPageAtTop() {
  return (
    window.scrollY <= 0 &&
    // A modal or sheet locked the page: its own scrolling wins.
    document.documentElement.style.overflow !== "hidden"
  );
}

function canStartPagePull(event: TouchEvent) {
  if (!isPageAtTop()) {
    return false;
  }

  const target = event.target instanceof Element ? event.target : null;
  if (!target || target.closest(ignoredTargets)) {
    return false;
  }

  // An inner list scrolled down scrolls back up first.
  for (
    let element: Element | null = target;
    element && element !== document.body;
    element = element.parentElement
  ) {
    if (element.scrollTop > 0) {
      return false;
    }
  }

  return true;
}

/**
 * Every screen except the Assistant (which starts a new conversation instead):
 * pulling down at the top reloads the page data, with our own indicator in
 * place of the browser's.
 */
export function PagePullToRefresh() {
  const pathname = usePathname();
  const router = useRouter();
  const [isRefreshing, startRefresh] = useTransition();
  const distance = usePullGesture({
    enabled: pathname !== "/" && !isRefreshing,
    onTrigger: () => startRefresh(() => router.refresh()),
    getTarget: () => document,
    canStart: canStartPagePull,
    isAtTop: isPageAtTop,
  });

  if (!isRefreshing && distance === 0) {
    return null;
  }

  const isReady = isRefreshing || distance >= pullToStartOverThreshold;

  return (
    <>
      <PullIndicator
        distance={isRefreshing ? pullToStartOverThreshold : distance}
        progress={distance / pullToStartOverThreshold}
        isReady={isReady}
        isBusy={isRefreshing}
        icon={<ArrowRightIcon className="size-4 rotate-90" />}
        label={
          isRefreshing
            ? "Atualizando…"
            : isReady
              ? "Solte para atualizar"
              : "Puxe para atualizar"
        }
        className="fixed top-[calc(max(0.5rem,env(safe-area-inset-top))+3.5rem)] lg:top-2 lg:left-64"
      />
      {isRefreshing ? (
        <p role="status" className="sr-only">
          Atualizando a página
        </p>
      ) : null}
    </>
  );
}
