# Fonts

The page loads its fonts from the local Specfit server (`fonts/…` under each design's address), never from the network.
Each family keeps its licence beside it. The files are byte-for-byte the upstream releases, only renamed; none is subset.

| Family | File | Version | Source | Licence |
|---|---|---|---|---|
| Geist | `geist/Geist-Variable.woff2` (upstream `Geist/webfonts/Geist[wght].woff2`) | 1.10.0 | https://github.com/vercel/geist-font/releases/tag/v1.10.0 | SIL OFL 1.1, `geist/OFL.txt` |
| Geist Mono | `geist/GeistMono-Variable.woff2` (upstream `GeistMono/webfonts/GeistMono[wght].woff2`) | 1.10.0 | https://github.com/vercel/geist-font/releases/tag/v1.10.0 | SIL OFL 1.1, `geist/OFL.txt` |
| Newsreader (roman, opsz 6–72, wght 200–800) | `newsreader/Newsreader-Variable.ttf` (upstream `Newsreader[opsz,wght].ttf`) | 1.003 | https://github.com/google/fonts/tree/main/ofl/newsreader (built from https://github.com/googlefonts/Newsreader) | SIL OFL 1.1, `newsreader/OFL.txt` (from https://github.com/productiontype/Newsreader; identical to the google/fonts copy) |

Newsreader ships as TrueType: neither upstream publishes a woff2, and the file is kept unmodified rather than recompressed.
Neither licence names a Reserved Font Name. The fonts are bundled with Specfit and are not sold on their own.
