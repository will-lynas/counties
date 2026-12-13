# Development

Use Node.js 26.

```sh
npm ci --ignore-scripts
npm test
npm run build
npm run test:browser
```

The production build type-checks the project and bundles the static site into `dist/`. The browser tests use Chrome. To check a deployed build, set `COUNTY_TEST_URL=https://counties.lynas.dev/` when running the browser tests.

Practice data stays in browser storage, separately for each direction. Every graded answer updates FSRS: correct answers count as Good, misses and skips as Again. FSRS uses one 10-minute learning step, one 10-minute relearning step and 90% target retention. Cards are only shown when due. Older saves and pending writes remain readable, but their retry queues no longer affect practice.
