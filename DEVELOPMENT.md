# Development

Use Node.js 26.

```sh
npm ci --ignore-scripts
npm test
npm run build
npm run test:browser
```

The production build type-checks the project and bundles the static site into `dist/`. The browser tests use Chrome. To check a deployed build, set `COUNTY_TEST_URL=https://counties.lynas.dev/` when running the browser tests.

Practice data stays in browser storage, separately for each direction. The scheduler uses the same FSRS settings as [Flag Practice](https://github.com/will-lynas/flag-practice): correct answers count as Good, misses and skips as Again. Early corrections are recorded as practice without changing the scheduled review.
