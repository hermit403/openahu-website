interface SnowFlake {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  baseVy: number;
  driftAmp: number;
  driftFreq: number;
  phase: number;
  layer: 0 | 1 | 2;
  spriteIdx: number;
  alpha: number;
  settleable: boolean;
}

interface PowderPuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  life: number;
  maxLife: number;
}

interface CrystalGlint {
  u: number; // normalized [0.06, 0.94] across navbar width
  depth: number; // [0.15, 0.65] from crest downward
  size: number;
  speed: number;
  phase: number;
}

interface SnowGrain {
  u: number; // normalized [0.03, 0.97]
  v: number; // normalized [0.08, 0.92] from crest to lip
  radius: number;
  bright: boolean;
  alpha: number;
}

interface SnowRuntimeWindow extends Window {
  __openahuSnowController?: SnowController;
}

const CAP_TOP_OFFSET = 14; // px above navbar top edge inside cap canvas
const CAP_CANVAS_HEIGHT = 24; // 14px above pill + 10px hug on top rim (never covers nav links)
const PILL_RADIUS = 28; // matches Header LiquidContainer radius={28} / h-14
const SNOW_BINS = 148;
const MAX_DPR = 2;

const clamp = (v: number, min: number, max: number) =>
  Math.max(min, Math.min(max, v));

const rand = (min: number, max: number) => min + Math.random() * (max - min);

class SnowController {
  private snowCanvas: HTMLCanvasElement | null = null;
  private snowCtx: CanvasRenderingContext2D | null = null;
  private capCanvas: HTMLCanvasElement | null = null;
  private capCtx: CanvasRenderingContext2D | null = null;
  private capCacheCanvas: HTMLCanvasElement | null = null;
  private capCacheCtx: CanvasRenderingContext2D | null = null;
  private capCacheDirty = true;
  private headerEl: HTMLElement | null = null;
  private glassEl: HTMLElement | null = null;
  private lastCapTransform = "";

  private width = 0;
  private height = 0;
  private dpr = 1;
  private capWidth = 0;
  private headerRect = { left: 0, top: 0, width: 0, height: 0 };
  private glassRect = { left: 0, top: 0, width: 0, height: 0 };

  private isDark = true;
  private reducedMotion = false;
  private running = false;
  private rafId = 0;
  private lastTime = 0;
  private elapsed = 0;

  private sprites: HTMLCanvasElement[] = [];
  private flakes: SnowFlake[] = [];
  private puffs: PowderPuff[] = [];

  private heights = new Float32Array(SNOW_BINS + 1);
  private maxHeights = new Float32Array(SNOW_BINS + 1);
  private roughness = new Float32Array(SNOW_BINS + 1);
  private overhang = new Float32Array(SNOW_BINS + 1);
  private glints: CrystalGlint[] = [];
  private grains: SnowGrain[] = [];

  private pointer = {
    x: -9999,
    y: -9999,
    vx: 0,
    vy: 0,
    active: false,
    fine: false,
  };
  private lastScrollY = 0;
  private scrollVelocity = 0;

  private resizeObserver: ResizeObserver | null = null;
  private motionQuery: MediaQueryList;

  constructor() {
    this.motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.reducedMotion = this.motionQuery.matches;
    this.pointer.fine = window.matchMedia("(pointer: fine)").matches;
    this.isDark = document.documentElement.classList.contains("dark");
    this.lastScrollY = window.scrollY;

    this.initDriftProfile();
    this.initGlints();
    this.initGrains();
    this.buildSprites();
    this.bindGlobalEvents();
    this.attachDom();
  }

  private initDriftProfile() {
    // Sleek, thin wind-sculpted snow blanket with gentle pillowy undulations
    for (let i = 0; i <= SNOW_BINS; i++) {
      const u = i / SNOW_BINS;
      const macroDrift =
        Math.sin(u * Math.PI * 1.9 + 0.35) * 1.35 +
        Math.cos(u * Math.PI * 3.8 - 0.85) * 1.05 +
        Math.sin(u * Math.PI * 7.4 + 1.3) * 0.55 +
        Math.cos(u * Math.PI * 13.5 - 0.4) * 0.24;

      // Refined thinner snow layer (~2.6px to 7.6px max)
      const peak = 5.1 + macroDrift;
      this.maxHeights[i] = clamp(peak, 2.6, 7.6);

      // Start at ~72% (~1.9px to 5.5px) and gently deepen as flakes land
      this.heights[i] = this.maxHeights[i] * 0.72;

      // Deterministic fine wind-blown micro-roughness along the snow crest
      const hash1 = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
      const hash2 = Math.sin(i * 39.346 + 11.135) * 24634.6345;
      const n1 = (hash1 - Math.floor(hash1)) * 2 - 1;
      const n2 = (hash2 - Math.floor(hash2)) * 2 - 1;
      const mediumRipple =
        Math.sin(u * Math.PI * 29.0 + 0.6) * 0.34 +
        Math.cos(u * Math.PI * 51.0 - 1.1) * 0.22;
      this.roughness[i] = mediumRipple + n1 * 0.42 + n2 * 0.24;

      // Subtle organic front lip draping onto the glass rim
      const scallop =
        1.45 +
        Math.sin(u * Math.PI * 5.2 + 0.5) * 0.55 +
        Math.cos(u * Math.PI * 11.4 - 0.7) * 0.32 +
        Math.sin(u * Math.PI * 19.0 + 1.1) * 0.14 +
        n1 * 0.22;
      this.overhang[i] = clamp(scallop, 0.7, 2.5);
    }
  }

  private initGrains() {
    this.grains = [];
    // Fine tactile powder texture inside the snow body (bright snow granules + subtle cool pores)
    for (let i = 0; i < 120; i++) {
      const h1 = Math.sin(i * 19.19 + 3.17) * 43758.5453;
      const h2 = Math.sin(i * 47.73 + 9.41) * 28461.9123;
      const h3 = Math.sin(i * 73.11 + 5.83) * 19384.2741;
      const r1 = h1 - Math.floor(h1);
      const r2 = h2 - Math.floor(h2);
      const r3 = h3 - Math.floor(h3);
      const bright = r3 > 0.42;
      this.grains.push({
        u: 0.03 + r1 * 0.94,
        v: 0.08 + r2 * 0.84,
        radius: 0.55 + r3 * 0.85,
        bright,
        alpha: bright ? 0.22 + r3 * 0.3 : 0.09 + r3 * 0.14,
      });
    }
  }

  private initGlints() {
    this.glints = [];
    for (let i = 0; i < 16; i++) {
      this.glints.push({
        u: 0.06 + (i / 15) * 0.88 + rand(-0.02, 0.02),
        depth: rand(0.16, 0.52),
        size: rand(0.9, 1.75),
        speed: rand(0.45, 0.95),
        phase: rand(0, Math.PI * 2),
      });
    }
  }

  private buildSprites() {
    // 4 pre-rendered snow sprites:
    // 0: soft distant mist flake
    // 1: crisp mid-air flake
    // 2: crystalline flake with delicate 6-ray star core
    // 3: near foreground soft bokeh snow crystal
    const sizes = [14, 22, 26, 38];
    this.sprites = sizes.map((size, idx) => {
      const c = document.createElement("canvas");
      c.width = size;
      c.height = size;
      const ctx = c.getContext("2d");
      if (!ctx) return c;

      const half = size / 2;
      const grad = ctx.createRadialGradient(half, half, 0, half, half, half);

      if (this.isDark) {
        if (idx === 3) {
          // Soft bokeh foreground snow
          grad.addColorStop(0, "rgba(255, 255, 255, 0.92)");
          grad.addColorStop(0.28, "rgba(232, 244, 255, 0.68)");
          grad.addColorStop(0.62, "rgba(196, 224, 255, 0.22)");
          grad.addColorStop(1, "rgba(196, 224, 255, 0)");
        } else {
          grad.addColorStop(0, "rgba(255, 255, 255, 1)");
          grad.addColorStop(0.38, "rgba(236, 246, 255, 0.8)");
          grad.addColorStop(0.72, "rgba(205, 228, 255, 0.22)");
          grad.addColorStop(1, "rgba(205, 228, 255, 0)");
        }
      } else {
        // Light mode: crisp snow core with cool glacial-blue rim for clear readability on #ffffff
        if (idx === 3) {
          grad.addColorStop(0, "rgba(255, 255, 255, 0.98)");
          grad.addColorStop(0.28, "rgba(202, 224, 248, 0.86)");
          grad.addColorStop(0.62, "rgba(126, 162, 206, 0.42)");
          grad.addColorStop(1, "rgba(126, 162, 206, 0)");
        } else {
          grad.addColorStop(0, "rgba(255, 255, 255, 0.98)");
          grad.addColorStop(0.32, "rgba(186, 212, 244, 0.9)");
          grad.addColorStop(0.68, "rgba(114, 152, 198, 0.48)");
          grad.addColorStop(1, "rgba(114, 152, 198, 0)");
        }
      }

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(half, half, half, 0, Math.PI * 2);
      ctx.fill();

      // Subtle 6-ray star sparkle inside crystalline sprite
      if (idx === 2) {
        ctx.save();
        ctx.translate(half, half);
        ctx.strokeStyle = this.isDark
          ? "rgba(255, 255, 255, 0.55)"
          : "rgba(148, 178, 214, 0.45)";
        ctx.lineWidth = 1;
        ctx.lineCap = "round";
        const arm = half * 0.56;
        for (let a = 0; a < 3; a++) {
          ctx.rotate(Math.PI / 3);
          ctx.beginPath();
          ctx.moveTo(-arm, 0);
          ctx.lineTo(arm, 0);
          ctx.stroke();
        }
        ctx.restore();
      }

      return c;
    });
  }

  private createFlake(initialSpread: boolean): SnowFlake {
    const roll = Math.random();
    const layer: 0 | 1 | 2 = roll < 0.48 ? 0 : roll < 0.86 ? 1 : 2;

    let radius: number;
    let baseVy: number;
    let driftAmp: number;
    let driftFreq: number;
    let alpha: number;
    let spriteIdx: number;

    if (layer === 0) {
      radius = rand(1.1, 2.0);
      baseVy = rand(15, 26);
      driftAmp = rand(6, 14);
      driftFreq = rand(0.45, 0.9);
      alpha = rand(0.24, 0.44);
      spriteIdx = 0;
    } else if (layer === 1) {
      radius = rand(2.0, 3.4);
      baseVy = rand(28, 46);
      driftAmp = rand(10, 22);
      driftFreq = rand(0.55, 1.15);
      alpha = rand(0.48, 0.76);
      spriteIdx = Math.random() < 0.35 ? 2 : 1;
    } else {
      radius = rand(3.8, 6.2);
      baseVy = rand(44, 68);
      driftAmp = rand(14, 28);
      driftFreq = rand(0.4, 0.85);
      alpha = rand(0.52, 0.82);
      spriteIdx = 3;
    }

    const w = Math.max(this.width, window.innerWidth || 1280);
    const h = Math.max(this.height, window.innerHeight || 800);

    return {
      x: rand(-24, w + 24),
      y: initialSpread ? rand(-20, h + 20) : rand(-48, -8),
      vx: rand(-4, 4),
      vy: baseVy,
      radius,
      baseVy,
      driftAmp,
      driftFreq,
      phase: rand(0, Math.PI * 2),
      layer,
      spriteIdx,
      alpha,
      settleable: layer >= 1 || Math.random() < 0.35,
    };
  }

  private targetFlakeCount() {
    const area = this.width * this.height;
    const isMobile = this.width < 640;
    const base = Math.round(area / (isMobile ? 11500 : 12800));
    return clamp(base, isMobile ? 38 : 68, isMobile ? 64 : 118);
  }

  private syncFlakePool() {
    const target = this.targetFlakeCount();
    while (this.flakes.length < target) {
      this.flakes.push(this.createFlake(true));
    }
    if (this.flakes.length > target) {
      this.flakes.length = target;
    }
  }

  public attachDom() {
    const snowCanvas =
      document.querySelector<HTMLCanvasElement>("[data-snow-canvas]");
    const capCanvas =
      document.querySelector<HTMLCanvasElement>("[data-header-snow]");
    const headerEl = document.querySelector<HTMLElement>("header");

    if (snowCanvas && snowCanvas !== this.snowCanvas) {
      this.snowCanvas = snowCanvas;
      this.snowCtx = snowCanvas.getContext("2d", { alpha: true });
    }

    if (capCanvas && capCanvas !== this.capCanvas) {
      this.capCanvas = capCanvas;
      this.capCtx = capCanvas.getContext("2d", { alpha: true });
      this.capCacheDirty = true;
    }

    if (headerEl && headerEl !== this.headerEl) {
      this.resizeObserver?.disconnect();
      this.headerEl = headerEl;
      this.glassEl = headerEl.querySelector<HTMLElement>(".glass");
      if ("ResizeObserver" in window) {
        this.resizeObserver = new ResizeObserver(() => {
          this.measureHeader();
          this.resizeCapCanvas();
          this.renderSnowCap();
        });
        this.resizeObserver.observe(headerEl);
      }
    } else if (this.headerEl && !this.glassEl?.isConnected) {
      this.glassEl = this.headerEl.querySelector<HTMLElement>(".glass");
    }

    this.resizeViewport();
    this.measureHeader();
    this.resizeCapCanvas();
    this.syncFlakePool();
    this.renderSnowCap();

    if (!this.reducedMotion && !document.hidden) {
      this.start();
    } else {
      this.stop();
      if (this.snowCtx) {
        this.snowCtx.clearRect(0, 0, this.width, this.height);
      }
    }
  }

  private resizeViewport() {
    this.dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    this.width = window.innerWidth;
    this.height = window.innerHeight;

    if (this.snowCanvas && this.snowCtx) {
      this.snowCanvas.width = Math.round(this.width * this.dpr);
      this.snowCanvas.height = Math.round(this.height * this.dpr);
      this.snowCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }
  }

  private measureHeader() {
    if (!this.headerEl) return;
    const rect = this.headerEl.getBoundingClientRect();
    this.headerRect = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
    this.syncGlassTransform();
  }

  /**
   * Lock the snow cap canvas 1:1 onto the live elastically transformed .glass pill
   * so hovering/dragging the navbar never detaches the snow from the glass rim.
   */
  private syncGlassTransform() {
    if (!this.headerEl || !this.capCanvas) return;
    if (!this.glassEl || !this.glassEl.isConnected) {
      this.glassEl = this.headerEl.querySelector<HTMLElement>(".glass");
    }
    const headerRect = this.headerEl.getBoundingClientRect();
    this.headerRect = {
      left: headerRect.left,
      top: headerRect.top,
      width: headerRect.width,
      height: headerRect.height,
    };

    if (!this.glassEl) {
      this.glassRect = { ...this.headerRect };
      return;
    }

    const gRect = this.glassEl.getBoundingClientRect();
    if (gRect.width < 40 || headerRect.width < 40) {
      this.glassRect = { ...this.headerRect };
      return;
    }

    this.glassRect = {
      left: gRect.left,
      top: gRect.top,
      width: gRect.width,
      height: gRect.height,
    };

    const dx = gRect.left - headerRect.left;
    const dy = gRect.top - headerRect.top;
    const sx = gRect.width / headerRect.width;

    const nearRest =
      Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05 && Math.abs(sx - 1) < 0.0005;
    const nextTransform = nearRest
      ? ""
      : `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scaleX(${sx.toFixed(4)})`;

    if (nextTransform !== this.lastCapTransform) {
      this.lastCapTransform = nextTransform;
      this.capCanvas.style.transform = nextTransform;
    }
  }

  private resizeCapCanvas() {
    if (!this.capCanvas || !this.capCtx || !this.headerEl) return;
    const width = Math.max(1, Math.round(this.headerRect.width));
    if (width === this.capWidth && this.capCanvas.width === Math.round(width * this.dpr)) {
      return;
    }
    this.capWidth = width;
    this.capCanvas.width = Math.round(width * this.dpr);
    this.capCanvas.height = Math.round(CAP_CANVAS_HEIGHT * this.dpr);
    this.capCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    if (!this.capCacheCanvas) {
      this.capCacheCanvas = document.createElement("canvas");
      this.capCacheCtx = this.capCacheCanvas.getContext("2d", { alpha: true });
    }
    this.capCacheCanvas.width = this.capCanvas.width;
    this.capCacheCanvas.height = this.capCanvas.height;
    this.capCacheCtx?.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.capCacheDirty = true;
  }

  /**
   * Exact vertical offset of the pill's top surface at local x in [0, w].
   * Flat along [R, w - R], circular arc with radius R=28 at both ends.
   */
  private pillSurfaceY(x: number, w: number): number {
    const r = Math.min(PILL_RADIUS, w * 0.45);
    let dx = 0;
    if (x < r) {
      dx = r - x;
    } else if (x > w - r) {
      dx = x - (w - r);
    } else {
      return CAP_TOP_OFFSET;
    }
    const clamped = Math.min(dx, r);
    return CAP_TOP_OFFSET + (r - Math.sqrt(Math.max(0, r * r - clamped * clamped)));
  }

  /**
   * Snow clings naturally across the flat top and rounds smoothly over the 28px
   * corners without pinching into an overly thin hairline near the shoulders.
   */
  private edgeTaper(x: number, w: number): number {
    const r = Math.min(PILL_RADIUS, w * 0.45);
    const fadeSpan = r + 2; // stay full right up to the corner arc
    const endInset = Math.max(7, r * 0.24);
    const distFromEdge = Math.min(x, w - x);
    if (distFromEdge <= endInset) return 0;
    if (distFromEdge >= fadeSpan) return 1;
    const t = (distFromEdge - endInset) / (fadeSpan - endInset);
    // Fuller rounded shoulder curve so ends look soft and substantial
    return Math.pow(Math.sin((t * Math.PI) / 2), 0.72);
  }

  private depositSnow(localX: number, amount: number) {
    if (this.capWidth <= 1) return;
    const u = clamp(localX / this.capWidth, 0, 1);
    const centerBin = u * SNOW_BINS;
    const spread = 3.2;
    const minBin = Math.max(0, Math.floor(centerBin - spread * 2));
    const maxBin = Math.min(SNOW_BINS, Math.ceil(centerBin + spread * 2));

    for (let i = minBin; i <= maxBin; i++) {
      const dist = i - centerBin;
      const weight = Math.exp(-(dist * dist) / (2 * spread * spread));
      const next = this.heights[i] + amount * weight;
      if (next > this.heights[i]) {
        this.heights[i] = Math.min(this.maxHeights[i], next);
      }
    }
    this.relaxSnow(minBin, maxBin, 0.16);
    this.capCacheDirty = true;
  }

  private brushSnow(localX: number, speed: number) {
    if (this.capWidth <= 1) return;
    const u = clamp(localX / this.capWidth, 0, 1);
    const centerBin = u * SNOW_BINS;
    const spread = 5.5;
    const minBin = Math.max(0, Math.floor(centerBin - spread * 2));
    const maxBin = Math.min(SNOW_BINS, Math.ceil(centerBin + spread * 2));
    const strength = clamp(speed / 520, 0.14, 0.55);
    let disturbed = 0;

    for (let i = minBin; i <= maxBin; i++) {
      const dist = i - centerBin;
      const weight = Math.exp(-(dist * dist) / (2 * spread * spread));
      const floorH = this.maxHeights[i] * 0.28;
      const delta = (this.heights[i] - floorH) * strength * weight * 0.32;
      if (delta > 0.02) {
        this.heights[i] -= delta;
        disturbed += delta;
      }
    }

    if (disturbed > 0.08) {
      this.relaxSnow(minBin, maxBin, 0.22);
      this.capCacheDirty = true;
      const surfaceY = this.pillSurfaceY(localX, this.capWidth);
      const count = Math.min(4, Math.ceil(disturbed * 1.4));
      for (let k = 0; k < count; k++) {
        this.spawnPuff(
          localX + rand(-10, 10),
          surfaceY - rand(2, 6),
          this.pointer.vx * 0.08 + rand(-24, 24),
          rand(-42, -16),
        );
      }
    }
  }

  private relaxSnow(from: number, to: number, factor: number) {
    const start = Math.max(1, from - 2);
    const end = Math.min(SNOW_BINS - 1, to + 2);
    for (let i = start; i <= end; i++) {
      const avg = (this.heights[i - 1] + this.heights[i + 1]) * 0.5;
      this.heights[i] += (avg - this.heights[i]) * factor;
    }
  }

  private spawnPuff(x: number, y: number, vx: number, vy: number) {
    if (this.puffs.length >= 42) return;
    this.puffs.push({
      x,
      y,
      vx,
      vy,
      radius: rand(1.1, 2.5),
      alpha: rand(0.45, 0.85),
      life: 0,
      maxLife: rand(0.45, 0.95),
    });
  }

  private bindGlobalEvents() {
    window.addEventListener(
      "resize",
      () => {
        this.resizeViewport();
        this.measureHeader();
        this.resizeCapCanvas();
        this.syncFlakePool();
        this.renderSnowCap();
      },
      { passive: true },
    );

    window.addEventListener(
      "scroll",
      () => {
        const y = window.scrollY;
        const dy = y - this.lastScrollY;
        this.lastScrollY = y;
        this.scrollVelocity = clamp(this.scrollVelocity + dy * 0.45, -180, 180);
        this.measureHeader();
      },
      { passive: true },
    );

    if (this.pointer.fine) {
      let lastPointerX = 0;
      let lastPointerY = 0;
      let lastPointerT = 0;

      window.addEventListener(
        "pointermove",
        (e: PointerEvent) => {
          if (e.pointerType === "touch") return;
          const now = performance.now();
          const dt = Math.max(8, now - lastPointerT) / 1000;
          const vx = clamp((e.clientX - lastPointerX) / dt, -900, 900);
          const vy = clamp((e.clientY - lastPointerY) / dt, -900, 900);

          this.pointer.x = e.clientX;
          this.pointer.y = e.clientY;
          this.pointer.vx = this.pointer.vx * 0.55 + vx * 0.45;
          this.pointer.vy = this.pointer.vy * 0.55 + vy * 0.45;
          this.pointer.active = true;

          lastPointerX = e.clientX;
          lastPointerY = e.clientY;
          lastPointerT = now;

          // Gently brush navbar snow crest when pointer passes over top rim
          if (!this.reducedMotion && this.glassRect.width > 0) {
            const localX = e.clientX - this.glassRect.left;
            const dyFromTop = e.clientY - this.glassRect.top;
            if (
              localX >= 8 &&
              localX <= this.glassRect.width - 8 &&
              dyFromTop >= -12 &&
              dyFromTop <= 10
            ) {
              const speed = Math.hypot(this.pointer.vx, this.pointer.vy);
              if (speed > 50) {
                this.brushSnow(localX, speed);
              }
            }
          }
        },
        { passive: true },
      );

      const clearPointer = () => {
        this.pointer.active = false;
        this.pointer.vx = 0;
        this.pointer.vy = 0;
      };
      window.addEventListener("pointerleave", clearPointer, { passive: true });
      window.addEventListener("blur", clearPointer, { passive: true });
    }

    window.addEventListener("openahu:theme-change", (event) => {
      const detail = (event as CustomEvent<{ theme?: string }>).detail;
      const nextDark =
        detail?.theme !== undefined
          ? detail.theme === "dark"
          : document.documentElement.classList.contains("dark");
      if (nextDark !== this.isDark) {
        this.isDark = nextDark;
        this.buildSprites();
        this.capCacheDirty = true;
        this.renderSnowCap();
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.stop();
      } else if (!this.reducedMotion) {
        this.measureHeader();
        this.start();
      }
    });

    this.motionQuery.addEventListener("change", (event) => {
      this.reducedMotion = event.matches;
      if (this.reducedMotion) {
        this.stop();
        if (this.snowCtx) {
          this.snowCtx.clearRect(0, 0, this.width, this.height);
        }
        this.renderSnowCap();
      } else if (!document.hidden) {
        this.start();
      }
    });

    document.addEventListener("astro:after-swap", () => {
      this.isDark = document.documentElement.classList.contains("dark");
      this.attachDom();
    });

    document.addEventListener("astro:page-load", () => {
      this.measureHeader();
      this.resizeCapCanvas();
      this.capCacheDirty = true;
      this.renderSnowCap();
    });
  }

  private start() {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  private stop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private tick = (now: number) => {
    if (!this.running) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;
    this.elapsed += dt;

    this.syncGlassTransform();
    this.updateFlakes(dt);
    this.updatePuffs(dt);
    this.renderFlakes();
    this.renderSnowCap();

    this.rafId = requestAnimationFrame(this.tick);
  };

  private updateFlakes(dt: number) {
    const t = this.elapsed;
    // Cohesive organic ambient breeze
    const ambientWind =
      Math.sin(t * 0.24) * 14 +
      Math.sin(t * 0.59 + 1.2) * 6.5 +
      Math.cos(t * 0.13) * 4;

    const damping = Math.exp(-dt * 2.8);
    const activeRect =
      this.glassRect.width > 40 ? this.glassRect : this.headerRect;
    const hasHeader = activeRect.width > 40 && activeRect.top >= -10;
    const headerLeft = activeRect.left;
    const headerRight = headerLeft + activeRect.width;
    const headerTop = activeRect.top;

    // Decay pointer & scroll inertia smoothly
    this.pointer.vx *= Math.exp(-dt * 6);
    this.pointer.vy *= Math.exp(-dt * 6);
    const scrollKick = this.scrollVelocity;
    this.scrollVelocity *= Math.exp(-dt * 8);

    const repulseRadius = 138;
    const repulseRadiusSq = repulseRadius * repulseRadius;

    for (let i = 0; i < this.flakes.length; i++) {
      const f = this.flakes[i];
      const depthScale = f.layer === 0 ? 0.55 : f.layer === 1 ? 1 : 1.35;

      // Target horizontal sway + breeze
      const targetVx =
        ambientWind * depthScale +
        Math.sin(t * f.driftFreq + f.phase) * f.driftAmp;
      const targetVy = f.baseVy;

      // Smoothly relax toward natural air-dragged terminal velocity
      f.vx = targetVx + (f.vx - targetVx) * damping;
      f.vy = targetVy + (f.vy - targetVy) * damping;

      // Antigravity pointer interaction: gentle buoyant lift + air cushion parting
      if (this.pointer.active) {
        const dx = f.x - this.pointer.x;
        const dy = f.y - this.pointer.y;
        const distSq = dx * dx + dy * dy;
        if (distSq < repulseRadiusSq && distSq > 1) {
          const dist = Math.sqrt(distSq);
          const falloff = (1 - dist / repulseRadius) ** 2;
          const nx = dx / dist;
          const ny = dy / dist;
          const influence = falloff * (f.layer === 0 ? 0.4 : f.layer === 1 ? 0.9 : 1.25);

          // Soft outward air cushion + weightless antigravity upward float + pointer wake
          f.vx += (nx * 165 + this.pointer.vx * 0.24) * influence * dt;
          f.vy += (ny * 130 - 95 + this.pointer.vy * 0.16) * influence * dt;
        }
      }

      // Subtle vertical scroll parallax
      const scrollParallax = -scrollKick * (f.layer === 0 ? 0.04 : f.layer === 1 ? 0.11 : 0.2);

      f.x += f.vx * dt;
      f.y += (f.vy + scrollParallax) * dt;

      // Check realistic landing on the Liquid Glass navbar top edge
      if (
        hasHeader &&
        f.settleable &&
        f.vy > 0 &&
        f.x >= headerLeft + 8 &&
        f.x <= headerRight - 8 &&
        f.y >= headerTop - 14 &&
        f.y <= headerTop + 14
      ) {
        const localX = f.x - headerLeft;
        const surfaceY = this.pillSurfaceY(localX, activeRect.width);
        const taper = this.edgeTaper(localX, activeRect.width);
        const bin = clamp(
          Math.round((localX / activeRect.width) * SNOW_BINS),
          0,
          SNOW_BINS,
        );
        const crestViewportY =
          headerTop + (surfaceY - CAP_TOP_OFFSET) - this.heights[bin] * taper;

        if (f.y >= crestViewportY - 1 && taper > 0.12) {
          // Deposit subtle snow mass onto the glass navbar & spawn tiny crystal puff
          this.depositSnow(localX, f.layer === 2 ? 0.18 : 0.1);
          if (f.layer === 2 && Math.random() < 0.45) {
            this.spawnPuff(
              localX,
              surfaceY - this.heights[bin] * taper,
              rand(-14, 14),
              rand(-22, -8),
            );
          }
          // Recycle flake smoothly above viewport
          const fresh = this.createFlake(false);
          this.flakes[i] = fresh;
          continue;
        }
      }

      // Wrap horizontally & respawn at top
      if (f.x < -30) f.x = this.width + 26;
      else if (f.x > this.width + 30) f.x = -26;

      if (f.y > this.height + 32) {
        this.flakes[i] = this.createFlake(false);
      } else if (f.y < -64) {
        f.y = this.height + 16;
      }
    }
  }

  private updatePuffs(dt: number) {
    if (this.puffs.length === 0) return;
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const p = this.puffs[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.puffs.splice(i, 1);
        continue;
      }
      // Antigravity buoyant drag on brushed powder
      p.vx *= Math.exp(-dt * 2.4);
      p.vy += 18 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  private renderFlakes() {
    const ctx = this.snowCtx;
    if (!ctx) return;
    ctx.clearRect(0, 0, this.width, this.height);

    for (let i = 0; i < this.flakes.length; i++) {
      const f = this.flakes[i];
      const sprite = this.sprites[f.spriteIdx];
      if (!sprite) continue;
      const drawSize = f.radius * 3.1;
      const half = drawSize * 0.5;

      // Soft top fade-in so flakes materialize naturally from the upper edge
      const topFade = f.y < 24 ? clamp((f.y + 18) / 42, 0, 1) : 1;
      ctx.globalAlpha = f.alpha * topFade;
      ctx.drawImage(sprite, f.x - half, f.y - half, drawSize, drawSize);
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Re-renders the static snowdrift body, volumetric shading, tactile grain,
   * and top specular highlight onto an offscreen cache canvas. Only runs when
   * snow actually deposits, brushes, resizes, or switches theme.
   */
  private rebuildCapCache() {
    const ctx = this.capCacheCtx;
    const w = this.capWidth;
    if (!ctx || w <= 2) return;

    ctx.clearRect(0, 0, w, CAP_CANVAS_HEIGHT);

    const topPts: Array<{ x: number; y: number }> = [];
    const botPts: Array<{ x: number; y: number }> = [];

    const r = Math.min(PILL_RADIUS, w * 0.45);
    const startX = Math.max(7, r * 0.24);
    const endX = w - startX;
    const samples = 140;

    for (let s = 0; s <= samples; s++) {
      const x = startX + (endX - startX) * (s / samples);
      const u = x / w;
      const binF = u * SNOW_BINS;
      const b0 = clamp(Math.floor(binF), 0, SNOW_BINS);
      const b1 = clamp(b0 + 1, 0, SNOW_BINS);
      const frac = binF - b0;

      const hVal = this.heights[b0] * (1 - frac) + this.heights[b1] * frac;
      const roughVal =
        this.roughness[b0] * (1 - frac) + this.roughness[b1] * frac;
      const overVal = this.overhang[b0] * (1 - frac) + this.overhang[b1] * frac;
      const taper = this.edgeTaper(x, w);
      const surfaceY = this.pillSurfaceY(x, w);

      const crestHeight = Math.max(0, hVal + roughVal * 0.85) * taper;
      const crestY = surfaceY - crestHeight;
      const lipY = surfaceY + overVal * Math.pow(taper, 0.88);

      topPts.push({ x, y: crestY });
      botPts.push({ x, y: lipY });
    }

    const traceSnowSilhouette = () => {
      ctx.beginPath();
      ctx.moveTo(topPts[0].x, topPts[0].y);

      for (let i = 1; i < topPts.length - 1; i++) {
        const mx = (topPts[i].x + topPts[i + 1].x) * 0.5;
        const my = (topPts[i].y + topPts[i + 1].y) * 0.5;
        ctx.quadraticCurveTo(topPts[i].x, topPts[i].y, mx, my);
      }
      const lastTop = topPts[topPts.length - 1];
      ctx.lineTo(lastTop.x, lastTop.y);

      const lastBot = botPts[botPts.length - 1];
      ctx.lineTo(lastBot.x, lastBot.y);

      for (let i = botPts.length - 2; i >= 1; i--) {
        const mx = (botPts[i].x + botPts[i - 1].x) * 0.5;
        const my = (botPts[i].y + botPts[i - 1].y) * 0.5;
        ctx.quadraticCurveTo(botPts[i].x, botPts[i].y, mx, my);
      }
      ctx.lineTo(botPts[0].x, botPts[0].y);
      ctx.closePath();
    };

    // Pass 1: Contact shadow & volumetric snow body fill
    ctx.save();
    traceSnowSilhouette();
    ctx.shadowColor = this.isDark
      ? "rgba(6, 14, 28, 0.5)"
      : "rgba(30, 58, 95, 0.24)";
    ctx.shadowBlur = this.isDark ? 6 : 8;
    ctx.shadowOffsetY = 2.4;

    const bodyGrad = ctx.createLinearGradient(0, 4, 0, CAP_TOP_OFFSET + 5);
    if (this.isDark) {
      bodyGrad.addColorStop(0, "rgba(255, 255, 255, 0.98)");
      bodyGrad.addColorStop(0.5, "rgba(235, 245, 255, 0.95)");
      bodyGrad.addColorStop(0.84, "rgba(198, 222, 248, 0.9)");
      bodyGrad.addColorStop(1, "rgba(176, 208, 242, 0.78)");
    } else {
      bodyGrad.addColorStop(0, "rgba(255, 255, 255, 0.99)");
      bodyGrad.addColorStop(0.5, "rgba(241, 247, 254, 0.97)");
      bodyGrad.addColorStop(0.84, "rgba(208, 224, 244, 0.95)");
      bodyGrad.addColorStop(1, "rgba(182, 206, 234, 0.9)");
    }
    ctx.fillStyle = bodyGrad;
    ctx.fill();
    ctx.restore();

    // Pass 2: Inner pillow shading + tactile powdery snow micro-grain
    ctx.save();
    traceSnowSilhouette();
    ctx.clip();

    const ridgeGrad = ctx.createLinearGradient(0, 8, 0, CAP_TOP_OFFSET + 4);
    if (this.isDark) {
      ridgeGrad.addColorStop(0, "rgba(255, 255, 255, 0.25)");
      ridgeGrad.addColorStop(0.55, "rgba(186, 218, 252, 0.08)");
      ridgeGrad.addColorStop(1, "rgba(130, 180, 240, 0.34)");
    } else {
      ridgeGrad.addColorStop(0, "rgba(255, 255, 255, 0.28)");
      ridgeGrad.addColorStop(0.55, "rgba(166, 196, 232, 0.14)");
      ridgeGrad.addColorStop(1, "rgba(126, 162, 206, 0.38)");
    }
    ctx.fillStyle = ridgeGrad;
    ctx.fillRect(0, 4, w, CAP_CANVAS_HEIGHT);

    for (let i = 0; i < this.grains.length; i++) {
      const gr = this.grains[i];
      const gx = gr.u * w;
      const taper = this.edgeTaper(gx, w);
      if (taper < 0.2) continue;
      const bin = clamp(Math.round(gr.u * SNOW_BINS), 0, SNOW_BINS);
      const surfaceY = this.pillSurfaceY(gx, w);
      const crestY = surfaceY - this.heights[bin] * taper;
      const lipY = surfaceY + this.overhang[bin] * Math.pow(taper, 0.88);
      const gy = crestY + (lipY - crestY) * gr.v;

      if (gr.bright) {
        ctx.fillStyle = `rgba(255, 255, 255, ${(gr.alpha * taper).toFixed(3)})`;
      } else {
        ctx.fillStyle = this.isDark
          ? `rgba(138, 178, 224, ${(gr.alpha * taper).toFixed(3)})`
          : `rgba(122, 158, 204, ${(gr.alpha * taper * 1.15).toFixed(3)})`;
      }
      ctx.beginPath();
      ctx.arc(gx, gy, gr.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Pass 3: Soft top rim highlight
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(topPts[0].x, topPts[0].y + 0.35);
    for (let i = 1; i < topPts.length - 1; i++) {
      const mx = (topPts[i].x + topPts[i + 1].x) * 0.5;
      const my = (topPts[i].y + topPts[i + 1].y) * 0.5 + 0.35;
      ctx.quadraticCurveTo(topPts[i].x, topPts[i].y + 0.35, mx, my);
    }
    const last = topPts[topPts.length - 1];
    ctx.lineTo(last.x, last.y + 0.35);
    ctx.strokeStyle = this.isDark
      ? "rgba(255, 255, 255, 0.92)"
      : "rgba(148, 178, 214, 0.62)";
    ctx.lineWidth = this.isDark ? 1.2 : 1.05;
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();

    this.capCacheDirty = false;
  }

  private renderSnowCap() {
    const ctx = this.capCtx;
    const w = this.capWidth;
    if (!ctx || w <= 2) return;

    if (this.capCacheDirty) {
      this.rebuildCapCache();
    }

    ctx.clearRect(0, 0, w, CAP_CANVAS_HEIGHT);

    // Blit cached static snow body + grain in a single fast drawImage call
    if (this.capCacheCanvas) {
      ctx.drawImage(this.capCacheCanvas, 0, 0, w, CAP_CANVAS_HEIGHT);
    }

    // Dynamic micro-crystalline frost sparkles (calm slow breathing, zero flashing)
    for (let i = 0; i < this.glints.length; i++) {
      const g = this.glints[i];
      const gx = g.u * w;
      const taper = this.edgeTaper(gx, w);
      if (taper < 0.35) continue;
      const bin = clamp(Math.round(g.u * SNOW_BINS), 0, SNOW_BINS);
      const surfaceY = this.pillSurfaceY(gx, w);
      const h = this.heights[bin] * taper;
      const gy = surfaceY - h * (1 - g.depth);
      const pulse = this.reducedMotion
        ? 0.42
        : 0.18 + 0.56 * (0.5 + 0.5 * Math.sin(this.elapsed * g.speed + g.phase));

      ctx.fillStyle = `rgba(255, 255, 255, ${pulse.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(gx, gy, g.size, 0, Math.PI * 2);
      ctx.fill();
    }

    // Dynamic brushed / impact snow powder motes rising gently off the snow cap
    if (this.puffs.length > 0) {
      const sprite = this.sprites[1];
      for (let i = 0; i < this.puffs.length; i++) {
        const p = this.puffs[i];
        const progress = p.life / p.maxLife;
        const fade = Math.sin(progress * Math.PI);
        const drawSize = p.radius * 3.2;
        ctx.globalAlpha = p.alpha * fade;
        if (sprite) {
          ctx.drawImage(
            sprite,
            p.x - drawSize * 0.5,
            p.y - drawSize * 0.5,
            drawSize,
            drawSize,
          );
        }
      }
      ctx.globalAlpha = 1;
    }
  }
}

const runtimeWindow = window as SnowRuntimeWindow;
if (!runtimeWindow.__openahuSnowController) {
  runtimeWindow.__openahuSnowController = new SnowController();
} else {
  runtimeWindow.__openahuSnowController.attachDom();
}
