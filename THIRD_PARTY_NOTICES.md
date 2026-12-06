# Third-party notices

## PlantUML

Prism includes selected files from `@plantuml/core` version 1.2026.9 and the matching C4 standard-library bundle, C4-PlantUML 2.14.0.
PlantUML version 1.2026.9 provides these files under the MIT License.
The included license text is at `vendor/plantuml/LICENSE`.
The upstream project is [PlantUML](https://github.com/plantuml/plantuml).

Prism includes these runtime files:

- `plantuml.js`, 3,359,666 bytes
- `viz-global.js`, 1,445,436 bytes
- `c4.min.js`, 182,836 bytes

Prism does not include the GPL JAR, native executables, demos, or unrelated standard-library bundles.

## yaml

Prism includes the browser ECMAScript module build of the `yaml` package version 2.8.1, copied unmodified from its `browser/dist/` folder into `vendor/yaml/`.
Eemeli Aro provides it under the ISC License, and it has no dependencies of its own.
The included license text is at `vendor/yaml/LICENSE`.
The upstream project is [yaml](https://github.com/eemeli/yaml).
Prism uses it to read a repository's `.prism/workflow.yaml`.
