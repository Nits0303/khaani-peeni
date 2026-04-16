const fs = require("node:fs/promises");
const path = require("node:path");
const sharp = require("sharp");
const pngToIco = require("png-to-ico").default;

const ROOT = path.resolve(__dirname, "..");
const BUILD_DIR = path.join(ROOT, "build");
const SVG_PATH = path.join(BUILD_DIR, "icon.svg");
const PNG_PATH = path.join(BUILD_DIR, "icon.png");
const ICO_PATH = path.join(BUILD_DIR, "icon.ico");
const SIZES = [16, 32, 48, 64, 128, 256];

async function main() {
  const svg = await fs.readFile(SVG_PATH);
  await sharp(svg).resize(256, 256).png().toFile(PNG_PATH);

  const pngBuffers = await Promise.all(
    SIZES.map((size) => sharp(svg).resize(size, size).png().toBuffer())
  );
  const icoBuffer = await pngToIco(pngBuffers);
  await fs.writeFile(ICO_PATH, icoBuffer);
  process.stdout.write(`Generated ${path.relative(ROOT, PNG_PATH)} and ${path.relative(ROOT, ICO_PATH)}\n`);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
