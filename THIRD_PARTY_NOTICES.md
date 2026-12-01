# Third-party notices

opex itself is MIT-licensed (see `LICENSE`). It ships with, or downloads at build time, the
software below, each under its own licence.

## Bundled programs

| Program | Where | Licence | Source |
|---|---|---|---|
| FFmpeg / ffprobe (jellyfin-ffmpeg) | Docker image | GPL-3.0-or-later | https://github.com/jellyfin/jellyfin-ffmpeg |
| FFmpeg / ffprobe | Windows installer | GPL-3.0-or-later | https://ffmpeg.org (build source and licence text are in the installer's `licenses` folder) |
| mpv | Windows installer (opex Player) | GPL-2.0-or-later | https://mpv.io (licence text in the installer's `licenses` folder) |
| Node.js | Windows installer, Linux tarball | MIT (plus bundled dependency licences) | https://nodejs.org |

These are separate programs that opex runs as child processes; their licences apply to them, not
to opex. Each package that includes them also includes their licence text.

## Fonts

| Font | Licence |
|---|---|
| Inter (via @fontsource-variable/inter) | SIL Open Font License 1.1 |
| JASSUB default subtitle font (default.woff2) | FreeType License (FTL), chosen from FTL OR GPL-2.0-or-later |

## Libraries with copyleft terms

- **jassub** (styled subtitles in the web app): LGPL-2.1-or-later (with MIT, ISC, Zlib and similar
  components). It is loaded as its own separate script file, which can be replaced.
- **sharp / libvips** (server image resizing): Apache-2.0 and LGPL-3.0-or-later, as prebuilt shared
  libraries loaded at runtime.

## npm packages in production builds (254)

| Package | Version | Licence |
|---|---|---|
| @dnd-kit/accessibility | 3.1.1 | MIT |
| @dnd-kit/core | 6.3.1 | MIT |
| @dnd-kit/sortable | 10.0.0 | MIT |
| @dnd-kit/utilities | 3.2.2 | MIT |
| @fastify/accept-negotiator | 2.1.2 | MIT |
| @fastify/ajv-compiler | 4.0.8 | MIT |
| @fastify/busboy | 3.2.6 | MIT |
| @fastify/cookie | 11.1.5 | MIT |
| @fastify/deepmerge | 3.2.4 | MIT |
| @fastify/error | 4.3.0 | MIT |
| @fastify/fast-json-stringify-compiler | 5.2.0 | MIT |
| @fastify/forwarded | 3.1.2 | MIT |
| @fastify/merge-json-schemas | 0.2.2 | MIT |
| @fastify/multipart | 9.4.0 | MIT |
| @fastify/proxy-addr | 5.1.3 | MIT |
| @fastify/rate-limit | 10.3.0 | MIT |
| @fastify/send | 4.2.1 | MIT |
| @fastify/static | 8.3.0 | MIT |
| @floating-ui/core | 1.8.0 | MIT |
| @floating-ui/dom | 1.8.0 | MIT |
| @floating-ui/react-dom | 2.1.9 | MIT |
| @floating-ui/utils | 0.2.12 | MIT |
| @fontsource-variable/inter | 5.3.0 | OFL-1.1 |
| @img/sharp-win32-x64 | 0.33.5 | Apache-2.0 AND LGPL-3.0-or-later |
| @isaacs/cliui | 9.0.0 | BlueOak-1.0.0 |
| @koromix/koffi-win32-x64 | 3.3.8 | MIT |
| @lukeed/ms | 2.0.2 | MIT |
| @node-rs/argon2 | 2.2.2 | MIT |
| @node-rs/argon2-win32-x64-msvc | 2.2.2 | MIT |
| @pinojs/redact | 0.4.0 | MIT |
| @radix-ui/number | 1.1.3 | MIT |
| @radix-ui/primitive | 1.2.0 | MIT |
| @radix-ui/react-arrow | 1.1.17 | MIT |
| @radix-ui/react-collection | 1.2.0 | MIT |
| @radix-ui/react-compose-refs | 1.1.5 | MIT |
| @radix-ui/react-context | 1.3.0 | MIT |
| @radix-ui/react-context-menu | 2.4.1 | MIT |
| @radix-ui/react-dialog | 1.3.1 | MIT |
| @radix-ui/react-direction | 1.2.0 | MIT |
| @radix-ui/react-dismissable-layer | 1.2.1 | MIT |
| @radix-ui/react-dropdown-menu | 2.2.1 | MIT |
| @radix-ui/react-focus-guards | 1.2.0 | MIT |
| @radix-ui/react-focus-scope | 1.3.1 | MIT |
| @radix-ui/react-id | 1.1.4 | MIT |
| @radix-ui/react-menu | 2.2.1 | MIT |
| @radix-ui/react-popover | 1.3.1 | MIT |
| @radix-ui/react-popper | 1.4.0 | MIT |
| @radix-ui/react-portal | 1.2.0 | MIT |
| @radix-ui/react-presence | 1.1.11 | MIT |
| @radix-ui/react-primitive | 2.2.0 | MIT |
| @radix-ui/react-roving-focus | 1.2.1 | MIT |
| @radix-ui/react-slider | 1.6.1 | MIT |
| @radix-ui/react-slot | 1.5.0 | MIT |
| @radix-ui/react-switch | 1.4.1 | MIT |
| @radix-ui/react-tabs | 1.2.1 | MIT |
| @radix-ui/react-toast | 1.3.1 | MIT |
| @radix-ui/react-tooltip | 1.4.1 | MIT |
| @radix-ui/react-use-callback-ref | 1.1.5 | MIT |
| @radix-ui/react-use-controllable-state | 1.3.0 | MIT |
| @radix-ui/react-use-effect-event | 0.0.5 | MIT |
| @radix-ui/react-use-is-hydrated | 0.1.3 | MIT |
| @radix-ui/react-use-layout-effect | 1.1.4 | MIT |
| @radix-ui/react-use-rect | 1.1.4 | MIT |
| @radix-ui/react-use-size | 1.1.5 | MIT |
| @radix-ui/react-visually-hidden | 1.2.13 | MIT |
| @radix-ui/rect | 1.1.3 | MIT |
| @tanstack/history | 1.162.5 | MIT |
| @tanstack/query-core | 5.108.4 | MIT |
| @tanstack/react-query | 5.108.4 | MIT |
| @tanstack/react-router | 1.170.46 | MIT |
| @tanstack/react-store | 0.11.4 | MIT |
| @tanstack/react-virtual | 3.14.28 | MIT |
| @tanstack/router-core | 1.171.39 | MIT |
| @tanstack/store | 0.11.3 | MIT |
| @tanstack/virtual-core | 3.19.13 | MIT |
| @types/better-sqlite3 | 7.6.13 | MIT |
| @types/node | 22.20.5 | MIT |
| @types/react | 19.3.1 | MIT |
| @types/react-dom | 19.3.0 | MIT |
| abslink | 1.3.1 | Apache-2.0 |
| abstract-logging | 2.0.1 | MIT |
| ajv | 8.20.0 | MIT |
| ajv-formats | 3.0.1 | MIT |
| ansi-regex | 5.0.1 | MIT |
| ansi-styles | 4.3.0 | MIT |
| aria-hidden | 1.2.6 | MIT |
| atomic-sleep | 1.0.0 | MIT |
| avvio | 9.3.1 | MIT |
| balanced-match | 4.0.4 | MIT |
| base64-js | 1.5.1 | MIT |
| better-sqlite3 | 11.10.0 | MIT |
| bindings | 1.5.0 | MIT |
| bl | 4.1.0 | MIT |
| blurhash | 2.0.5 | MIT |
| brace-expansion | 5.1.0 | MIT |
| buffer | 5.7.1 | MIT |
| camelcase | 5.3.1 | MIT |
| chokidar | 4.0.3 | MIT |
| chownr | 1.1.4 | ISC |
| cliui | 6.0.0 | ISC |
| clsx | 2.1.1 | MIT |
| color | 4.2.3 | MIT |
| color-convert | 2.0.1 | MIT |
| color-name | 1.1.4 | MIT |
| color-string | 1.9.1 | MIT |
| content-disposition | 0.5.4 | MIT |
| cookie | 2.0.2 | MIT |
| cookie-es | 3.1.1 | MIT |
| cross-spawn | 7.0.6 | MIT |
| csstype | 3.2.4 | MIT |
| decamelize | 1.2.0 | MIT |
| decompress-response | 6.0.0 | MIT |
| deep-extend | 0.6.0 | MIT |
| depd | 2.0.0 | MIT |
| dequal | 2.0.3 | MIT |
| detect-libc | 2.1.2 | Apache-2.0 |
| detect-node-es | 1.1.0 | MIT |
| dijkstrajs | 1.0.3 | MIT |
| drizzle-orm | 0.38.4 | Apache-2.0 |
| emoji-regex | 8.0.0 | MIT |
| end-of-stream | 1.4.5 | MIT |
| escape-html | 1.0.3 | MIT |
| expand-template | 2.0.3 | (MIT OR WTFPL) |
| fast-decode-uri-component | 1.0.1 | MIT |
| fast-deep-equal | 3.1.3 | MIT |
| fast-json-stringify | 7.3.10 | MIT |
| fast-querystring | 1.1.2 | MIT |
| fast-uri | 3.1.9 | BSD-3-Clause |
| fast-uri | 4.2.4 | BSD-3-Clause |
| fastify | 5.12.8 | MIT |
| fastify-plugin | 5.1.0 | MIT |
| fastify-plugin | 6.0.1 | MIT |
| fastq | 1.20.3 | ISC |
| file-uri-to-path | 1.0.0 | MIT |
| find-my-way | 9.10.2 | MIT |
| find-up | 4.1.0 | MIT |
| foreground-child | 3.3.1 | ISC |
| framer-motion | 11.18.2 | MIT |
| fs-constants | 1.0.0 | MIT |
| get-caller-file | 2.0.5 | ISC |
| get-nonce | 1.0.1 | MIT |
| github-from-package | 0.0.0 | MIT |
| glob | 11.1.0 | BlueOak-1.0.0 |
| hls.js | 1.7.4 | Apache-2.0 |
| http-errors | 2.0.1 | MIT |
| ieee754 | 1.2.1 | BSD-3-Clause |
| inherits | 2.0.4 | ISC |
| ini | 1.3.8 | ISC |
| ipaddr.js | 2.5.0 | MIT |
| is-arrayish | 0.3.4 | MIT |
| is-fullwidth-code-point | 3.0.0 | MIT |
| isbot | 5.2.4 | Unlicense |
| isexe | 2.0.0 | ISC |
| jackspeak | 4.2.3 | BlueOak-1.0.0 |
| jassub | 2.5.38 | LGPL-2.1-or-later AND (FTL OR GPL-2.0-or-later) AND MIT AND MIT-Modern-Variant AND ISC AND NTP AND Zlib AND BSL-1.0 |
| json-schema-ref-resolver | 3.0.1 | MIT |
| json-schema-traverse | 1.0.0 | MIT |
| koffi | 3.3.8 | MIT |
| lfa-ponyfill | 1.1.1 | MIT |
| light-my-request | 6.8.1 | BSD-3-Clause |
| locate-path | 5.0.0 | MIT |
| lru-cache | 11.5.3 | BlueOak-1.0.0 |
| lucide-react | 0.469.0 | ISC |
| mime | 3.0.0 | MIT |
| mimic-response | 3.1.0 | MIT |
| minimatch | 10.2.6 | BlueOak-1.0.0 |
| minimist | 1.2.8 | MIT |
| minipass | 7.1.3 | BlueOak-1.0.0 |
| mkdirp-classic | 0.5.3 | MIT |
| motion | 11.18.2 | MIT |
| motion-dom | 11.18.1 | MIT |
| motion-utils | 11.18.1 | MIT |
| napi-build-utils | 2.0.0 | MIT |
| node-abi | 3.104.0 | MIT |
| on-exit-leak-free | 2.1.2 | MIT |
| once | 1.4.0 | ISC |
| p-limit | 2.3.0 | MIT |
| p-locate | 4.1.0 | MIT |
| p-try | 2.2.0 | MIT |
| package-json-from-dist | 1.0.1 | BlueOak-1.0.0 |
| path-exists | 4.0.0 | MIT |
| path-key | 3.1.1 | MIT |
| path-scurry | 2.0.2 | BlueOak-1.0.0 |
| pino | 9.14.0 | MIT |
| pino-abstract-transport | 2.0.0 | MIT |
| pino-std-serializers | 7.1.0 | MIT |
| pngjs | 5.0.0 | MIT |
| prebuild-install | 7.1.3 | MIT |
| process-warning | 5.1.1 | MIT |
| pump | 3.0.4 | MIT |
| qrcode | 1.5.4 | MIT |
| quick-format-unescaped | 4.0.4 | MIT |
| rc | 1.2.8 | (BSD-2-Clause OR MIT OR Apache-2.0) |
| react | 19.3.1 | MIT |
| react-dom | 19.3.1 | MIT |
| react-remove-scroll | 2.7.2 | MIT |
| react-remove-scroll-bar | 2.3.8 | MIT |
| react-style-singleton | 2.2.3 | MIT |
| readable-stream | 3.6.2 | MIT |
| readdirp | 4.1.2 | MIT |
| real-require | 0.2.0 | MIT |
| require-directory | 2.1.1 | MIT |
| require-from-string | 2.0.2 | MIT |
| require-main-filename | 2.0.0 | ISC |
| ret | 0.5.1 | MIT |
| reusify | 1.1.0 | MIT |
| rfdc | 1.4.1 | MIT |
| rvfc-polyfill | 1.0.8 | GPL-3.0 (not shipped: replaced by an MIT shim at build time) |
| safe-buffer | 5.2.1 | MIT |
| safe-regex2 | 5.1.2 | MIT |
| safe-stable-stringify | 2.5.0 | MIT |
| scheduler | 0.28.0 | MIT |
| secure-json-parse | 4.1.1 | BSD-3-Clause |
| semver | 7.8.6 | ISC |
| seroval | 1.8.2 | MIT |
| seroval-plugins | 1.8.0 | MIT |
| set-blocking | 2.0.0 | ISC |
| set-cookie-parser | 3.2.3 | MIT |
| setprototypeof | 1.2.0 | ISC |
| sharp | 0.33.5 | Apache-2.0 |
| shebang-command | 2.0.0 | MIT |
| shebang-regex | 3.0.0 | MIT |
| signal-exit | 4.1.0 | ISC |
| simple-concat | 1.0.1 | MIT |
| simple-get | 4.0.1 | MIT |
| simple-swizzle | 0.2.4 | MIT |
| sonic-boom | 4.2.1 | MIT |
| split2 | 4.2.0 | ISC |
| statuses | 2.0.2 | MIT |
| string_decoder | 1.3.0 | MIT |
| string-width | 4.2.3 | MIT |
| strip-ansi | 6.0.1 | MIT |
| strip-json-comments | 2.0.1 | MIT |
| tar-fs | 2.1.6 | MIT |
| tar-stream | 2.2.0 | MIT |
| thread-stream | 3.2.0 | MIT |
| throughput | 1.0.2 | MIT |
| toad-cache | 3.7.4 | MIT |
| toidentifier | 1.0.1 | MIT |
| tslib | 2.9.1 | 0BSD |
| tunnel-agent | 0.6.0 | Apache-2.0 |
| undici-types | 6.21.0 | MIT |
| use-callback-ref | 1.3.3 | MIT |
| use-sidecar | 1.1.3 | MIT |
| use-sync-external-store | 1.7.0 | MIT |
| util-deprecate | 1.0.2 | MIT |
| which | 2.0.2 | ISC |
| which-module | 2.0.1 | ISC |
| wrap-ansi | 6.2.0 | MIT |
| wrappy | 1.0.2 | ISC |
| y18n | 4.0.3 | ISC |
| yargs | 15.4.1 | MIT |
| yargs-parser | 18.1.3 | ISC |
| zod | 3.25.76 | MIT |
