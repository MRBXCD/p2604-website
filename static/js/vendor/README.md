# Vendored libraries

Loaded only when a visitor opens a 3D scene, through the import map in `index.html`.
Nothing is fetched from a CDN at runtime: Spark's WebAssembly module and its sort/decode worker are
embedded inside `spark.module.min.js`.

| Path | Package | Version | Licence | Source file in the npm package |
|---|---|---|---|---|
| `three/three.module.js` | three | 0.186.1 | MIT (`three/LICENSE`) | `build/three.module.js` |
| `three/three.core.js` | three | 0.186.1 | MIT | `build/three.core.js` (imported by `three.module.js`) |
| `three/addons/controls/OrbitControls.js` | three | 0.186.1 | MIT | `examples/jsm/controls/OrbitControls.js` |
| `three/addons/postprocessing/Pass.js` | three | 0.186.1 | MIT | `examples/jsm/postprocessing/Pass.js` (imported by Spark) |
| `spark/spark.module.min.js` | @sparkjsdev/spark | 2.3.1 | MIT (`spark/LICENSE`) | `dist/spark.module.min.js` |

All files are unmodified copies from the npm registry tarballs (`three-0.186.1.tgz`,
`spark-2.3.1.tgz`), except that the trailing `//# sourceMappingURL=spark.module.min.js.map` comment was
removed from `spark.module.min.js` because the source map is not shipped.

SHA-256 of the shipped files:

```
9052042d676cb0fdc1ddfefe193053f34b7ac0513a616fdac4535d49987812ea  three/three.module.js
9edde002b066a9a05676a6127f67735b62baf399bdea529f2f7e31657da769e6  three/three.core.js
3d79d07ecb686b4e5d93232eedab255331c1beef711e13164eaa1f68655a5f2b  three/addons/controls/OrbitControls.js
444b409c235ead986893c472e720da1b779a56985c7d10b279c7944b52bd61c5  three/addons/postprocessing/Pass.js
f5484af35fbec894a0624a0b1cda9b97c84772c17c31fe93dc5d1575c007c947  spark/spark.module.min.js
```

Spark declares `three >= 0.180.0` as a peer dependency and bundles its only other dependency (fflate).
To upgrade, replace the files with the same paths from newer packages and re-test the viewer.

The fonts in `static/fonts/` (DM Sans, EB Garamond) are licensed under the SIL Open Font License 1.1.
