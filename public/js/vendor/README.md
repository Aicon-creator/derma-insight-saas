# Vendored browser libraries

Served from this app so pages make no third-party script requests.

| File | Source | SHA-256 |
|---|---|---|
| `chart-4.6.2.umd.min.js` | npm `chart.js@4.6.2`, `dist/chart.umd.min.js`, unmodified (MIT, see `chart.js-LICENSE.md`) | `3f288f4f26882c26b58931fb586a9b4f30370b5de38d69dc005b0bd05b08e113` |

To upgrade: `npm pack chart.js@<version>` (npm checks the registry integrity hash), copy
`package/dist/chart.umd.min.js` here under a new versioned name, update the
`<script>` tag in `public/dashboard.html`, this table and `test/vendored-scripts.test.js`.
