# lumenos-ui GPU performance budget (Mirror / Vivante GC600)

Hard constraints from measuring the real hardware. **Design the UI to these.**

## The GPU

Vivante **GC600** (etnaviv, OpenGL ES 2.0 only — no OpenCL/compute/Vulkan),
driven by Mesa 26.3.1. Single-plane **eLCDIF** display controller: there is **no
hardware overlay plane**, so the GC600 composites *everything* (ambient video +
every UI layer) each frame. UI effects compete with video for the same GPU.

## Measured ceiling (glmark2-es2, fullscreen 1080×1920, 2026-12-05)

| Scene | FPS | Frame time | Stresses |
|---|---|---|---|
| build | 63 | 16 ms | geometry / vertices |
| texture | 50 | 20 ms | texture bandwidth |
| bump | 42 | 24 ms | normal-map shaders |
| buffer | 37 | 27 ms | VBO upload |
| shading (phong) | 23 | 45 ms | per-pixel lighting |
| **desktop (blur+shadow)** | **12** | **85 ms** | **compositor blur ≈ "frosted glass"** |

**glmark2 Score: 36.** Budget for 30 fps = **≤33 ms/frame**; for 60 fps = ≤16 ms.

## Rules

**DO** (cheap — the fast column):
- Sparse luminous widgets (clock, weather, tide, icons) as alpha-blended textured quads on a **black base**.
- A simple **scrim gradient** for readability (one gradient quad).
- Ambient video as a single NV12 layer (proven 30 fps / 0 drops — a plain blit).
- Opaque or straight-alpha layers; static assets; pre-rendered glow baked into textures.

**DON'T** (busts the frame budget):
- Real-time **fullscreen backdrop blur / frosted glass** (the `desktop` scene is ~85 ms/frame → 12 fps).
- Heavy fragment shaders, large animated gaussian/shadow passes, per-frame full-screen post-processing.
- Many stacked translucent layers (each is another full-screen blend).

**Net:** video + a handful of translucent widgets on black = within budget. Add
live blur and it won't hold 30 fps. The design kit's aesthetic (glowing elements
on dark + a scrim) is already in the cheap column — keep it there.

See also: project memory `gpu-perf-envelope`, `gpu-video-onglass-proven`.
