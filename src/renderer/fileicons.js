'use strict';

// Icons for the file rows in the panes: one glyph per kind of file, picked from
// the name. Loaded before renderer.js (plain script, no modules) and used through
// `fileIcon(name)`, which returns the <svg> markup for a file called `name`.
//
// Each glyph is the inside of a 16x16 icon drawn with the strokes and fills of
// the wrapper below, so shapes inherit `currentColor` and a type's colour lives
// in styles.css as `--icon-<type>` on the matching `.icon-<type>` class.

const ICON_GLYPHS = {
  // Documents and text
  file: '<path d="M4 1.5h5.5L13 5v9.5H4z"/><path d="M9.5 1.5V5H13"/>',
  text: '<path d="M3 4.5h10M3 8h10M3 11.5h6.5"/>',
  doc: '<path d="M4 1.5h5.5L13 5v9.5H4z"/><path d="M9.5 1.5V5H13"/><path d="M5.8 7.6h5.4M5.8 10h5.4M5.8 12.4h3.2"/>',
  pdf:
    '<path d="M4 1.5h5.5L13 5v9.5H4z"/><path d="M9.5 1.5V5H13"/>' +
    '<rect x="5.8" y="9.2" width="5" height="3.2" rx=".6" fill="currentColor" stroke="none"/>',
  sheet: '<rect x="2.5" y="3" width="11" height="10" rx="1.2"/><path d="M2.5 6.4h11M2.5 9.7h11M6.2 3v10M9.8 3v10"/>',
  slides: '<rect x="2.2" y="2.8" width="11.6" height="8" rx="1.2"/><path d="M8 10.8v2.4M5.6 13.2h4.8"/>',
  book:
    '<path d="M8 4.4C6.9 3.2 5 2.7 2.8 3.1v8.6c2.2-.4 4.1.1 5.2 1.3 1.1-1.2 3-1.7 5.2-1.3V3.1C11 2.7 9.1 3.2 8 4.4z"/>' +
    '<path d="M8 4.4v8.6"/>',
  award: '<circle cx="8" cy="6.2" r="3.9"/><path d="M5.6 9.5 4.4 14.2 8 12.3l3.6 1.9-1.2-4.7"/>',

  // Code and configuration
  code: '<path d="M5.6 5 2.2 8l3.4 3M10.4 5l3.4 3-3.4 3M9.3 3.6 6.7 12.4"/>',
  markup: '<path d="M6 4.6 2.6 8 6 11.4M10 4.6 13.4 8 10 11.4"/>',
  shell: '<rect x="2" y="3" width="12" height="10" rx="1.4"/><path d="M4.9 6.7 6.8 8.5 4.9 10.3M8.6 10.5h2.8"/>',
  style: '<path d="M8 2.2c2.6 2.9 4 4.9 4 6.6a4 4 0 0 1-8 0c0-1.7 1.4-3.7 4-6.6z"/>',
  data:
    '<path d="M6.8 2.9c-1.1 0-1.1 1.4-1.1 2.5 0 1.3-.7 2.6-2 2.6 1.3 0 2 1.3 2 2.6 0 1.1 0 2.5 1.1 2.5"/>' +
    '<path d="M9.2 2.9c1.1 0 1.1 1.4 1.1 2.5 0 1.3.7 2.6 2 2.6-1.3 0-2 1.3-2 2.6 0 1.1 0 2.5-1.1 2.5"/>',
  config:
    '<path d="M2.5 5.6h11M2.5 10.4h11"/>' +
    '<circle cx="6" cy="5.6" r="1.7" fill="currentColor" stroke="none"/>' +
    '<circle cx="10" cy="10.4" r="1.7" fill="currentColor" stroke="none"/>',
  git:
    '<circle cx="4.9" cy="3.5" r="1.7"/><circle cx="4.9" cy="12.5" r="1.7"/><circle cx="11.1" cy="6.1" r="1.7"/>' +
    '<path d="M4.9 5.2v5.6"/><path d="M9.6 7.2C7.8 8 5.6 8.9 4.9 10.8"/>',
  db:
    '<ellipse cx="8" cy="4.3" rx="5.1" ry="2.1"/>' +
    '<path d="M2.9 4.3v7.4c0 1.2 2.3 2.1 5.1 2.1s5.1-.9 5.1-2.1V4.3"/>' +
    '<path d="M2.9 8c0 1.2 2.3 2.1 5.1 2.1s5.1-.9 5.1-2.1"/>',

  // Media
  image:
    '<rect x="2.2" y="3.2" width="11.6" height="9.6" rx="1.4"/><circle cx="5.9" cy="6.7" r="1.1"/>' +
    '<path d="M2.6 11.6 6.3 8.2l2.3 2.1 2.2-1.9 2.6 2.4"/>',
  vector: '<path d="M4 12 12 4"/><rect x="1.6" y="10.4" width="3.2" height="3.2" rx=".6"/><rect x="11.2" y="2.4" width="3.2" height="3.2" rx=".6"/>',
  audio:
    '<path d="M6.4 11.5V4.8l6.2-1.4v6.4"/>' +
    '<ellipse cx="4.7" cy="11.7" rx="1.8" ry="1.6" fill="currentColor" stroke="none"/>' +
    '<ellipse cx="10.9" cy="10.3" rx="1.8" ry="1.6" fill="currentColor" stroke="none"/>',
  video: '<rect x="1.8" y="3.4" width="12.4" height="9.2" rx="1.4"/><path d="M6.7 5.9 10.9 8 6.7 10.1z" fill="currentColor" stroke="none"/>',
  font: '<path d="M3.6 13 8 3.2 12.4 13M5.4 9.9h5.2"/>',

  // Bundles and binaries
  archive:
    '<rect x="2.6" y="2.6" width="10.8" height="10.8" rx="1.3"/><path d="M2.6 6.4h10.8M8 2.6v3.8"/>' +
    '<rect x="6.8" y="8.2" width="2.4" height="3" rx=".7"/>',
  package: '<path d="M8 2.2 13.8 5.2v5.9L8 14.1 2.2 11.1V5.2z"/><path d="M2.2 5.2 8 8.2l5.8-3M8 8.2v5.9"/>',
  binary:
    '<rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1.2"/>' +
    '<path d="M6.6 1.9v2.3M9.4 1.9v2.3M6.6 11.8v2.3M9.4 11.8v2.3M1.9 6.6h2.3M1.9 9.4h2.3M11.8 6.6h2.3M11.8 9.4h2.3"/>',
  disc: '<circle cx="8" cy="8" r="5.6"/><circle cx="8" cy="8" r="1.6"/>',
  key: '<circle cx="6" cy="6" r="3.1"/><path d="M8.2 8.2 13.4 13.4M10.2 10.2 11.5 8.9M11.8 11.8 13.1 10.5"/>',
};

// Extensions per type, lowercase and without the dot. An extension appears once:
// where two kinds share one (".ts" is TypeScript far more often than MPEG-TS,
// ".key" an SSL key more often than a Keynote deck), the likelier kind has it.
const ICON_EXTENSIONS = {
  code: 'js mjs cjs ts tsx jsx py pyw rb go rs c h cc cpp cxx hh hpp java kt kts swift php lua pl pm scala dart vue svelte ex exs erl hs clj cljs cljc m mm cs fs fsx vb groovy r jl nim zig tcl asm mk cmake gradle gyp',
  markup: 'html htm xhtml xml xsl xslt jsp erb hbs mustache ejs pug haml twig',
  shell: 'sh bash zsh fish ksh csh ps1 psm1 bat cmd',
  style: 'css scss sass less styl pcss',
  data: 'json json5 jsonc yaml yml toml ndjson geojson',
  config: 'ini cfg conf env properties plist desktop service reg lock',
  text: 'txt md markdown mdx rst adoc asciidoc org log nfo tex bib',
  doc: 'doc docx odt rtf pages abw wpd',
  pdf: 'pdf',
  sheet: 'xls xlsx xlsm ods csv tsv numbers',
  slides: 'ppt pptx pps ppsx odp',
  image: 'png jpg jpeg jfif gif bmp webp tif tiff ico avif heic heif jxl raw cr2 nef arw dng tga pbm ppm',
  vector: 'svg ai eps ps cdr sketch fig xd psd xcf kra afdesign afphoto',
  audio: 'mp3 wav flac ogg oga m4a aac opus wma aiff aif mid midi amr ape mka',
  video: 'mp4 mkv avi mov webm wmv flv m4v mpg mpeg mpe 3gp 3g2 ogv mts m2ts vob rm rmvb asf',
  archive: 'zip 7z rar tar gz bz2 xz zst tgz tbz tbz2 txz tzst lz lz4 lzma arj lha cab ace',
  package: 'deb rpm apk msi appimage dmg pkg snap flatpak flatpakref whl gem crx xpi nupkg aab ipa',
  binary: 'exe bin so dll dylib o a lib obj elf com wasm class jar pyc pyo pyd node ko',
  disc: 'iso img vhd vhdx vmdk qcow2 cue',
  font: 'ttf otf woff woff2 eot ttc pfb pfa fon bdf',
  key: 'pem key crt cer der pfx p12 asc gpg pgp sig kdbx keystore jks csr pub ppk',
  db: 'db sqlite sqlite3 sqlitedb mdb accdb sql dump dbf',
  book: 'epub mobi azw azw3 fb2 djvu cbz cbr lit',
};

// Whole names, for the files that carry their type in the name and not in an
// extension. Tried in order, before the extension, so ".gitignore" is a git file
// rather than one of the "*ignore" settings files.
const ICON_NAMES = [
  ['git', /^\.git[a-z]*$/],
  ['award', /^(licen[cs]e|copying|notice)(\..*)?$/],
  ['code', /^(makefile|gnumakefile|rakefile|gemfile|justfile|cmakelists\.txt)$/],
  ['package', /^(dockerfile|containerfile)(\..*)?$/],
  ['config', /^\.env($|\.)/],
  ['config', /^\.[a-z0-9_.-]*(rc|config|ignore)$/],
  ['text', /^(readme|changelog|authors|contributors|install|news|todo)$/],
];

const ICON_EXT_TYPE = new Map();
for (const [type, list] of Object.entries(ICON_EXTENSIONS)) {
  for (const ext of list.split(' ')) ICON_EXT_TYPE.set(ext, type);
}

// render() redraws every row on each cursor move, so the markup is memoised per
// name. Folders can hold a lot of files; the cache is dropped once it grows past
// a few listings' worth rather than following the panes around.
const ICON_CACHE = new Map();
const ICON_CACHE_MAX = 4000;

function fileType(name) {
  const lower = name.toLowerCase();
  for (const [type, re] of ICON_NAMES) if (re.test(lower)) return type;
  const dot = lower.lastIndexOf('.');
  // dot > 0 so that a dotfile with no other dot (".bashrc") has no extension
  if (dot > 0) {
    const type = ICON_EXT_TYPE.get(lower.slice(dot + 1));
    if (type) return type;
  }
  return 'file';
}

function fileIcon(name) {
  const key = name.toLowerCase();
  const cached = ICON_CACHE.get(key);
  if (cached) return cached;
  const type = fileType(name);
  const svg =
    `<svg class="icon icon-${type}" viewBox="0 0 16 16" fill="none" stroke="currentColor" ` +
    `stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">${ICON_GLYPHS[type]}</svg>`;
  if (ICON_CACHE.size >= ICON_CACHE_MAX) ICON_CACHE.clear();
  ICON_CACHE.set(key, svg);
  return svg;
}
