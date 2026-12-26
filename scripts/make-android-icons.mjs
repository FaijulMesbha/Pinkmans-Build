// Regenerate the Android launcher set from the SAME flat design source the
// desktop build uses (app/build/icon-flat.svg). Run from the app repo:
//   node scripts/make-android-icons.mjs
// (sibling of make-icons.mjs; committed outputs, rerun on design change).
// Legacy mipmap PNGs (all densities) + an adaptive icon (background layer =
// the squircle base color, foreground = the mark with safe-zone padding).
import { Resvg } from "@resvg/resvg-js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const appRoot = process.cwd();
const svg = readFileSync(path.join(appRoot, "build", "icon-flat.svg"), "utf8");
const androidRes = path.join(appRoot, "..", "mobile", "android", "app", "src", "main", "res");

const render = (size) => new Resvg(svg, { fitTo: { mode: "width", value: size } }).render(size, size).asPng();

// Legacy mipmaps (launcher + the round variants reuse the same art).
const DENSITIES = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
for (const [dpi, size] of Object.entries(DENSITIES)) {
	mkdirSync(path.join(androidRes, `mipmap-${dpi}`), { recursive: true });
	writeFileSync(path.join(androidRes, `mipmap-${dpi}`, "ic_launcher.png"), render(size));
	writeFileSync(path.join(androidRes, `mipmap-${dpi}`, "ic_launcher_round.png"), render(size));
}

// Adaptive icon: background = solid squircle base; foreground = the mark
// inset to the safe zone (66% of the 108dp canvas).
const bg = `<svg xmlns="http://www.w3.org/2000/svg" width="108" height="108"><rect width="108" height="108" fill="rgb(30,24,52)"/></svg>`;
const inset = (size) => {
	const inner = Math.round(size * 0.66);
	const offset = Math.round((size - inner) / 2);
	const png = new Resvg(svg, { fitTo: { mode: "width", value: inner } }).render(inner, inner).asPng();
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><image x="${offset}" y="${offset}" width="${inner}" height="${inner}" href="data:image/png;base64,${png.toString("base64")}"/></svg>`;
};
mkdirSync(path.join(androidRes, "mipmap-anydpi-v26"), { recursive: true });
for (const dpi of Object.keys(DENSITIES)) {
	mkdirSync(path.join(androidRes, `mipmap-${dpi}`), { recursive: true });
	writeFileSync(path.join(androidRes, `mipmap-${dpi}`, "ic_launcher_foreground.png"), render(DENSITIES[dpi]));
}
writeFileSync(path.join(androidRes, "mipmap-anydpi-v26", "ic_launcher.xml"), `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
	<background android:drawable="@color/ic_launcher_background"/>
	<foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`);
writeFileSync(path.join(androidRes, "mipmap-anydpi-v26", "ic_launcher_round.xml"), `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
	<background android:drawable="@color/ic_launcher_background"/>
	<foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`);
mkdirSync(path.join(androidRes, "values"), { recursive: true });
const colorsPath = path.join(androidRes, "values", "ic_launcher_background.xml");
writeFileSync(colorsPath, `<?xml version="1.0" encoding="utf-8"?>
<resources>
	<color name="ic_launcher_background">#1E1834</color>
</resources>
`);
console.log("android launcher icons written to", androidRes);
