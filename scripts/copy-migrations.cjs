const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const src = path.join(root, "server", "migrations");
const dest = path.join(root, "dist-electron", "migrations");

function copyRecursive(from, to) {
  if (!fs.existsSync(from)) {
    console.warn("[copy-migrations] source missing:", from);
    return;
  }
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, name.name);
    const d = path.join(to, name.name);
    if (name.isDirectory()) {
      copyRecursive(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

copyRecursive(src, dest);
console.log("[copy-migrations] copied to", dest);
