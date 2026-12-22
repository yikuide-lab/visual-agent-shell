import sharp from "sharp";

// Visual Agent Shell 徽标：等距六边形「壳板」+ 板上 DAG 三节点（目标/对话/清单），
// 玻璃珠节点 + 发光走线 + 挤出侧棱，营造立体感；深色圆角底板带环境光晕。
const S = 1024;
const cx = 512, cy = 452, R = 330, k = 0.58, d = 56;

const pt = (deg) => {
  const r = ((deg - 90) * Math.PI) / 180;
  return [cx + R * Math.cos(r + Math.PI / 2), cy + R * Math.sin(r + Math.PI / 2) * k];
};
// pointy-top 六边形顶点：上、右上、右下、下、左下、左上
const top = pt(270), tr = pt(330), br = pt(30), bot = pt(90), bl = pt(150), tl = pt(210);
const hex = `M${top} L${tr} L${br} L${bot} L${bl} L${tl} Z`;
const faceL = `M${bot} L${bl} L${bl[0]},${bl[1] + d} L${bot[0]},${bot[1] + d} Z`;
const faceR = `M${br} L${bot} L${bot[0]},${bot[1] + d} L${br[0]},${br[1] + d} Z`;

// DAG 节点（落在板面等距投影内）
const nTop = [512, 372], nL = [386, 500], nR = [638, 500];

// 色调：圆角方底可保留；抬升板面与节点墨色，对齐壳层 accent（偏青但不过暗）。
// 前景符号用中深青 + 浅描边，避免 #05303f 在小尺寸发闷发黑。
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#173048"/>
      <stop offset="1" stop-color="#0c1828"/>
    </linearGradient>
    <radialGradient id="bgGlow" cx="0.5" cy="0.32" r="0.75">
      <stop offset="0" stop-color="#1d6b7a" stop-opacity="0.62"/>
      <stop offset="0.55" stop-color="#2dd4bf" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#2dd4bf" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="face" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1f5a72"/>
      <stop offset="1" stop-color="#123a50"/>
    </linearGradient>
    <linearGradient id="sideL" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#122a3e"/>
      <stop offset="1" stop-color="#0a1624"/>
    </linearGradient>
    <linearGradient id="sideR" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#16344c"/>
      <stop offset="1" stop-color="#0c1c2c"/>
    </linearGradient>
    <radialGradient id="bead" cx="0.38" cy="0.3" r="0.95">
      <stop offset="0" stop-color="#f0fffe"/>
      <stop offset="0.32" stop-color="#7ef0ef"/>
      <stop offset="0.7" stop-color="#2ecfc4"/>
      <stop offset="1" stop-color="#0f8a8a"/>
    </radialGradient>
    <filter id="glowL" x="-60%" y="-60%" width="220%" height="220%">
      <feGaussianBlur stdDeviation="18"/>
    </filter>
    <filter id="glowM" x="-60%" y="-60%" width="220%" height="220%">
      <feGaussianBlur stdDeviation="8"/>
    </filter>
    <filter id="soft" x="-60%" y="-60%" width="220%" height="220%">
      <feGaussianBlur stdDeviation="24"/>
    </filter>
    <clipPath id="faceClip"><path d="${hex}"/></clipPath>
  </defs>

  <!-- 底板（正方形 + 圆角） -->
  <rect x="32" y="32" width="960" height="960" rx="220" fill="url(#bg)"/>
  <rect x="32" y="32" width="960" height="960" rx="220" fill="url(#bgGlow)"/>
  <rect x="33.5" y="33.5" width="957" height="957" rx="218" fill="none" stroke="#5eead4" stroke-opacity="0.18" stroke-width="3"/>

  <!-- 投影 -->
  <ellipse cx="512" cy="${bot[1] + d + 48}" rx="270" ry="30" fill="#000" opacity="0.34" filter="url(#soft)"/>

  <!-- 挤出侧棱（壳板厚度） -->
  <path d="${faceL}" fill="url(#sideL)"/>
  <path d="${faceR}" fill="url(#sideR)"/>
  <path d="M${bl} L${bot} L${br}" fill="none" stroke="#5eead4" stroke-opacity="0.4" stroke-width="3"/>

  <!-- 板面：底层光晕 + 面体 + 主描边 + 内倒角 -->
  <path d="${hex}" fill="none" stroke="#5eead4" stroke-width="16" opacity="0.55" filter="url(#glowL)"/>
  <path d="${hex}" fill="url(#face)"/>
  <!-- 板面光照：左上柔光略加强，右下压暗减轻，避免整体发闷 -->
  <g clip-path="url(#faceClip)">
    <ellipse cx="${cx - 130}" cy="${cy - 140}" rx="330" ry="150" fill="#b8fff8" opacity="0.14" filter="url(#soft)"/>
    <ellipse cx="${cx + 150}" cy="${cy + 160}" rx="310" ry="130" fill="#061018" opacity="0.18" filter="url(#soft)"/>
  </g>
  <path d="${hex}" fill="none" stroke="#5eead4" stroke-width="10"/>
  <path d="M${top} L${tl} M${top} L${tr}" fill="none" stroke="#ccfbf1" stroke-opacity="0.45" stroke-width="4"/>
  <path d="${hex}" fill="none" stroke="#ffffff" stroke-opacity="0.1" stroke-width="3" transform="translate(0,4) scale(0.985) translate(${cx * 0.015},${cy * 0.015})"/>

  <!-- DAG 走线（光晕 + 芯线） -->
  <g stroke="#5eead4" stroke-width="9" stroke-linecap="round">
    <line x1="${nTop[0]}" y1="${nTop[1]}" x2="${nL[0]}" y2="${nL[1]}" opacity="0.5" filter="url(#glowM)"/>
    <line x1="${nTop[0]}" y1="${nTop[1]}" x2="${nR[0]}" y2="${nR[1]}" opacity="0.5" filter="url(#glowM)"/>
    <line x1="${nTop[0]}" y1="${nTop[1]}" x2="${nL[0]}" y2="${nL[1]}" opacity="0.98"/>
    <line x1="${nTop[0]}" y1="${nTop[1]}" x2="${nR[0]}" y2="${nR[1]}" opacity="0.98"/>
  </g>

  <!-- 玻璃珠节点 -->
  <g>
    <circle cx="${nTop[0]}" cy="${nTop[1]}" r="48" fill="#5eead4" opacity="0.55" filter="url(#glowM)"/>
    <circle cx="${nL[0]}" cy="${nL[1]}" r="48" fill="#5eead4" opacity="0.55" filter="url(#glowM)"/>
    <circle cx="${nR[0]}" cy="${nR[1]}" r="48" fill="#5eead4" opacity="0.55" filter="url(#glowM)"/>
    <circle cx="${nTop[0]}" cy="${nTop[1]}" r="46" fill="url(#bead)" stroke="#a7f3ef" stroke-width="5"/>
    <circle cx="${nL[0]}" cy="${nL[1]}" r="46" fill="url(#bead)" stroke="#a7f3ef" stroke-width="5"/>
    <circle cx="${nR[0]}" cy="${nR[1]}" r="46" fill="url(#bead)" stroke="#a7f3ef" stroke-width="5"/>
  </g>

  <!-- 节点符号：中深青 + 浅描边，小尺寸更清晰、不发黑 -->
  <g fill="none" stroke="#ecfeff" stroke-width="10" opacity="0.55">
    <circle cx="${nTop[0]}" cy="${nTop[1]}" r="17"/>
  </g>
  <g fill="none" stroke="#0f766e" stroke-width="7">
    <circle cx="${nTop[0]}" cy="${nTop[1]}" r="17"/>
  </g>
  <circle cx="${nTop[0]}" cy="${nTop[1]}" r="8" fill="#ecfeff" opacity="0.5"/>
  <circle cx="${nTop[0]}" cy="${nTop[1]}" r="6.5" fill="#0f766e"/>
  <g fill="#ecfeff" opacity="0.45">
    <circle cx="${nL[0] - 16}" cy="${nL[1]}" r="8.5"/>
    <circle cx="${nL[0]}" cy="${nL[1]}" r="8.5"/>
    <circle cx="${nL[0] + 16}" cy="${nL[1]}" r="8.5"/>
  </g>
  <g fill="#0f766e">
    <circle cx="${nL[0] - 16}" cy="${nL[1]}" r="7"/>
    <circle cx="${nL[0]}" cy="${nL[1]}" r="7"/>
    <circle cx="${nL[0] + 16}" cy="${nL[1]}" r="7"/>
  </g>
  <g stroke="#ecfeff" stroke-width="10" stroke-linecap="round" opacity="0.45">
    <line x1="${nR[0] - 15}" y1="${nR[1] - 11}" x2="${nR[0] + 15}" y2="${nR[1] - 11}"/>
    <line x1="${nR[0] - 15}" y1="${nR[1]}" x2="${nR[0] + 15}" y2="${nR[1]}"/>
    <line x1="${nR[0] - 15}" y1="${nR[1] + 11}" x2="${nR[0] + 15}" y2="${nR[1] + 11}"/>
  </g>
  <g stroke="#0f766e" stroke-width="7" stroke-linecap="round">
    <line x1="${nR[0] - 15}" y1="${nR[1] - 11}" x2="${nR[0] + 15}" y2="${nR[1] - 11}"/>
    <line x1="${nR[0] - 15}" y1="${nR[1]}" x2="${nR[0] + 15}" y2="${nR[1]}"/>
    <line x1="${nR[0] - 15}" y1="${nR[1] + 11}" x2="${nR[0] + 15}" y2="${nR[1] + 11}"/>
  </g>

  <!-- 壳板上的终端提示符（「Shell」身份线索） -->
  <text x="512" y="596" text-anchor="middle" font-family="DejaVu Sans Mono, monospace" font-weight="bold"
        font-size="54" fill="#5eead4" opacity="0.95" filter="url(#glowM)">&gt;_</text>
  <text x="512" y="596" text-anchor="middle" font-family="DejaVu Sans Mono, monospace" font-weight="bold"
        font-size="54" fill="#ecfeff">&gt;_</text>
</svg>`;

const buf = Buffer.from(svg);
const base = sharp(buf, { density: 72 });
await base.clone().png().toFile("assets/logo-source.png");
for (const size of [512, 256, 128, 64]) {
  await base.clone().resize(size, size, { kernel: "lanczos3" }).png().toFile(`build/icons/${size}x${size}.png`);
}
await base.clone().resize(256, 256, { kernel: "lanczos3" }).png().toFile("assets/logo.png");
console.log("rendered: assets/logo-source.png(1024) assets/logo.png(256) build/icons/{512,256,128,64}");
