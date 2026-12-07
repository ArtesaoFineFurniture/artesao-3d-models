/**
 * The private page a client opens. It is not linked from the catalog.
 * model-viewer talks to Quick Look on iPhone (the USDZ) and to Scene Viewer
 * or WebXR on Android (the GLB).
 */

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function cleanName(name) {
  const cleaned = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Custom piece';
  return [...cleaned].slice(0, 140).join('');
}

export function renderSharePage({ name }) {
  const piece = cleanName(name);
  const safe = escapeHtml(piece);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="googlebot" content="noindex, nofollow">
  <title>${safe} · Artesão</title>
  <link rel="ar" href="model.usdz">
  <script type="module" src="https://ajax.googleapis.com/ajax/libs/model-viewer/4.3.1/model-viewer.min.js"></script>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;0,600;1,500&display=swap" rel="stylesheet">
  <style>
    :root {
      --ivory: #f3ead9;
      --muted: #cbbfaa;
      --brass: #c6a15b;
      --ink: #16110e;
      --stage: #241c17;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; min-height: 100%; }
    body {
      background: var(--ink);
      color: var(--ivory);
      font-family: "Cormorant Garamond", Georgia, "Times New Roman", serif;
      font-weight: 500;
    }
    header {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 16px;
      padding: 22px 6vw 18px;
      border-bottom: 1px solid rgba(198, 161, 91, 0.45);
    }
    .mark {
      margin: 0;
      font-size: 28px;
      letter-spacing: 0.22em;
      font-weight: 600;
    }
    .fine {
      margin: 4px 0 0;
      font-size: 11px;
      letter-spacing: 0.34em;
      text-transform: uppercase;
      color: var(--brass);
    }
    main {
      width: min(1100px, 100%);
      margin: 0 auto;
      padding: 28px 6vw 64px;
    }
    h1 {
      margin: 8px 0 0;
      font-size: clamp(40px, 6vw, 68px);
      font-weight: 500;
      line-height: 0.98;
      letter-spacing: -0.02em;
    }
    .where {
      margin: 12px 0 22px;
      color: var(--muted);
      font-style: italic;
      font-size: 22px;
    }
    .stage {
      position: relative;
      background: radial-gradient(ellipse at 50% 38%, #4a3b32 0%, var(--stage) 70%);
      min-height: 320px;
    }
    model-viewer {
      width: 100%;
      height: min(78vh, 820px);
      min-height: 420px;
      background: transparent;
      --poster-color: transparent;
      --progress-bar-color: var(--brass);
      --progress-bar-height: 2px;
      /* Our own button calls activateAR(). Hide the built-in one. */
      --ar-button-display: none;
    }
    .room {
      display: block;
      margin: 0 auto 18px;
      border: 0;
      background: var(--brass);
      color: var(--ink);
      min-height: 48px;
      padding: 0 28px;
      font: 600 18px/1 "Cormorant Garamond", Georgia, serif;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      cursor: pointer;
      white-space: nowrap;
    }
    .room:focus-visible { outline: 2px solid var(--ivory); outline-offset: 3px; }
    .hint {
      position: absolute;
      left: 0;
      right: 0;
      bottom: 16px;
      margin: 0;
      text-align: center;
      pointer-events: none;
      color: var(--muted);
      font-size: 13px;
      letter-spacing: 0.18em;
      text-transform: uppercase;
    }
    .quote { margin: 28px 0 0; }
    .quote a {
      color: var(--brass);
      font-size: 26px;
      letter-spacing: 0.04em;
      text-decoration: none;
      border-bottom: 1px solid var(--brass);
    }
    .quote a:hover, .quote a:focus-visible { color: var(--ivory); border-color: var(--ivory); }
    @media (max-width: 640px) {
      model-viewer { min-height: 68vh; height: 68vh; }
      .room { width: 100%; }
      .where { font-size: 18px; }
      .hint { letter-spacing: 0.08em; font-size: 11px; padding: 0 12px; }
    }
  </style>
</head>
<body>
  <header>
    <div>
      <p class="mark">ARTESÃO</p>
      <p class="fine">Fine Furniture</p>
    </div>
  </header>
  <main>
    <h1>${safe}</h1>
    <p class="where">Made to order in Wetaskiwin, Alberta</p>
    <button type="button" class="room" id="room">View in your room</button>
    <div class="stage">
      <model-viewer
        src="model.glb"
        ios-src="model.usdz"
        alt="3D model of ${safe}"
        camera-controls
        touch-action="pan-y"
        interaction-prompt="auto"
        camera-orbit="35deg 75deg auto"
        min-camera-orbit="auto 15deg auto"
        max-camera-orbit="auto 95deg auto"
        field-of-view="30deg"
        environment-image="neutral"
        exposure="1.15"
        shadow-intensity="1.1"
        shadow-softness="0.9"
        tone-mapping="neutral"
        ar
        ar-modes="scene-viewer webxr quick-look"
        ar-scale="fixed"
        ar-placement="floor"
        loading="eager"
        reveal="auto">
      </model-viewer>
      <p class="hint">Drag to turn · Pinch or scroll to zoom</p>
    </div>
    <p class="quote"><a href="https://artesao.ca/quote">Request a quote</a></p>
  </main>
  <script>
    document.getElementById('room').addEventListener('click', () => {
      const viewer = document.querySelector('model-viewer');
      if (viewer.canActivateAR) viewer.activateAR();
    });
  </script>
</body>
</html>
`;
}
