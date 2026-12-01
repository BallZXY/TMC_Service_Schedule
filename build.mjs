import fs from "node:fs";
import path from "node:path";

const distDir = path.resolve("dist");
fs.mkdirSync(distDir, { recursive: true });

const staticFiles = [
  "index.html",
  "Service_Schedule_Interactive_v14.html",
  "styles.css",
  "data.js",
  "script.js",
  "logo.svg"
];

for (const file of staticFiles) {
  if (fs.existsSync(file)) {
    fs.copyFileSync(file, path.join(distDir, file));
  }
}

console.log("Built dist/ directory with static schedule files and logo.svg.");
