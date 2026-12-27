# Where these files came from

- Package: `preact` 11.3.0, licence MIT (`LICENSE`), published 5 December 2026.
- Address: https://registry.npmjs.org/preact/-/preact-11.3.0.tgz
- Downloaded: 27 December 2026.
- SHA-256 of the archive: `71d9220b2cab59f8c3a67dda7eca0329206a16b417cd50a1a06974a32bd09a71`
- Integrity of the archive, the same as the registry gives for this version: `sha512-wVrk8JgYg6prRFvdGssPI+ZDFNKc5sAlihtovQ/9ZiLYgqctQMGCzlXuPUeYuAO7WwjTPLhvsrD+xMrHZqdKfg==`

The files are copied unchanged from the archive's `package/` folder, under the same paths: the three compiled files (core, hooks, JSX runtime), their public type files and the licence.
Nothing else of the package is here: no `package.json`, no source maps (each compiled file still names its map in its last line) and no `internal.d.ts`.
`.gitignore` skips every `dist` folder, so a new compiled file here needs `git add -f`.

| File | SHA-256 |
| --- | --- |
| `LICENSE` | `1fe6958409c8c257a70c587a18b6f7f412b179b456630790d30b2ec9a8e4b7d4` |
| `dist/preact.mjs` | `948b322c19f2fe6f0e9a8ba7f893fe5336666f2c731809f108dcefe4f8b84911` |
| `hooks/dist/hooks.mjs` | `b1db41409d81e5217de2ad204c9cbedb9f2c9d25e98938b08cfa43c75966a354` |
| `jsx-runtime/dist/jsxRuntime.mjs` | `4761ad0e33728d1488ad98a194fe8c6a93cf940fec80e49995c82dc013d081cd` |
| `src/index.d.ts` | `a5437961b23f82d3959e1cc4630c29dfe405068caee25321088b45d3868fef79` |
| `src/jsx.d.ts` | `5d082f468e25c12528dc4486ab6f3f48ba03c938d1c472ab6b76c8eb0aa42818` |
| `src/dom.d.ts` | `4bd0ae83df7c92438342f62b22b012531f1afe09f86d03e6df5d713772cc90f8` |
| `hooks/src/index.d.ts` | `7bf8b14974833dc67dd0b2d26baddfea9b3eb5f1a55fc5dbc806c67779260d0d` |
| `jsx-runtime/src/index.d.ts` | `a563e6d3e9a0f337066d8407d48304943b961ef6b3f7fbb38651455a6af46afc` |
