import { animate } from "animejs/animation";
import { cubicBezier } from "animejs/easings/cubic-bezier";
import { spring } from "animejs/easings/spring";
import { navigate } from "astro:transitions/client";
import { emitLiquidMotion } from "../lib/liquidMotion";
import { navigationSection } from "../lib/navigationPath";

type IndicatorState = {
  x: number;
  width: number;
};

type IndicatorAnimation = {
  cancel: () => unknown;
};

const reducedMotion = window.matchMedia(
  "(prefers-reduced-motion: reduce)",
).matches;
const indicatorStates = new WeakMap<HTMLElement, IndicatorState>();
const indicatorAnimations = new WeakMap<HTMLElement, IndicatorAnimation>();
const indicatorDragBound = new WeakSet<HTMLElement>();
const suppressClickUntil = new WeakMap<HTMLElement, number>();

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

const normalizePath = (path: string) =>
  path === "/" ? path : path.replace(/\/+$/, "");

const getLinks = (nav: HTMLElement) =>
  Array.from(nav.querySelectorAll<HTMLAnchorElement>("[data-route-link]"));

const getCurrentLink = (nav: HTMLElement) => {
  const currentPath = navigationSection(window.location.pathname);
  return (
    getLinks(nav).find(
      (link) =>
        normalizePath(link.dataset.routePath ?? link.pathname) === currentPath,
    ) ?? null
  );
};

const updateCurrentState = (
  nav: HTMLElement,
  activeLink: HTMLAnchorElement,
) => {
  getLinks(nav).forEach((link) => {
    const isActive = link === activeLink;
    if (isActive) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
    delete link.dataset.routePreview;
  });
};

const setPreviewLink = (nav: HTMLElement, previewLink: HTMLAnchorElement | null) => {
  getLinks(nav).forEach((link) => {
    if (link === previewLink) {
      link.dataset.routePreview = "";
    } else {
      delete link.dataset.routePreview;
    }
  });
};

const getIndicatorParts = (nav: HTMLElement) => ({
  indicator: nav.querySelector<HTMLElement>("[data-route-indicator]"),
  surface: nav.querySelector<HTMLElement>("[data-route-indicator-surface]"),
  dragHandle: nav.querySelector<HTMLElement>("[data-route-drag-handle]"),
});

const renderIndicator = (
  indicator: HTMLElement,
  dragHandle: HTMLElement,
  state: IndicatorState,
  y = 0,
  scaleX = 1,
  scaleY = 1,
) => {
  const transform = `translate3d(${state.x}px, ${y}px, 0) scale(${scaleX}, ${scaleY})`;
  [indicator, dragHandle].forEach((element) => {
    element.style.width = `${state.width}px`;
    element.style.transform = transform;
  });
};

const clearDragState = (nav: HTMLElement) => {
  delete nav.dataset.indicatorDragging;
  delete nav.dataset.indicatorSettling;
  setPreviewLink(nav, null);
};

const resistOverscroll = (overshoot: number, limit: number) =>
  Math.sign(overshoot) * limit * (1 - Math.exp(-Math.abs(overshoot) / limit));

let navigationRequest = 0;

const setupIndicatorDrag = (nav: HTMLElement) => {
  if (reducedMotion || indicatorDragBound.has(nav)) return;
  const { indicator, surface, dragHandle } = getIndicatorParts(nav);
  if (!indicator || !surface || !dragHandle) return;

  indicatorDragBound.add(nav);
  nav.dataset.indicatorDraggable = "";

  let activePointerId: number | null = null;
  let startClientX = 0;
  let startClientY = 0;
  let lastClientX = 0;
  let lastMoveTime = 0;
  let velocityX = 0;
  let originX = 0;
  let originWidth = 0;
  let currentX = 0;
  let currentY = 0;
  let currentWidth = 0;
  let currentScaleX = 1;
  let currentScaleY = 1;
  let hasDragged = false;
  let dragTargets: Array<{
    link: HTMLAnchorElement;
    x: number;
    width: number;
    center: number;
  }> = [];

  const interpolateWidth = (x: number) => {
    if (dragTargets.length === 0) return originWidth;
    if (dragTargets.length === 1) return dragTargets[0].width;
    const first = dragTargets[0];
    const last = dragTargets[dragTargets.length - 1];
    if (x <= first.x) return first.width;
    if (x >= last.x) return last.width;

    for (let i = 0; i < dragTargets.length - 1; i++) {
      const a = dragTargets[i];
      const b = dragTargets[i + 1];
      if (x >= a.x && x <= b.x) {
        const span = Math.max(1, b.x - a.x);
        const t = (x - a.x) / span;
        return a.width + (b.width - a.width) * t;
      }
    }
    return originWidth;
  };

  const pickTargetByCenter = (center: number) => {
    let best = dragTargets[0];
    let bestDist = Infinity;
    for (const item of dragTargets) {
      const dist = Math.abs(center - item.center);
      if (dist < bestDist) {
        bestDist = dist;
        best = item;
      }
    }
    return best;
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!event.isPrimary) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (!(event.target instanceof Element)) return;

    const pressedHandle = event.target.closest("[data-route-drag-handle]");
    const pressedLink = event.target.closest<HTMLAnchorElement>("[data-route-link]");
    if (!pressedHandle && !pressedLink) return;
    if (!nav.contains(pressedHandle ?? pressedLink)) return;

    const links = getLinks(nav);
    if (links.length === 0) return;

    // Only initiate direct slide from the active pill/handle (or let any link start sliding
    // if the user drags across it horizontally)
    const activeLink = getCurrentLink(nav) ?? links[0];
    const isFromActive = Boolean(pressedHandle || pressedLink === activeLink);
    if (!isFromActive) return;

    indicatorAnimations.get(nav)?.cancel();
    indicatorAnimations.delete(nav);

    dragTargets = links
      .map((link) => ({
        link,
        x: link.offsetLeft,
        width: link.offsetWidth,
        center: link.offsetLeft + link.offsetWidth * 0.5,
      }))
      .sort((a, b) => a.x - b.x);

    const state = indicatorStates.get(nav) ?? {
      x: activeLink.offsetLeft,
      width: activeLink.offsetWidth,
    };

    activePointerId = event.pointerId;
    startClientX = event.clientX;
    startClientY = event.clientY;
    lastClientX = event.clientX;
    lastMoveTime = performance.now();
    velocityX = 0;
    originX = state.x;
    originWidth = state.width;
    currentX = state.x;
    currentY = 0;
    currentWidth = state.width;
    currentScaleX = 1;
    currentScaleY = 1;
    hasDragged = false;

    try {
      nav.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events without capturable pointer
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    if (activePointerId !== event.pointerId) return;

    const dx = event.clientX - startClientX;
    const dy = event.clientY - startClientY;
    const threshold = event.pointerType === "touch" ? 6 : 3;

    if (!hasDragged) {
      if (Math.hypot(dx, dy) < threshold) return;
      hasDragged = true;
      delete nav.dataset.indicatorSettling;
      nav.dataset.indicatorDragging = "";
      indicator.style.transformOrigin = "center center";
      dragHandle.style.transformOrigin = "center center";
    }

    const now = performance.now();
    const dt = Math.max(8, now - lastMoveTime) / 1000;
    const instVx = clamp((event.clientX - lastClientX) / dt, -1800, 1800);
    velocityX = velocityX * 0.52 + instVx * 0.48;
    lastClientX = event.clientX;
    lastMoveTime = now;

    const minX = dragTargets[0].x;
    const maxX = dragTargets[dragTargets.length - 1].x;
    const rawX = originX + dx;

    const maxOverscroll = window.innerWidth < 480 ? 8 : 13;
    if (rawX < minX) {
      currentX = minX - resistOverscroll(minX - rawX, maxOverscroll);
    } else if (rawX > maxX) {
      currentX = maxX + resistOverscroll(rawX - maxX, maxOverscroll);
    } else {
      currentX = rawX;
    }

    currentY = resistOverscroll(dy, 4.5);
    currentWidth = interpolateWidth(currentX);

    // Liquid glass elastic stretch driven by slide speed & overscroll
    const overscroll =
      rawX < minX ? minX - rawX : rawX > maxX ? rawX - maxX : 0;
    const speedStretch = clamp(Math.abs(velocityX) / 2600, 0, 0.09);
    const pullStretch = clamp(overscroll / 180, 0, 0.055);
    currentScaleX = 1 + speedStretch + pullStretch;
    currentScaleY = 1 - (speedStretch + pullStretch) * 0.34;

    renderIndicator(
      indicator,
      dragHandle,
      { x: currentX, width: currentWidth },
      currentY,
      currentScaleX,
      currentScaleY,
    );

    // Highlight whichever tab the glass pill currently sits over
    const hovered = pickTargetByCenter(currentX + currentWidth * 0.5);
    setPreviewLink(nav, hovered.link);

    // Gentle coupled breath on the parent Liquid Glass navbar
    emitLiquidMotion(nav, {
      x: clamp((currentX - originX) * 0.14, -14, 14),
      y: clamp(currentY * 0.65, -3.5, 3.5),
    });
  };

  const finishDrag = (event: PointerEvent, cancelled = false) => {
    if (activePointerId !== event.pointerId) return;
    activePointerId = null;
    try {
      if (nav.hasPointerCapture(event.pointerId)) {
        nav.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore
    }

    if (!hasDragged) {
      clearDragState(nav);
      return;
    }

    // Prevent trailing synthetic click after a drag release
    suppressClickUntil.set(nav, performance.now() + 260);
    delete nav.dataset.indicatorDragging;
    nav.dataset.indicatorSettling = "";
    emitLiquidMotion(nav, { release: true });

    const activeLink = getCurrentLink(nav) ?? dragTargets[0].link;
    const projectedCenter =
      currentX + currentWidth * 0.5 + clamp(velocityX * 0.065, -34, 34);
    const chosen = cancelled
      ? (dragTargets.find((t) => t.link === activeLink) ?? dragTargets[0])
      : pickTargetByCenter(projectedCenter);

    const targetState: IndicatorState = {
      x: chosen.x,
      width: chosen.width,
    };

    const destination = new URL(chosen.link.href, window.location.href);
    const willNavigate =
      !cancelled &&
      destination.origin === window.location.origin &&
      normalizePath(destination.pathname) !==
        normalizePath(window.location.pathname);

    const request = ++navigationRequest;
    updateCurrentState(nav, chosen.link);
    indicatorStates.set(nav, targetState);

    const animValues = {
      x: currentX,
      y: currentY,
      width: currentWidth,
      scaleX: currentScaleX,
      scaleY: currentScaleY,
    };

    const settle = animate(animValues, {
      x: targetState.x,
      y: 0,
      width: targetState.width,
      scaleX: 1,
      scaleY: 1,
      ease: spring({ stiffness: 520, damping: 27, mass: 0.9 }),
      onUpdate: () => {
        renderIndicator(
          indicator,
          dragHandle,
          { x: animValues.x, width: animValues.width },
          animValues.y,
          animValues.scaleX,
          animValues.scaleY,
        );
      },
      onComplete: () => {
        indicator.style.transformOrigin = "left center";
        dragHandle.style.transformOrigin = "left center";
        renderIndicator(indicator, dragHandle, targetState);
        indicatorAnimations.delete(nav);
        clearDragState(nav);
      },
    });

    indicatorAnimations.set(nav, {
      cancel: () => {
        settle.cancel();
        clearDragState(nav);
      },
    });

    if (willNavigate && request === navigationRequest) {
      void navigate(destination.href);
    }
  };

  const preventNativeGesture = (event: Event) => {
    if (!(event.target instanceof Element)) return;
    if (
      event.target.closest(
        "[data-route-drag-handle], [data-route-link][aria-current='page']",
      )
    ) {
      event.preventDefault();
    }
  };

  const abortActiveDrag = () => {
    if (activePointerId === null) return;
    const pointerId = activePointerId;
    activePointerId = null;
    try {
      if (nav.hasPointerCapture(pointerId)) {
        nav.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore
    }
    clearDragState(nav);
    emitLiquidMotion(nav, { release: true });
    const activeLink = getCurrentLink(nav);
    if (activeLink) {
      const target = {
        x: activeLink.offsetLeft,
        width: activeLink.offsetWidth,
      };
      indicatorStates.set(nav, target);
      indicator.style.transformOrigin = "left center";
      dragHandle.style.transformOrigin = "left center";
      renderIndicator(indicator, dragHandle, target);
    }
  };

  nav.addEventListener("pointerdown", onPointerDown, { capture: true });
  nav.addEventListener("pointermove", onPointerMove, { passive: true });
  nav.addEventListener("pointerup", (e) => finishDrag(e, false));
  nav.addEventListener("pointercancel", (e) => finishDrag(e, true));
  nav.addEventListener("lostpointercapture", (e) => finishDrag(e, true));
  window.addEventListener("pointerup", (e) => finishDrag(e, false), {
    passive: true,
  });
  window.addEventListener("pointercancel", (e) => finishDrag(e, true), {
    passive: true,
  });
  window.addEventListener("blur", abortActiveDrag, { passive: true });
  nav.addEventListener("dragstart", preventNativeGesture, { capture: true });
  nav.addEventListener("contextmenu", preventNativeGesture, { capture: true });
};

const moveIndicator = (
  nav: HTMLElement,
  activeLink: HTMLAnchorElement,
  shouldAnimate: boolean,
  onSettled?: () => void,
) => {
  const { indicator, dragHandle } = getIndicatorParts(nav);
  if (!indicator || !dragHandle) return;

  const target = {
    x: activeLink.offsetLeft,
    width: activeLink.offsetWidth,
  };
  const current = indicatorStates.get(nav);

  updateCurrentState(nav, activeLink);

  if (!current || reducedMotion || !shouldAnimate) {
    indicatorAnimations.get(nav)?.cancel();
    indicatorAnimations.delete(nav);
    clearDragState(nav);
    indicatorStates.set(nav, target);
    renderIndicator(indicator, dragHandle, target);
    nav.dataset.indicatorReady = "";
    onSettled?.();
    return;
  }

  if (
    Math.abs(current.x - target.x) < 0.5 &&
    Math.abs(current.width - target.width) < 0.5
  ) {
    if (!indicatorAnimations.has(nav)) {
      renderIndicator(indicator, dragHandle, target);
    }
    onSettled?.();
    return;
  }

  const navRect = nav.getBoundingClientRect();
  const currentRect = indicator.getBoundingClientRect();
  const fromX = currentRect.left - navRect.left;
  const fromWidth = currentRect.width || target.width;
  const distance = target.x - fromX;
  const stretch = 1 + Math.min(0.085, Math.abs(distance) / 760);
  const stickyPull =
    Math.sign(distance) * Math.min(18, Math.abs(distance) * 0.28);

  indicatorAnimations.get(nav)?.cancel();
  clearDragState(nav);
  indicator.style.transformOrigin =
    distance >= 0 ? "left center" : "right center";
  dragHandle.style.transformOrigin =
    distance >= 0 ? "left center" : "right center";
  indicatorStates.set(nav, target);
  nav.dataset.indicatorReady = "";

  const animValues = {
    x: fromX,
    width: fromWidth,
    scaleX: 1,
  };

  const animation = animate(animValues, {
    x: {
      to: target.x,
      ease: spring({ stiffness: 460, damping: 28, mass: 0.92 }),
    },
    width: {
      to: target.width,
      duration: 300,
      ease: cubicBezier(0.22, 0.7, 0.24, 1),
    },
    scaleX: [
      {
        to: stretch,
        duration: 120,
        ease: cubicBezier(0.22, 0.7, 0.24, 1),
      },
      {
        to: 1,
        duration: 240,
        ease: cubicBezier(0.25, 0.1, 0.25, 1),
      },
    ],
    onUpdate: () => {
      renderIndicator(
        indicator,
        dragHandle,
        { x: animValues.x, width: animValues.width },
        0,
        animValues.scaleX,
        1,
      );
    },
    onComplete: () => {
      renderIndicator(indicator, dragHandle, target);
      indicator.style.transformOrigin = "left center";
      dragHandle.style.transformOrigin = "left center";
      indicatorAnimations.delete(nav);
      onSettled?.();
    },
  });

  const stickyMotion = { x: 0 };
  const stickyAnimation = animate(stickyMotion, {
    x: [
      {
        to: stickyPull,
        duration: 130,
        ease: cubicBezier(0.22, 0.7, 0.24, 1),
      },
      {
        to: stickyPull * 0.12,
        duration: 220,
        ease: cubicBezier(0.3, 0.02, 0.2, 1),
      },
    ],
    onUpdate: () => emitLiquidMotion(nav, { x: stickyMotion.x }),
    onComplete: () => emitLiquidMotion(nav, { release: true }),
  });

  indicatorAnimations.set(nav, {
    cancel: () => {
      animation.cancel();
      stickyAnimation.cancel();
      emitLiquidMotion(nav, { release: true });
    },
  });
};

const refreshNavigation = (shouldAnimate: boolean) => {
  document.querySelectorAll<HTMLElement>("[data-route-nav]").forEach((nav) => {
    if (nav.closest("[inert]")) return;
    const activeLink = getCurrentLink(nav);
    if (!activeLink) return;

    moveIndicator(nav, activeLink, shouldAnimate);
    setupIndicatorDrag(nav);
  });
};

document.addEventListener(
  "click",
  (event) => {
    if (
      !(event instanceof MouseEvent) ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      !(event.target instanceof Element)
    ) {
      return;
    }

    const link = event.target.closest<HTMLAnchorElement>("[data-route-link]");
    const nav = link?.closest<HTMLElement>("[data-route-nav]");
    if (!link || !nav || link.target === "_blank") return;

    if (performance.now() < (suppressClickUntil.get(nav) ?? 0)) {
      event.preventDefault();
      return;
    }

    const destination = new URL(link.href, window.location.href);
    if (destination.origin !== window.location.origin) return;

    event.preventDefault();
    const pendingTarget = indicatorStates.get(nav);
    if (
      indicatorAnimations.has(nav) &&
      pendingTarget &&
      Math.abs(pendingTarget.x - link.offsetLeft) < 0.5 &&
      Math.abs(pendingTarget.width - link.offsetWidth) < 0.5
    ) {
      return;
    }

    const request = ++navigationRequest;
    const isCurrentRoute =
      normalizePath(destination.pathname) ===
      normalizePath(window.location.pathname);

    moveIndicator(nav, link, true, () => {
      if (request !== navigationRequest || isCurrentRoute) return;
      void navigate(destination.href);
    });
  },
  { capture: true },
);

document.addEventListener("astro:page-load", () => refreshNavigation(true));

let resizeFrame = 0;
window.addEventListener(
  "resize",
  () => {
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      refreshNavigation(false);
    });
  },
  { passive: true },
);

if (document.readyState === "loading") {
  document.addEventListener(
    "DOMContentLoaded",
    () => refreshNavigation(false),
    {
      once: true,
    },
  );
} else {
  refreshNavigation(false);
}

void document.fonts?.ready.then(() => refreshNavigation(false));
