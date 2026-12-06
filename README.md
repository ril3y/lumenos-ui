# lumenos-ui

The on-mirror UI ("the face") for **LumenOS** — a native **Qt Quick / QML** client
that renders on the Mirror's Weston GL compositor through the i.MX8MM etnaviv
(GLES2) stack. Portrait **1080×1920**, mostly transparent: black pixels read as
the two-way mirror glass, luminous widgets float in the reflection.

This is a **separate repository** from the LumenOS OS image. The image pulls a
pinned, hashed `lumenos-ui` release in at build time (see *Image integration*).

## Why native (not web)

Chosen for **high performance** on a modest SoC (quad Cortex-A53, GC600 GLES2,
no NPU). Qt Quick renders via a GPU scene graph over our etnaviv EGL/GLES2, so
gradients / glass / scrim / scene fades are GPU-composited, and ambient video
goes QtMultimedia → GStreamer → Hantro NV12 decode → etnaviv with no CPU convert
(once the Mesa 26.3 NV12 path lands — see `../lumenos/docs/lumenos-video-gpu.md`).

## Design

Source of truth: `design/design-kit/` (from the product design kit).
- **Scenes:** Day (cool sea glass + white), Sunset (sand accent), Night
  (black-blue glass, muted text, amber tide line). 650 ms cross-fade.
- **Widgets:** clock (Manrope light, tight tracking), weather, SVG tide line,
  centered wordmark (hidden at night). Tokens live in `qml/Theme.qml`.
- **Transparency model:** base is black on the real mirror; scrim is a
  translucent top/bottom wash for readability over bright video.

## Layout

```
qml/            Main.qml (root) · Theme.qml (singleton tokens/scene) · Clock · WeatherBadge · TideLine · SceneBackground
src/main.cpp    QGuiApplication + QQmlApplicationEngine (alpha surface for transparency)
assets/logos/   LumenOS wordmarks (SVG)
packaging/      systemd unit (runs as the Weston Wayland client)
design/         the design kit (reference)
```

## Build (dev, on a host with Qt6 ≥ 6.5)

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
./build/lumenos-ui          # on Wayland; QT_QPA_PLATFORM=wayland
```

For the Mirror this is **cross-compiled for arm64** against the image's Qt6
(aarch64), packaged, and shipped as a release artifact (below).

## Image integration (how the image pulls it in)

`lumenos-ui` builds in its own CI and publishes a **pinned, hashed release**
(tarball or `.deb`). The LumenOS image build fetches that exact version and
records the hash in its component manifest — matching the reproducible/hashed
model the image uses for the kernel and Mesa. Pin by tag + SHA256; never float.

## Inputs & gestures

Keyboard (arrows) and a horizontal drag work now for bench testing. On the
mirror there is **no touchscreen** — scene changes come from **hand gestures**
via a separate `lumenos-gesture` service (open-palm swipe left = next, right =
previous). Design in progress: `../lumenos/docs/lumenos-gesture-cv.md`.

## Status

Scaffold only. Renders the three scenes + clock/weather/tide + wordmark with
keyboard/drag scene switching. TODO: real weather binding, ambient video layer
(QtMultimedia), gesture-event IPC, Lucide icons, on-device typography tuning,
arm64 cross-build + release packaging.
