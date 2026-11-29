# Vendored Library: `qr` (`paulmillr/qr`)

- **Package**: `qr` (https://github.com/paulmillr/qr)
- **Pinned Version**: `0.7.2`
- **Git Commit ID (`gitHead`)**: `951806df842fb7c9214012a73b00e60b259243d3`
- **Source Tarball**: `https://registry.npmjs.org/qr/-/qr-0.7.2.tgz`
- **Tarball Integrity (SRI)**: `sha512-yovYRuacJBJkG9fWSwcB2bKZhr58c04DpOXguDU+rAAoJZdi6/J3DtlomkKqdd1MutIptIK+kigWmT7LKz8y7A==`
- **License**: Dual-licensed `(MIT OR Apache-2.0)` — bundled here under **MIT** (`LICENSE`, copied from upstream `LICENSE-MIT`).
- **Vendored Date**: `2026-11-29 16:21`

## Included Files & SHA-256 Checksums

| File | Upstream Source | SHA-256 |
|---|---|---|
| `index.js` | `package/index.js` (QR encoder, zero imports) | `3E3D38C37ECC5691B1EDCC5B0DD6882B78280DC7F2130168BD7DF074D1B21E47` |
| `decode.js` | `package/decode.js` (QR decoder, imports `./index.js` only) | `9D7C0BB9A53CF58DB5499B437A92512847D560D2AC20EEBFB17B1E3820552F29` |
| `LICENSE` | `package/LICENSE-MIT` | `07A9F887E9215644439B808628B09F8EECE932D79130FF563F958F3A1783E684` |

## Why Vendored

- Satisfies spec 6.2 (zero external CDN, strict CSP `script-src 'self'`, offline PWA self-containment under `html/`).
- Native ES Modules with zero runtime dependencies; works directly in browsers and `node --test` without a bundler.

## How to Update

1. Inspect release metadata: `npm view qr version gitHead dist.tarball dist.integrity license --json`
2. Download tarball into `tmp/` (`npm pack qr@<version> --pack-destination tmp/qr-vendor`), extract, and verify `index.js` / `decode.js` have no unexpected imports.
3. Replace `index.js`, `decode.js`, and `LICENSE`, recalculate SHA-256 checksums, update this README, and delete `tmp/qr-vendor`.
4. Run `npm test` to verify QR encode/decode round-trip tests pass.
