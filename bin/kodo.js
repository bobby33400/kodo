#!/usr/bin/env node
// Starts kodo: in the source checkout (development, `npm link`) the TypeScript
// sources, in an installed package the compiled dist/.
//
// Linux often comes with a much older Node. That has to be able to read this
// file, so that it gets a sentence instead of a syntax error: no import, no
// newer syntax. The package.json next to it says that this is CommonJS.
var fs = require("fs");
var path = require("path");
var url = require("url");

/** the same as "engines" in package.json */
var OLDEST_NODE = [20, 3];

function stop(german, english) {
  console.error("✖ " + german + "\n  " + english);
  process.exit(1);
}

var here = process.versions.node;
var version = here.split(".").map(Number);
if (version[0] < OLDEST_NODE[0] || (version[0] === OLDEST_NODE[0] && version[1] < OLDEST_NODE[1])) {
  var oldest = OLDEST_NODE.join(".");
  stop(
    "KODO braucht Node ab Version " + oldest + ", hier läuft " + here + ". Neue Version: https://nodejs.org",
    "KODO needs Node " + oldest + " or newer, this is " + here + ".",
  );
}

var src = path.join(__dirname, "..", "src", "index.ts");
var dist = path.join(__dirname, "..", "dist", "index.js");
// Node runs TypeScript itself since 22.18 and 23.6
var useSource = fs.existsSync(src) && !!process.features.typescript;
if (!useSource && !fs.existsSync(dist)) {
  stop(
    "Aus dem Quellcode läuft KODO ab Node 22.18, hier läuft " + here + ". Mit älterem Node vorher einmal: npm run build",
    "From source, KODO needs Node 22.18 or newer, this is " + here + ". With an older one, run this once: npm run build",
  );
}
import(url.pathToFileURL(useSource ? src : dist).href);
